import type { Activity, WalletSnapshot } from '@beignet/wallet-core';

/** A local receipt identity for authenticated clients. Never put it in a push payload. */
export type ReceiptId = `bitcoin:${string}` | `lightning:${string}`;
type ReceiptSnapshot = Pick<WalletSnapshot, 'wallet' | 'demo' | 'activity' | 'updatedAt'>;

function id(method: 'bitcoin' | 'lightning', reference?: string): ReceiptId | undefined {
  if (reference && /^[a-f\d]{64}$/i.test(reference)) return `${method}:${reference.toLowerCase()}`;
}

function settledIds(row: Activity): ReceiptId[] {
  if (row.kind !== 'received' || !Number.isSafeInteger(row.amountSats) || row.amountSats <= 0) return [];

  const receipt = row.receiveStatus;
  if (receipt?.method === 'bitcoin' && (row.status === 'completed' || row.status === 'pending')) {
    // A raw Bitcoin row can later appear under the paid request. Its actual
    // confirmed transaction keeps the same identity across both shapes.
    return (receipt.transactions ?? []).filter(tx => tx.confirmed && tx.amountSats > 0)
      .map(tx => id('bitcoin', tx.txid)).filter((ref): ref is ReceiptId => !!ref);
  }
  if (row.status !== 'completed' || (receipt && receipt.phase !== 'completed') || receipt?.method === 'direct-funding') return [];
  const reference = row.txid ? id('bitcoin', row.txid) : id('lightning', row.paymentHash);
  return reference ? [reference] : [];
}

/** Keep one observer per open wallet session, in memory. Its first read only sets a baseline. */
export class ReceiptObserver {
  private scope = '';
  private since = 0;
  private updatedAt = 0;
  private readonly confirmed = new Set<ReceiptId>();
  private readonly seen = new Set<ReceiptId>();
  private readonly pending = new Set<string>();

  isConfirmed(reference: ReceiptId) { return this.confirmed.has(reference); }

  observe({ wallet, demo, activity, updatedAt }: ReceiptSnapshot): ReceiptId[] {
    if (demo || !Number.isFinite(updatedAt) || updatedAt <= 0) return [];
    const scope = `${wallet.network}:${wallet.id}`;
    const initial = scope !== this.scope;
    if (!initial && updatedAt < this.updatedAt) return [];
    this.updatedAt = updatedAt;
    this.confirmed.clear();
    if (initial) {
      this.scope = scope;
      this.since = updatedAt;
      this.seen.clear();
      this.pending.clear();
    }
    // A self-payment or change can share an identity with another Activity row.
    const internal = new Set<ReceiptId>();
    for (const row of activity) {
      if (row.kind === 'sent' || row.kind === 'transfer') {
        const chain = id('bitcoin', row.txid);
        const lightning = id('lightning', row.paymentHash);
        if (chain) internal.add(chain);
        if (lightning) internal.add(lightning);
      }
    }
    for (const reference of internal) this.seen.add(reference);
    const received: ReceiptId[] = [];
    for (const row of activity) {
      if (row.receiveStatusUnavailable) {
        // An unqueried request can look pending while its old receipt is backfilled.
        if (initial) for (const reference of settledIds(row)) this.seen.add(reference);
        continue;
      }
      if ((row.kind === 'received' || row.kind === 'request') && row.status === 'pending') {
        this.pending.add(row.id);
        const transaction = id('bitcoin', row.txid);
        if (transaction) this.pending.add(transaction);
      }
      const observedPending = this.pending.has(row.id);
      for (const reference of settledIds(row)) {
        if (internal.has(reference)) continue;
        this.confirmed.add(reference);
        if (this.seen.has(reference)) continue;
        this.seen.add(reference);
        // A late lookup may fill history with receipts from before enrollment.
        if (!initial && (observedPending || this.pending.has(reference) || row.timestamp >= this.since)) received.push(reference);
        this.pending.delete(reference);
      }
      if (row.status === 'completed' || row.status === 'failed' || row.status === 'expired') this.pending.delete(row.id);
    }
    return received;
  }
}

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
