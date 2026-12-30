import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Activity, WalletSnapshot } from '@beignet/wallet-core';
import { mergeActivity } from '@beignet/wallet-core';
import { ReceiptObserver, watchForegroundReceipts } from './receiptAlerts.ts';

const hash = 'a'.repeat(64), txid = 'b'.repeat(64), other = 'c'.repeat(64);
const start = 1700000000000;
function row(fields: Partial<Activity> = {}): Activity {
  return { id: `payment:${hash}`, kind: 'received', status: 'completed', title: '', description: '',
    amountSats: 150, feeSats: 0, reference: hash, paymentHash: hash, timestamp: start + 10, ...fields };
}
function snap(activity: Activity[], walletId = 'one', time = start) {
  return { wallet: { id: walletId, name: walletId, status: 'running', network: 'regtest' as const },
    demo: false, activity, updatedAt: time } satisfies Pick<WalletSnapshot, 'wallet' | 'demo' | 'activity' | 'updatedAt'>;
}

test('enrollment baselines history, preserves a pending invoice across reads, and deduplicates settlement', () => {
  const observer = new ReceiptObserver();
  const historic = row({ id: `transaction:${txid}`, txid, paymentHash: undefined, timestamp: start - 100 });
  const pending = row({ kind: 'request', status: 'pending', timestamp: start - 1000 });
  assert.deepEqual(observer.observe(snap([historic, pending])), []);
  assert.deepEqual(observer.observe(snap([])), []);
  const paid = row({ timestamp: pending.timestamp });
  assert.deepEqual(observer.observe(snap([historic, paid])), [`lightning:${hash}`]);
  assert.deepEqual(observer.observe(snap([paid, historic])), []);
  assert.deepEqual(observer.observe(snap([row({ paymentHash: other, timestamp: start - 500 })])), []);
  assert.deepEqual(observer.observe(snap([row({ paymentHash: other })], 'two')), []);
});

test('a new on-chain deposit alerts at confirmation, including when Activity attaches it to a request', () => {
  const observer = new ReceiptObserver();
  observer.observe(snap([]));
  const transactions = [{ txid, type: 'received', valueSats: 150, timestamp: start + 10, confirmed: false }];
  const deposit = (confirmed: boolean) => mergeActivity({ transactions: [{ ...transactions[0], confirmed }] });
  assert.deepEqual(observer.observe(snap(deposit(false))), []);
  assert.deepEqual(observer.observe(snap(deposit(true))), [`bitcoin:${txid}`]);
  const unified = row({ receiveStatus: { method: 'bitcoin', phase: 'completed', receivedSats: 150,
    confirmedSats: 150, pendingSats: 0, txids: [txid], transactions: [{ txid, amountSats: 150, confirmed: true }] } });
  assert.deepEqual(observer.observe(snap([unified])), []);
  assert.deepEqual(observer.observe(snap(deposit(false))), []);
  assert.deepEqual(observer.observe(snap(deposit(true))), []);
});

test('filters change, wallet transfers, self-paid evidence, failed or pending activity, and demo snapshots', () => {
  const observer = new ReceiptObserver();
  observer.observe(snap([]));
  const internal = mergeActivity({ transactions: [{ txid, type: 'received', valueSats: 150, confirmed: true }],
    channels: [{ fundingTxid: txid }] });
  assert.deepEqual(observer.observe(snap([...internal, row({ txid, paymentHash: undefined })])), []);
  assert.deepEqual(observer.observe(snap([row(), row({ kind: 'sent' })])), []);
  for (const fields of [{ status: 'uncertain' }, { status: 'failed' }, { kind: 'request' }, { amountSats: 0 },
    { paymentHash: 'invalid' }, { receiveStatusUnavailable: true }] as Partial<Activity>[]) {
    assert.deepEqual(observer.observe(snap([row({ paymentHash: other, ...fields })])), []);
  }
  assert.deepEqual(observer.observe({ ...snap([row({ paymentHash: other })]), demo: true }), []);
  assert.deepEqual(observer.observe(snap([row({ paymentHash: other })])), [`lightning:${other}`]);
});

test('receipts read while hidden are batched once on visibility, and leaving cancels undisplayed notices', () => {
  class Visibility extends EventTarget {
    visibilityState: DocumentVisibilityState = 'hidden';
    show() { this.visibilityState = 'visible'; this.dispatchEvent(new Event('visibilitychange')); }
  }
  const page = new Visibility();
  const counts: number[] = [];
  const monitor = watchForegroundReceipts(page, n => counts.push(n));
  const first = row();
  const second = row({ id: `payment:${other}`, paymentHash: other });
  monitor.read(snap([]));
  monitor.read(snap([first]));
  monitor.read(snap([first, second]));
  assert.deepEqual(counts, []);
  page.show(); page.show();
  monitor.read(snap([first, second]));
  assert.deepEqual(counts, [2]);
  page.visibilityState = 'hidden';
  monitor.read(snap([row({ id: `transaction:${txid}`, txid, paymentHash: undefined })]));
  monitor.stop(); page.show();
  assert.deepEqual(counts, [2]);
});

