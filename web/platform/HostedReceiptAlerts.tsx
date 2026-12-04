import React, { useEffect, useRef, useState } from 'react';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { Glyph } from '../chicory/src/design/glyphs';
import { watchForegroundReceipts } from './receiptAlerts';

/** Mounted only for the selected, unlocked host wallet. Keyed by wallet and network. */
export function HostedReceiptAlerts({ snapshot, showPreference }: {
  snapshot: WalletSnapshot; showPreference: boolean;
}) {
  const key = `chicory:receipt-alerts:${snapshot.wallet.network}:${snapshot.wallet.id}`;
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(key) === 'true'; } catch { return false; }
  });
  const monitor = useRef<ReturnType<typeof watchForegroundReceipts> | null>(null);
  const [notice, setNotice] = useState<{ text: string; sequence: number } | null>(null);
  useEffect(() => {
    if (!enabled) { setNotice(null); return; }
    monitor.current = watchForegroundReceipts(document, count => {
      const text = count === 1 ? 'Payment received.' : `${count} payments received.`;
      setNotice(last => ({ text, sequence: (last?.sequence ?? 0) + 1 }));
    });
    return () => {
      monitor.current?.stop();
      monitor.current = null;
    };
  }, [enabled]);
  useEffect(() => { monitor.current?.read(snapshot); }, [enabled, snapshot]);

  return <>
    {enabled && <div className="host-receipt-notice" data-active={!!notice}>
      {notice && <Glyph name="receive" size={18} color="currentColor" />}
      <span role="status" aria-label="Receipt alerts" aria-live="polite" aria-atomic="true">
        {notice && <span key={notice.sequence}>{notice.text}</span>}
      </span>
      {notice && <button type="button" aria-label="Dismiss receipt alert" onClick={() => setNotice(null)}>
        <Glyph name="close" size={18} color="currentColor" />
      </button>}
    </div>}
    {showPreference && <label className="host-receipt-preference">
      <input type="checkbox" checked={enabled} onChange={event => {
        const checked = event.target.checked;
        setEnabled(checked);
        try {
          if (checked) localStorage.setItem(key, 'true');
          else localStorage.removeItem(key);
        } catch { /* The choice still applies until this wallet closes. */ }
      }} /> Show receipt alerts while this wallet is open
    </label>}
  </>;
}
