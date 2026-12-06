import React, { useRef, useState } from 'react';
import { compressReceiptFile } from '../utils/receiptPhoto';

/** Top-of-page shortcut: snap / pick a receipt → compress → hand off for AI right away. */
function QuickReceiptScan({ onPhoto, busy = false, status = '' }) {
  const cameraRef = useRef(null);
  const albumRef = useRef(null);
  const [working, setWorking] = useState(false);
  const [hint, setHint] = useState('');

  const handle = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setWorking(true);
    setHint('壓縮中…');
    try {
      const photo = await compressReceiptFile(file);
      setHint('');
      await onPhoto?.(photo);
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
        {busy ? '辨識中…' : working ? '處理中…' : '拍收據直接辨識'}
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
      {(hint || status) && <div className="quick-receipt-hint">{hint || status}</div>}
    </div>
  );
}

export default QuickReceiptScan;
