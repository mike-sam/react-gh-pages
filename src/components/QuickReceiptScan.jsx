import React, { useRef, useState } from 'react';
import { compressReceiptFile } from '../utils/receiptPhoto';

/** Top-of-page shortcut: snap / pick a receipt → compress → hand off for AI right away. */
function QuickReceiptScan({ onPhoto, busy = false, status = '' }) {
  const cameraRef = useRef(null);
  const albumRef = useRef(null);
  const [working, setWorking] = useState(false);
  const [hint, setHint] = useState('');
  const [cropFirst, setCropFirst] = useState(() => {
    try {
      return localStorage.getItem('quickScanCrop') !== '0';
    } catch {
      return true;
    }
  });

  const handle = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setWorking(true);
    setHint('壓縮中…');
    try {
      const photo = await compressReceiptFile(file);
      setHint('');
      await onPhoto?.(photo, { crop: cropFirst });
    } catch (err) {
      setHint(String(err?.message || '處理失敗').slice(0, 80));
    } finally {
      setWorking(false);
    }
  };

  const disabled = working || busy;
  return (
    <div className="quick-receipt-scan">
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={handle} />
      <input ref={albumRef} type="file" accept="image/*" hidden onChange={handle} />
      <button
        type="button"
        className="quick-receipt-btn is-primary"
        disabled={disabled}
        onClick={() => cameraRef.current?.click()}
      >
        <span aria-hidden>📷</span>
        {busy ? '辨識中…' : working ? '處理中…' : cropFirst ? '拍收據辨識' : '拍收據直接辨識'}
      </button>
      <button
        type="button"
        className="quick-receipt-btn"
        disabled={disabled}
        onClick={() => albumRef.current?.click()}
        title="從相冊選收據"
      >
        <span aria-hidden>🖼️</span>
        相冊
      </button>
      <label className="quick-receipt-crop">
        <input
          type="checkbox"
          checked={cropFirst}
          onChange={(e) => {
            const on = e.target.checked;
            setCropFirst(on);
            try {
              localStorage.setItem('quickScanCrop', on ? '1' : '0');
            } catch {
              /* ignore */
            }
          }}
        />
        先裁邊再辨識（去掉背景雜訊）
      </label>
      {(hint || status) && <div className="quick-receipt-hint">{hint || status}</div>}
    </div>
  );
}

export default QuickReceiptScan;
