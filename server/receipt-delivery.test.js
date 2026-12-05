'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createReceiptDelivery } = require('./receipt-delivery');

const grant = { walletId: 'one', network: 'regtest', deviceId: 'a'.repeat(64), enrollmentId: 'first' };
const subscription = { provider: 'test', token: 'initial' };
const row = (letter, time) => ({
  id: letter,
  kind: 'received',
  status: 'completed',
  paymentHash: letter.repeat(64),
  timestamp: time,
  amountSats: 500,
});
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-alerts-'));
  const f = { time: 10000, rows: [], sent: [], result: 'sent', approval: 'first' };
  const options = {
    directory,
    now: () => f.time,
    intervalMs: 600000,
    isApproved: (g) => g.enrollmentId === f.approval,
    snapshot: async (g) => ({
      wallet: { id: g.walletId, network: g.network },
      updatedAt: f.time,
      activity: f.rows,
    }),
    providers: {
      capabilities: () => ({}),
      validate: (s) => s,
      async send(sub, id, signal, receipt) {
        assert.equal(signal.aborted, false);
        f.sent.push({ sub, id, receipt });
        return f.result;
      },
    },
  };
  f.open = () => {
    f.worker = createReceiptDelivery(options);
  };
  f.open();
  t.after(async () => {
    await f.worker.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return f;
}
test('baselines enrollment and coalesces new receipts with no connected phone or browser', async (t) => {
  const f = fixture(t);
  f.rows = [row('a', f.time - 1)];
  await f.worker.setSubscription(grant, subscription);
  await f.worker.reconcile();
  assert.deepEqual(f.sent, []);
  await f.worker.close();
  f.time += 10;
  f.rows.push(row('b', f.time), row('c', f.time));
  f.open();
  await f.worker.reconcile();
  await f.worker.reconcile();
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0].sub, subscription);
  assert.match(f.sent[0].id, /^[a-f0-9-]{36}$/);
  await f.worker.close();
  f.open();
  await f.worker.reconcile();
  assert.equal(f.sent.length, 1);
});
test('retries persist, retain their delivery id, and require a currently settled receipt', async (t) => {
  const f = fixture(t);
  await f.worker.setSubscription(grant, subscription);
  f.rows = [row('a', ++f.time)];
  f.result = 'retry';
  await f.worker.reconcile();
  await f.worker.close();
  f.open();
  await f.worker.reconcile();
  assert.equal(f.sent.length, 1);
  f.time += 30001;
  f.rows[0].status = 'pending';
  await f.worker.reconcile();
  assert.equal(f.sent.length, 1);
  f.rows[0].status = 'completed';
  f.result = 'sent';
  const rotated = { ...subscription, token: 'updated' };
  await f.worker.setSubscription(grant, rotated);
  await f.worker.reconcile();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0].id, f.sent[1].id);
  assert.deepEqual(f.sent[1].sub, rotated);
});
test('revoking, re-pairing, and expired tokens discard old deliveries', async (t) => {
  const f = fixture(t);
  await f.worker.setSubscription(grant, subscription);
  f.rows = [row('b', ++f.time)];
  f.result = 'retry';
  await f.worker.reconcile();
  await f.worker.close();
  f.approval = 'another';
  f.open();
  const fresh = { ...grant, enrollmentId: 'another' };
  await f.worker.setSubscription(fresh, subscription);
  f.time += 31000;
  await f.worker.reconcile();
  assert.equal(f.sent.length, 1);
  await assert.rejects(f.worker.setSubscription(grant, subscription), { code: 'DEVICE_NOT_PAIRED' });
  f.result = 'expired';
  f.rows.push(row('c', ++f.time));
  await f.worker.reconcile();
  assert.equal(f.sent.length, 2);
  f.rows.push(row('d', ++f.time));
  await f.worker.reconcile();
  assert.equal(f.sent.length, 2);
  await f.worker.setSubscription(fresh, subscription);
  f.worker.revoke(fresh);
  f.rows.push(row('e', ++f.time));
  await f.worker.reconcile();
  assert.equal(f.sent.length, 2);
});
test('revocation racing a slow enrollment cannot reinstall its notification route', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-race-'));
  let unblock;
  const slow = new Promise((resolve) => {
    unblock = resolve;
  });
  const worker = createReceiptDelivery({
    directory: dir,
    isApproved: () => true,
    snapshot: () => slow,
    providers: {
      validate: (s) => s,
      capabilities: () => ({}),
      send: () => assert.fail('revoked registration'),
    },
  });
  t.after(async () => {
    await worker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const registration = worker.setSubscription(grant, subscription);
  worker.revoke(grant);
  unblock({ wallet: { id: grant.walletId, network: grant.network }, updatedAt: 100, activity: [] });
  await assert.rejects(registration, { code: 'DEVICE_NOT_PAIRED' });
  await worker.reconcile();
});
test('one wallet settlement only reaches its own subscription', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-scope-'));
  const g2 = { ...grant, walletId: 'two', enrollmentId: 'second' };
  let active = false;
  const sent = [];
  const worker = createReceiptDelivery({
    directory: dir,
    isApproved: () => true,
    snapshot: async (g) => ({
      wallet: { id: g.walletId, network: g.network },
      updatedAt: active ? 101 : 100,
      activity: active && g.walletId === 'one' ? [row('c', 101)] : [],
    }),
    providers: {
      validate: (s) => s,
      capabilities: () => ({}),
      send: async (s) => {
        sent.push(s.token);
        return 'sent';
      },
    },
  });
  t.after(async () => {
    await worker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await worker.setSubscription(grant, subscription);
  await worker.setSubscription(g2, { ...subscription, token: 'second' });
  active = true;
  await worker.reconcile();
  assert.deepEqual(sent, ['initial']);
});

test('reconnect delivers an external locked funding once and waits through unavailable or reverted evidence', async t => {
  const f = fixture(t);
  await f.worker.setSubscription(grant, subscription);
  const txid = 'f'.repeat(64), payment = row('d', ++f.time);
  const transfer = { ...payment, kind: 'transfer', txid, paymentHash: undefined };
  const status = { method: 'direct-funding', phase: 'pending', fundingTxid: txid, txids: [],
    paymentHash: payment.paymentHash, receivedSats: payment.amountSats, confirmedSats: 0, pendingSats: payment.amountSats };
  f.rows = [transfer, { ...payment, status: 'pending', receiveStatus: status }];
  await f.worker.reconcile();
  assert.deepEqual(f.sent, []);
  await f.worker.close();
  f.open();
  f.result = 'retry';
  const paid = { ...payment, receiveStatus: { ...status, phase: 'completed', confirmedSats: payment.amountSats, pendingSats: 0 } };
  f.rows = [transfer, paid];
  await f.worker.reconcile();
  assert.equal(f.sent.length, 1);
  f.time += 30001;
  f.rows = [transfer, { ...paid, receiveStatusUnavailable: true }];
  await f.worker.reconcile();
  f.rows = [transfer];
  await f.worker.reconcile();
  assert.equal(f.sent.length, 1);
  f.result = 'sent';
  f.rows = [transfer, paid];
  await f.worker.reconcile();
  await f.worker.reconcile();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0].id, f.sent[1].id);
});

