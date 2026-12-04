import { ReceiptObserver } from '../../server/receipt-observer.ts';
import type { ReceiptId, ReceiptSnapshot } from '../../server/receipt-observer.ts';
export { ReceiptObserver };
export type { ReceiptId };

interface ReceiptVisibility {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** Deliver a visible batch once, including when a hidden document becomes visible between wallet reads. */
export function watchForegroundReceipts(visibility: ReceiptVisibility, announce: (count: number) => void) {
  const observer = new ReceiptObserver();
  const pending = new Set<ReceiptId>();
  let active = true;
  const flush = () => {
    if (!active || !pending.size || visibility.visibilityState !== 'visible') return;
    // A hidden tab can see a confirmation and then a reorg before it opens.
    const confirmed = [...pending].filter(reference => observer.isConfirmed(reference));
    for (const reference of confirmed) pending.delete(reference);
    if (confirmed.length) announce(confirmed.length);
  };
  visibility.addEventListener('visibilitychange', flush);
  return {
    read(snapshot: ReceiptSnapshot) {
      if (!active) return;
      for (const reference of observer.observe(snapshot)) pending.add(reference);
      flush();
    },
    stop() {
      active = false;
      pending.clear();
      visibility.removeEventListener('visibilitychange', flush);
    },
  };
}