test('a deferred lookup cannot turn a historical receipt into a new payment', () => {
  const observer = new ReceiptObserver();
  const old = row({ timestamp: start - 60000 });
  const deferred = { ...old, kind: 'request' as const, status: 'pending' as const, receiveStatusUnavailable: true };
  observer.observe(snap([deferred]));
  assert.deepEqual(observer.observe(snap([old], 'one', start + 10)), []);
  const fresh = row({ id: `payment:${other}`, paymentHash: other, timestamp: start + 11 });
  assert.deepEqual(observer.observe(snap([old, fresh], 'one', start + 12)), [`lightning:${other}`]);
  const baseline = new ReceiptObserver();
  baseline.observe(snap([{ ...fresh, receiveStatusUnavailable: true }]));
  assert.deepEqual(baseline.observe(snap([fresh], 'one', start + 12)), []);
});

test('a previously confirmed installment of a partial Bitcoin request stays in the enrollment baseline', () => {
  const observer = new ReceiptObserver();
  const initial = row({ status: 'pending', timestamp: start - 3600000, receiveStatus: {
    method: 'bitcoin', phase: 'partial', confirmedSats: 50, receivedSats: 50, pendingSats: 0,
    txids: [txid], transactions: [{ txid, amountSats: 50, confirmed: true }],
  } });
  observer.observe(snap([initial]));
  const paid = row({ timestamp: initial.timestamp, receiveStatus: { ...initial.receiveStatus!, phase: 'completed',
    confirmedSats: 150, receivedSats: 150, txids: [txid, other],
    transactions: [...initial.receiveStatus!.transactions!, { txid: other, amountSats: 100, confirmed: true }],
  } });
  assert.deepEqual(observer.observe(snap([paid])), [`bitcoin:${other}`]);
});

test('an observed reorg withholds a hidden receipt until reconfirmation and ignores older reads', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const counts: number[] = [];
  const monitor = watchForegroundReceipts(page, count => counts.push(count));
  const confirmed = row({ id: `transaction:${txid}`, txid, paymentHash: undefined });
  monitor.read(snap([]));
  monitor.read(snap([confirmed], 'one', start + 11));
  monitor.read(snap([{ ...confirmed, status: 'pending' }], 'one', start + 12));
  monitor.read(snap([confirmed], 'one', start + 11));
  page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(counts, []);
  monitor.read(snap([confirmed], 'one', start + 13));
  monitor.read(snap([confirmed], 'one', start + 14));
  assert.deepEqual(counts, [1]);
  monitor.stop();
});

test('a received funding offer alerts once when the actual open or splice locks', () => {
  const observer = new ReceiptObserver();
  observer.observe(snap([]));
  const channel = row({ kind: 'transfer', paymentHash: undefined, txid });
  const raw = row({ id: 'transaction:' + txid, txid, paymentHash: undefined });
  const paid = row({ receiveStatus: { method: 'direct-funding', phase: 'completed', fundingTxid: txid,
    paymentHash: hash, receivedSats: 150, confirmedSats: 150, pendingSats: 0, txids: [] } });
  const pending = { ...paid, status: 'pending' as const, receiveStatus: {
    ...paid.receiveStatus!, phase: 'pending' as const, pendingSats: 150, confirmedSats: 0 } };
  assert.deepEqual(observer.observe(snap([channel, raw, pending])), []);
  assert.deepEqual(observer.observe(snap([channel, raw, paid])), ['funding:' + txid]);
  // wallet-core moves the funding into an independent row when the invoice
  // also settles. Both payments use the same original request.
  const extra = { ...paid, id: 'funding:' + txid, paymentHash: undefined };
  const restored = new ReceiptObserver(observer.checkpoint());
  assert.deepEqual(restored.observe(snap([channel, raw, extra, row()])), ['lightning:' + hash]);
  assert.deepEqual(restored.observe(snap([extra, channel, raw, row()])), []);
  const chainFirst = new ReceiptObserver();
  chainFirst.observe(snap([]));
  assert.deepEqual(chainFirst.observe(snap([raw])), ['bitcoin:' + txid]);
  assert.deepEqual(chainFirst.observe(snap([channel, paid])), []);
  assert.equal(chainFirst.isConfirmed(`bitcoin:${txid}`), true);
});