test('pausing a server drops its queued alerts, keeps enrollment, and resumes for new receipts', async t => {
  const { createReceiptProviders } = require('./receipt-providers');
  const { createECDH, randomBytes } = require('node:crypto');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-pause-'));
  const sent = [];
  const provider = createReceiptProviders(directory, {}, { post: async details => {
    sent.push(details.endpoint);
    return 'retry';
  } });
  const server = 'https://push.example.org';
  const key = createECDH('prime256v1');
  const subscription = { provider: 'unifiedpush', endpoint: server + '/receipt',
    keys: { p256dh: key.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
  const activity = [];
  let time = 100;
  const worker = createReceiptDelivery({ directory, providers: provider, isApproved: () => true,
    now: () => time, snapshot: async () => ({ wallet: { id: grant.walletId, network: grant.network }, updatedAt: time, activity }) });
  t.after(async () => { await worker.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  worker.setAndroidSettings({ enabled: true, origins: [server] });
  await worker.setSubscription(grant, subscription);
  activity.push(row('a', ++time));
  await worker.reconcile();
  assert.equal(sent.length, 1);
  worker.setAndroidSettings({ enabled: true, origins: ['https://elsewhere.example'] });
  await assert.rejects(worker.setSubscription(grant, subscription), { code: 'INVALID_SUBSCRIPTION' });
  time += 31000;
  activity.push(row('b', time));
  await worker.reconcile();
  assert.equal(sent.length, 1);
  worker.setAndroidSettings({ enabled: false, origins: [server] });
  await assert.rejects(worker.setSubscription(grant, subscription), { code: 'PUSH_UNAVAILABLE' });
  worker.setAndroidSettings({ enabled: true, origins: [server] });
  await worker.reconcile();
  assert.equal(sent.length, 1);
  activity.push(row('c', ++time));
  await worker.reconcile();
  assert.deepEqual(sent, [subscription.endpoint, subscription.endpoint]);
});

test('removing a server while a phone registers prevents enrollment after its snapshot resolves', async t => {
  const { createReceiptProviders } = require('./receipt-providers');
  const { createECDH, randomBytes } = require('node:crypto');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-enroll-'));
  const provider = createReceiptProviders(directory, {}, { post: async () => assert.fail('unexpected delivery') });
  const server = 'https://push.example.org';
  const subscription = { provider: 'unifiedpush', endpoint: server + '/receipt',
    keys: { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
  const snapshot = Promise.withResolvers();
  let scans = 0;
  const worker = createReceiptDelivery({ directory, providers: provider, isApproved: () => true,
    snapshot: () => { scans++; return snapshot.promise; } });
  t.after(async () => { await worker.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  worker.setAndroidSettings({ enabled: true, origins: [server] });
  const registration = worker.setSubscription(grant, subscription);
  worker.setAndroidSettings({ enabled: false, origins: [server] });
  snapshot.resolve({ wallet: { id: grant.walletId, network: grant.network }, updatedAt: 100, activity: [] });
  await assert.rejects(registration, { code: 'PUSH_UNAVAILABLE' });
  await worker.reconcile();
  assert.equal(scans, 1);
});

test('each phone controls its preview and a retried batch uses current confirmation evidence', async t => {
  const f = fixture(t);
  const details = { provider: 'unifiedpush', showDetails: true };
  const otherPhone = { ...grant, deviceId: 'b'.repeat(64) };
  await f.worker.setSubscription(grant, details);
  await f.worker.setSubscription(otherPhone, { provider: 'unifiedpush' });
  const deposit = { ...row('b', ++f.time), amountSats: 4200, receiveStatus: {
    method: 'bitcoin', phase: 'partial', transactions: [
      { txid: 'a'.repeat(64), amountSats: 180, confirmed: true },
      { txid: 'd'.repeat(64), amountSats: 4020, confirmed: false },
    ],
  } };
  f.rows = [deposit, row('c', f.time)];
  f.result = 'retry';
  await f.worker.reconcile();
  assert.deepEqual(f.sent.map(d => d.receipt), [{ count: 2, amountSats: 680 }, undefined]);
  await f.worker.close();
  f.open();
  f.time += 31000;
  deposit.receiveStatus.transactions[0].confirmed = false;
  await f.worker.reconcile();
  assert.deepEqual(f.sent.slice(2).map(d => d.receipt), [{ count: 1, amountSats: 500, method: 'lightning' }, undefined]);
  await f.worker.setSubscription(grant, { provider: 'unifiedpush' });
  f.result = 'sent';
  f.time += 65000;
  await f.worker.reconcile();
  assert.deepEqual(f.sent.slice(4).map(d => d.receipt), [undefined, undefined]);
});

test('detailed alerts count each confirmed identity once and omit ambiguous or unsafe totals', async t => {
  const f = fixture(t);
  await f.worker.setSubscription(grant, { provider: 'unifiedpush', showDetails: true });
  const tx = { ...row('a', ++f.time), txid: 'a'.repeat(64) };
  f.rows = [tx, { ...tx, id: 'another activity row', amountSats: 100 }];
  await f.worker.reconcile();
  assert.deepEqual(f.sent[0].receipt, { count: 1, method: 'bitcoin' });
  f.rows.push({ ...row('b', ++f.time), amountSats: Number.MAX_SAFE_INTEGER }, row('c', f.time));
  await f.worker.reconcile();
  assert.deepEqual(f.sent[1].receipt, { count: 2, method: 'lightning' });
});

test('a queued on-chain receipt that resolves to direct funding shows the confirmed funding amount', async t => {
  const f = fixture(t);
  await f.worker.setSubscription(grant, { provider: 'unifiedpush', showDetails: true });
  const txid = 'f'.repeat(64);
  f.rows = [{ ...row('a', ++f.time), txid }];
  f.result = 'retry';
  await f.worker.reconcile();
  assert.deepEqual(f.sent[0].receipt, { count: 1, method: 'bitcoin', amountSats: 500 });
  const funding = row('b', f.time);
  f.rows = [{ ...funding, receiveStatus: { method: 'direct-funding', phase: 'completed', fundingTxid: txid,
    paymentHash: funding.paymentHash, receivedSats: 500, confirmedSats: 500, pendingSats: 0 } }];
  f.result = 'sent';
  f.time += 31000;
  await f.worker.reconcile();
  assert.equal(f.sent[0].id, f.sent[1].id);
  assert.deepEqual(f.sent[1].receipt, { count: 1, method: 'direct-funding', amountSats: 500 });
});
