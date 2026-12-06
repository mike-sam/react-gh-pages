import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSmartLocation } from '../hooks/useSmartLocation';
import LocationMapPickerModal from './LocationMapPickerModal';
import { navigate, ROUTES } from '../utils/routing';

const CLICK_DELAY_MS = 280;

export function PinIcon() {
  return (
    <svg
      className="location-pin-glyph"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5A2.5 2.5 0 1 1 12 6a2.5 2.5 0 0 1 0 5.5z"
      />
    </svg>
  );
}

/**
 * Landmark pin next to theme toggle.
 * - Single click: choose cache / live GPS / map pick
 * - Double click: GPS now
 */
function LocationPinButton({ compact = false }) {
  const {
    location,
    hasLocation,
    isRefreshing,
    locationMode,
    refreshLocation,
    setCachedLocation,
    setLocationMode,
  } = useSmartLocation();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [gpsRequest, setGpsRequest] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [flash, setFlash] = useState('');
  const clickTimer = useRef(null);
  const flashTimer = useRef(null);
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  const [menuPos, setMenuPos] = useState(null);

  const showFlash = (text) => {
    setFlash(text);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(''), 2400);
  };

  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const place = () => {
      const r = btnRef.current?.getBoundingClientRect();
      if (!r) return;
      setMenuPos({
        top: Math.round(r.bottom + 6),
        right: Math.max(8, Math.round(window.innerWidth - r.right)),
      });
    };
    place();
    const onPointer = (e) => {
      if (wrapRef.current?.contains(e.target)) return;
      if (menuRef.current?.contains(e.target)) return;
      setMenuOpen(false);
    };
    const onScroll = () => setMenuOpen(false);
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll);
    };
  }, [menuOpen]);

  const handleSingleOrDouble = () => {
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
      return;
    }
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      setMenuOpen((v) => !v);
    }, CLICK_DELAY_MS);
  };

  const handleDoubleClick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    setMenuOpen(false);
    try {
      await refreshLocation({ slowPromptMs: 3000 });
      showFlash('已重新定位');
    } catch {
      showFlash('GPS 不可用，請在地圖上點選');
      setPickerOpen(true);
    }
  };

  const pickMode = (mode) => {
    setLocationMode(mode);
    setMenuOpen(false);
    showFlash(mode === 'live' ? '之後每次操作會實時定位' : '之後操作使用快取座標');
  };

  const title = locationMode === 'live'
    ? '實時 GPS · 單擊改設定 · 雙擊立即定位'
    : hasLocation
      ? '快取定位 · 單擊改設定 · 雙擊立即定位'
      : '未定位 · 單擊設定 · 雙擊嘗試 GPS';

  return (
    <div className="location-pin-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={[
          'location-pin-btn',
          compact ? 'location-pin-btn-compact' : '',
          hasLocation ? 'is-located' : 'is-empty',
          locationMode === 'live' ? 'is-live' : '',
          isRefreshing ? 'is-refreshing' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={handleSingleOrDouble}
        onDoubleClick={handleDoubleClick}
        title={title}
        aria-label={title}
        aria-expanded={menuOpen}
      >
        <PinIcon />
      </button>

      {menuOpen && menuPos && createPortal(
        <div
          ref={menuRef}
          className="location-mode-menu is-portal"
          role="menu"
          style={{ top: menuPos.top, right: menuPos.right }}
        >
          <button
            type="button"
            className={`location-mode-item${locationMode === 'cache' ? ' is-active' : ''}`}
            onClick={() => pickMode('cache')}
          >
            使用快取
          </button>
          <button
            type="button"
            className={`location-mode-item${locationMode === 'live' ? ' is-active' : ''}`}
            onClick={() => pickMode('live')}
          >
            每次操作實時 GPS
          </button>
          <button
            type="button"
            className="location-mode-item"
            onClick={() => {
              setMenuOpen(false);
              setGpsRequest((n) => n + 1);
              setPickerOpen(true);
            }}
          >
            定位目前位置
          </button>
          <button
            type="button"
            className="location-mode-item"
            onClick={() => {
              setMenuOpen(false);
              setPickerOpen(true);
            }}
          >
            在地圖上點選…
          </button>
          <button
            type="button"
            className="location-mode-item"
            onClick={() => {
              setMenuOpen(false);
              navigate(ROUTES.REGIONS, { query: { kind: 'point' } });
            }}
          >
            地圖管理
          </button>
          <div className="location-mode-note">快取超過 5 分鐘，操作時自動改用實時 GPS</div>
        </div>,
        document.body
      )}

      {flash &&
        createPortal(
          <div className="app-center-toast" role="status">
            {flash}
          </div>,
          document.body
        )}

      <LocationMapPickerModal
        open={pickerOpen}
        initialLat={location?.lat}
        initialLng={location?.lng}
        initialLabel={location?.label || ''}
        onClose={() => setPickerOpen(false)}
        onRefreshGps={refreshLocation}
        requestGps={gpsRequest}
        onSave={(next) => {
          setCachedLocation({ ...next, manual: true });
          setLocationMode('cache');
          showFlash('定位已儲存（快取）');
        }}
      />
    </div>
  );
}

export default LocationPinButton;
