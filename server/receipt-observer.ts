import type { Activity, WalletSnapshot } from '@beignet/wallet-core';

/** A local receipt identity for authenticated clients. Never put it in a push payload. */
type ReceiptMethod = 'bitcoin' | 'lightning' | 'funding';
export type ReceiptId = `${ReceiptMethod}:${string}`;
export type ReceiptSnapshot = Pick<WalletSnapshot, 'wallet' | 'demo' | 'activity' | 'updatedAt'>;

function id(method: ReceiptMethod, reference?: string): ReceiptId | undefined {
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
  if (row.status !== 'completed' || (receipt && receipt.phase !== 'completed')) return [];
  if (receipt?.method === 'direct-funding') {
    // wallet-core joins the receiver's PAID offer receipt to its locked funding
    // transaction. A bare channel open or splice has no such receive status.
    const funding = id('funding', receipt.fundingTxid);
    return funding && id('lightning', receipt.paymentHash) && receipt.confirmedSats === row.amountSats &&
      receipt.receivedSats === row.amountSats && receipt.pendingSats === 0 ? [funding] : [];
  }
  const reference = row.txid ? id('bitcoin', row.txid) : id('lightning', row.paymentHash);
  return reference ? [reference] : [];
}

/** The host persists these identities alongside its pending deliveries. No payment details are retained. */
export interface ReceiptCheckpoint {
  scope: string; since: number; updatedAt: number; seen: ReceiptId[]; pending: string[];
}
export class ReceiptObserver {
  private scope = '';
  private since = 0;
  private updatedAt = 0;
  private readonly confirmed = new Set<ReceiptId>();
  private readonly seen = new Set<ReceiptId>();
  private readonly pending = new Set<string>();

  constructor(saved?: ReceiptCheckpoint) {
    if (!saved) return;
    this.scope = saved.scope;
    this.since = saved.since;
    this.updatedAt = saved.updatedAt;
    for (const id of saved.seen) this.seen.add(id);
    for (const id of saved.pending) this.pending.add(id);
  }

  checkpoint(): ReceiptCheckpoint {
    return {scope: this.scope, since: this.since, updatedAt: this.updatedAt, seen: [...this.seen], pending: [...this.pending]};
  }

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
        const sentFunding = row.kind === 'sent' && id('funding', row.txid);
        if (sentFunding) internal.add(sentFunding);
        if (lightning) internal.add(lightning);
      }
      // A receiver's channel funding can also appear as a raw chain row.
      // Only its receive status can establish that the payment locked in.
      if (row.kind === 'received' && row.receiveStatus?.method === 'direct-funding') {
        const chain = id('bitcoin', row.receiveStatus.fundingTxid);
        if (chain) internal.add(chain);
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
        const funding = row.receiveStatus?.method === 'direct-funding' && id('funding', row.receiveStatus.fundingTxid);
        if (funding) this.pending.add(funding);
      }
      const observedPending = this.pending.has(row.id);
      for (const reference of settledIds(row)) {
        if (internal.has(reference)) continue;
        this.confirmed.add(reference);
        if (reference.startsWith('funding:')) {
          // A pending raw-chain delivery keeps its identity if Activity learns
          // the same transaction was an externally paid funding offer.
          this.confirmed.add(`bitcoin:${reference.split(':')[1]}`);
        } else if (reference.startsWith('bitcoin:')) {
          this.seen.add(`funding:${reference.split(':')[1]}`);
        }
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