test('internal, unavailable, reverted and incomplete channel funding evidence stays silent', () => {
  const valid = row({ receiveStatus: { method: 'direct-funding', phase: 'completed', fundingTxid: txid,
    paymentHash: hash, receivedSats: 150, confirmedSats: 150, pendingSats: 0, txids: [] } });
  const own = row({ kind: 'sent', txid });
  for (const records of [
    [own, valid], [row({ kind: 'transfer', txid })], [{ ...valid, receiveStatusUnavailable: true }],
    [{ ...valid, receiveStatus: { ...valid.receiveStatus!, fundingTxid: '' } }],
    [{ ...valid, receiveStatus: { ...valid.receiveStatus!, confirmedSats: 0 } }],
    [{ ...valid, receiveStatus: { ...valid.receiveStatus!, paymentHash: undefined } }],
    [{ ...valid, status: 'failed' as const }],
  ]) {
    const observer = new ReceiptObserver();
    observer.observe(snap([]));
    assert.deepEqual(observer.observe(snap(records)), []);
    assert.equal(observer.isConfirmed(`funding:${txid}`), false);
  }
});

test('units that arrive are a receipt by their payment hash, whatever they are worth in bitcoin', () => {
  const unit = { assetId: 'd'.repeat(64), shortId: 'dddddd\u{2026}dddddd', name: 'Regtest dollars', ticker: 'TUSD', decimals: 2, source: 'issuer' };
  const inUnits = (letter: string, units: string | null, over: Partial<Activity> = {}) =>
    row({ id: `payment:${letter.repeat(64)}`, paymentHash: letter.repeat(64), amountSats: 0, asset: { unit, units }, ...over });
  const known = (letter: string) => `lightning:${letter.repeat(64)}` as const;
  const observer = new ReceiptObserver();
  assert.deepEqual(observer.observe(snap([inUnits('1', '500')])), [], 'what was there before is no news');
  assert.deepEqual(observer.observe(snap([
    inUnits('2', '500'), inUnits('3', '18446744073709551115', { amountSats: 5000 }), inUnits('4', '700', { asset: { unit: { ...unit, assetId: 'e'.repeat(64) }, units: '700' } }),
    inUnits('5', '900', { asset: { unit: 'unknown', units: '900' } }), inUnits('6', null), row({ id: 'payment:7', paymentHash: '7'.repeat(64) }),
    inUnits('8', '100', { kind: 'request', status: 'pending' }), inUnits('9', '100', { kind: 'sent' }), inUnits('a', '100', { status: 'failed', asset: { unit, units: '100', lost: true } }),
  ])), ['2', '3', '4', '5', '6', '7'].map(known));
  const said = (...letters: string[]) => observer.summarize(letters.map(known));
  assert.deepEqual(said('2'), { count: 1, method: 'lightning', amountText: '5.00 TUSD' });
  assert.deepEqual(said('2', '3'), { count: 2, method: 'lightning', amountText: '184,467,440,737,095,516.15 TUSD' });
  for (const other of ['4', '5', '6', '7']) assert.deepEqual(said('2', other), { count: 2, method: 'lightning' }, other);
  for (const alone of ['5', '6']) assert.deepEqual(said(alone), { count: 1, method: 'lightning' }, alone);
  assert.deepEqual(said('7'), { count: 1, method: 'lightning', amountSats: 150 });
  assert.deepEqual(observer.observe(snap([inUnits('2', '500'), inUnits('8', '100')])), [known('8')], 'each once');

  const textOf = (over: Partial<typeof unit | { [key in keyof typeof unit]: null }>, units = '123456') => {
    observer.observe(snap([inUnits('2', units, { asset: { unit: { ...unit, ...over } as typeof unit, units } })]));
    return said('2')?.amountText;
  };
  assert.equal(textOf({ ticker: null }), '1,234.56 Regtest dollars');
  assert.equal(textOf({ decimals: 0 }, '18446744073709551615'), '18,446,744,073,709,551,615 TUSD');
  assert.equal(textOf({ ticker: null, name: 'x'.repeat(64) }), '1,234.56 ' + 'x'.repeat(31));
  assert.equal(textOf({ ticker: null, name: '\u{1F4B5}'.repeat(64) }), '1,234.56 ' + '\u{1F4B5}'.repeat(15), 'the phone counts to 40 as this does, and no character is cut in half');
  assert.equal(textOf({ ticker: null, name: 'Dollars\n\tof \u{0}\u{202e}\u{2028}the "test"' }), '1,234.56 Dollars of the "test"');
  assert.equal(textOf({ ticker: null, name: null }), undefined, 'an asset that nobody names');
  assert.equal(textOf({ decimals: null }), undefined);
});
