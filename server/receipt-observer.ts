import { formatUnits } from '@beignet/wallet-core';
import type { Activity, WalletSnapshot } from '@beignet/wallet-core';

/** A local receipt identity for authenticated clients. Never put it in a push payload. */
type ReceiptMethod = 'bitcoin' | 'lightning' | 'funding';
export type ReceiptId = `${ReceiptMethod}:${string}`;
export type ReceiptSnapshot = Pick<WalletSnapshot, 'wallet' | 'demo' | 'activity' | 'updatedAt'>;

function id(method: ReceiptMethod, reference?: string): ReceiptId | undefined {
  if (reference && /^[a-f\d]{64}$/i.test(reference)) return `${method}:${reference.toLowerCase()}`;
}

type SettledReceipt = { reference: ReceiptId; amountSats?: number; asset?: Activity['asset'] };

function settled(method: ReceiptMethod, identifier: string | undefined, amountSats?: number, asset?: Activity['asset']): SettledReceipt[] {
  const reference = id(method, identifier);
  return reference ? [{ reference, amountSats, asset }] : [];
}

/** What came of one asset, on one line that a phone draws as it is. None while anything of it is not known. */
function inUnits(parts: Activity['asset'][]): string | undefined {
  const unit = parts[0]?.unit;
  if (!unit || unit === 'unknown') return;
  const name = unit.ticker ?? unit.name;
  let total = 0n;
  for (const part of parts) {
    if (!part?.units || part.unit === 'unknown' || part.unit.assetId !== unit.assetId) return;
    total += BigInt(part.units);
  }
  if (!name || unit.decimals === null || total >= 2n ** 64n) return;
  const line = `${formatUnits(String(total), unit.decimals)} ${name}`.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ');
  return line.slice(0, 40).replace(/[\ud800-\udbff]$/, '');
}

function settledReceipts(row: Activity): SettledReceipt[] {
  // Units come over Lightning, and nobody has to say what they are worth in bitcoin.
  if (row.asset) return row.kind === 'received' && row.status === 'completed' ? settled('lightning', row.paymentHash, undefined, row.asset) : [];
  if (row.kind !== 'received' || !Number.isSafeInteger(row.amountSats) || row.amountSats <= 0) return [];

  const receipt = row.receiveStatus;
  if (receipt?.method === 'bitcoin' && (row.status === 'completed' || row.status === 'pending')) {
    // A raw Bitcoin row can later appear under the paid request. Its actual
    // confirmed transaction keeps the same identity across both shapes.
    return (receipt.transactions ?? []).filter(tx => tx.confirmed && tx.amountSats > 0)
      .flatMap(tx => settled('bitcoin', tx.txid, tx.amountSats));
  }
  if (row.status !== 'completed' || (receipt && receipt.phase !== 'completed')) return [];
  if (receipt?.method === 'direct-funding') {
    // wallet-core joins the receiver's PAID offer receipt to its locked funding
    // transaction. A bare channel open or splice has no such receive status.
    return id('lightning', receipt.paymentHash) && receipt.confirmedSats === row.amountSats &&
      receipt.receivedSats === row.amountSats && receipt.pendingSats === 0
      ? settled('funding', receipt.fundingTxid, row.amountSats) : [];
  }
  return row.txid ? settled('bitcoin', row.txid, row.amountSats) : settled('lightning', row.paymentHash, row.amountSats);
}

/** The host persists these identities alongside its pending deliveries. No payment details are retained. */
export interface ReceiptCheckpoint {
  scope: string; since: number; updatedAt: number; seen: ReceiptId[]; pending: string[];
}
export class ReceiptObserver {
  private scope = '';
  private since = 0;
  private updatedAt = 0;
  private readonly confirmed = new Map<ReceiptId, SettledReceipt>();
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

  // Keep amounts in the current snapshot only. A retry rechecks the amounts and
  // confirmation along with its original pending receipt identities.
  summarize(references: ReceiptId[]) {
    const receipts = new Set<SettledReceipt>();
    for (const reference of references) {
      const receipt = this.confirmed.get(reference);
      if (receipt) receipts.add(receipt);
    }
    if (!receipts.size) return;
    const methods = new Set<string>();
    let total = 0;
    for (const { reference, amountSats } of receipts) {
      const method = reference.split(':', 1)[0];
      methods.add(method === 'funding' ? 'direct-funding' : method);
      total += amountSats ?? NaN;
    }
    const amountText = inUnits([...receipts].map(({ asset }) => asset));
    return {
      count: receipts.size,
      ...(methods.size === 1 && { method: [...methods][0] }),
      ...(amountText && { amountText }),
      ...(Number.isSafeInteger(total) && total > 0 && { amountSats: total }),
    };
  }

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
        if (initial) for (const { reference } of settledReceipts(row)) this.seen.add(reference);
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
      for (const receipt of settledReceipts(row)) {
        const { reference } = receipt;
        if (internal.has(reference)) continue;
        // More than one Activity row can show part or all of one transaction.
        // Its identity is certain, but the rows alone cannot establish its total.
        if (this.confirmed.has(reference) || !Number.isSafeInteger(receipt.amountSats))
          delete receipt.amountSats;
        this.confirmed.set(reference, receipt);
        if (reference.startsWith('funding:')) {
          // A pending raw-chain delivery keeps its identity if Activity learns
          // the same transaction was an externally paid funding offer.
          this.confirmed.set(`bitcoin:${reference.split(':')[1]}`, receipt);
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
