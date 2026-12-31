'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PhonePairing } = require('./phone-pairing');
const { PhoneTransport, ALPN, frame, packetError, REQUEST_LIMIT } = require('./phone-transport');
const { scopedFetch, createControllerWalletClient } = require('./controller-wallet');

const dev = '12'.repeat(32);
const other = 'fe'.repeat(32);
const scope = { walletId: 'wal1', network: 'regtest' };
function setup(t, createClient = () => ({ snapshot: () => ({}), send: () => ({}) })) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-phones-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = { id: scope.walletId, network: scope.network, name: 'Test wallet', nodeId: 'node-1' };
  let now = 0;
  const delivery = {
    capabilities: () => ({ apns: false, unifiedpush: false }),
    setSubscription: async (grant, subscription) => ({ deviceId: grant.deviceId, enabled: !!subscription }),
    revoke: async () => {},
  };
  const build = () => {
    const registry = Object.assign(new Map([[record.id, record]]), { asset: () => undefined });
    const pair = new PhonePairing({ manager: { registry },
      file: path.join(root, 'pairing.json'), now: () => now, createClient });
    pair.delivery = delivery;
    return pair;
  };
  const pair = build();
  pair.key();
  function invite() {
    const uri = new URL(pair.invite(record.id, { host: other }).uri);
    return { ...scope, op: 'claim', invite: uri.searchParams.get('invite'), label: 'My phone' };
  }
  function claim() { return pair.dispatch(dev, invite()); }
  async function approve(spend = false) {
    const { code } = await claim();
    pair.approve(record.id, { deviceId: dev, code, spend });
  }
  return { pair, build, advance: ms => { now += ms; }, record, invite, claim, approve };
}

test('an expiring invitation can only be claimed and approved for one authenticated phone', async t => {
  const { pair, invite, advance, record } = setup(t);
  const old = invite();
  const current = invite();
  const denied = { code: 'INVALID_INVITATION' };
  await assert.rejects(pair.dispatch(dev, old), denied);
  await assert.rejects(pair.dispatch(dev, { ...current, network: 'mainnet' }), denied);
  const claim = await pair.dispatch(dev, current);
  assert.match(claim.code, /^\d{6}$/);
  assert.deepEqual(await pair.dispatch(dev, current), claim);
  await assert.rejects(pair.dispatch(other, { ...current, deviceId: dev }), denied);
  await assert.rejects(pair.dispatch(dev, { ...scope, op: 'notifications', subscription: null }), { code: 'DEVICE_NOT_PAIRED' });
  assert.throws(() => pair.approve(record.id, { deviceId: dev, code: 'wrong', spend: true }), { code: 'INVALID_APPROVAL' });
  advance(300_000);
  assert.deepEqual(pair.list(record.id).pending, []);
  assert.throws(() => pair.approve(record.id, { deviceId: dev, code: claim.code, spend: true }), { code: 'INVALID_APPROVAL' });
});

test('durable scoped consent excludes admin, spends by default and another phone or wallet', async t => {
  const { pair, approve, build, record } = setup(t);
  await approve();
  const restarted = build();
  const expected = { ...scope, name: record.name, state: 'approved', permissions: { spend: false },
    notifications: { apns: false, unifiedpush: false } };
  assert.deepEqual(restarted.key(), pair.key());
  assert.deepEqual(await restarted.dispatch(dev, { ...scope, op: 'status' }), expected);
  const call = (action, args = []) => restarted.dispatch(dev, { ...scope, op: 'wallet', action, args });
  await assert.rejects(call('send', [{}]), { code: 'SPEND_DISABLED' });
  for (const action of ['getMnemonic', '_request', 'constructor', 'startWallet', 'prepareDrain', 'setAndroidSettings', '__proto__'])
    await assert.rejects(call(action), { code: 'UNSUPPORTED_ACTION' });
  assert.deepEqual(await call('snapshot'), {});
  const notice = { ...scope, op: 'notifications', subscription: {}, deviceId: other };
  assert.deepEqual(await restarted.dispatch(dev, notice), { deviceId: dev, enabled: true });
  await assert.rejects(restarted.dispatch(other, { ...notice, deviceId: dev }), { code: 'DEVICE_NOT_PAIRED' });
  for (const change of [{ walletId: 'wal2' }, { network: 'mainnet' }])
    await assert.rejects(restarted.dispatch(dev, { ...notice, ...change }), { code: 'DEVICE_NOT_PAIRED' });
  record.nodeId = 'different wallet';
  await assert.rejects(restarted.dispatch(dev, { ...scope, op: 'status' }), { code: 'DEVICE_NOT_PAIRED' });
});

test('a phone that was away can call for a day after it was taken off the list, and hears that', async t => {
  const { pair, build, approve, invite, advance, record } = setup(t);
  const day = 86_400_000;
  assert.equal(pair.expects(), false, 'nobody was ever paired');
  invite();
  assert.equal(pair.expects(), true);
  advance(300_000);
  assert.equal(pair.expects(), false, 'nobody used the code');
  await approve();
  advance(30 * day);
  assert.equal(pair.expects(), true);
  assert.deepEqual(await pair.revoke(record.id, other), { revoked: true });
  await pair.revoke(record.id, dev);
  // The app can start anew in that time.
  for (const [ms, expected] of [[0, true], [day - 1, true], [1, false], [day, false]]) {
    advance(ms);
    const restarted = build();
    assert.equal(restarted.expects(), expected, String(ms));
    await assert.rejects(restarted.dispatch(dev, { ...scope, op: 'status' }), { code: 'DEVICE_NOT_PAIRED' });
  }
  advance(-3 * day);
  assert.equal(build().expects(), false, 'a clock that was wrong keeps nothing open');
  await approve();
  assert.equal(build().expects(), true);
});

test('re-enrollment with the same phone key cannot authorize an older payment in flight', async t => {
  let reviewed, proceed, dispatched = 0;
  const waiting = new Promise(ok => { reviewed = ok; });
  const hold = new Promise(ok => { proceed = ok; });
  const { approve, pair, build } = setup(t, ({ authorize }) => ({
    async send() { reviewed(); await hold; authorize(true); dispatched++; return {}; },
  }));
  await approve(true);
  const pending = pair.dispatch(dev, { ...scope, op: 'wallet', action: 'send', args: [{}] });
  await waiting;
  await pair.dispatch(dev, { ...scope, op: 'forget' });
  assert.equal(build().isApproved({ ...scope, deviceId: dev }), false);
  await approve(true);
  proceed();
  await assert.rejects(pending, { code: 'DEVICE_NOT_PAIRED' });
  assert.equal(dispatched, 0);
});

test('the wallet-core transport pins loopback, paths, methods, redirects and final spend authorization', async () => {
  const checks = [];
  const controller = scopedFetch({ walletId: 'w', origin: () => 'http://127.0.0.1:1234', authorize: spend => checks.push(spend),
    fetch: (url, options) => ({ url: url.href, redirect: options.redirect }) });
  assert.deepEqual(controller('/wallets/w/api/balance', { method: 'GET' }), { url: 'http://127.0.0.1:1234/wallets/w/api/balance', redirect: 'error' });
  controller('/wallets/w/api/invoice/pay-safe', { method: 'POST' });
  assert.deepEqual(checks, [false, true]);
  for (const [url, method] of [['/api/config', 'POST'], ['/api/wallets', 'GET'], ['/wallets/w/api/mnemonic', 'GET'],
    ['/api/wallets/w/recovery-phrase', 'POST'], ['/wallets/X/api/info', 'GET'], ['https://untrusted.invalid/wallets/w/api/info', 'GET'],
    ['/wallets/w/api/drain/send', 'POST'], ['/wallets/w/api/invoice/pay-safe', 'GET']])
    assert.throws(() => controller(url, { method }), { code: 'UNSUPPORTED_ACTION' });
  const client = await createControllerWalletClient({ walletId: 'w', origin: () => 'http://127.0.0.1:1234', fetch: () => assert.fail('unexpected fetch') });
  await assert.rejects(client.send({ id: 'unreviewed' }), { code: 'INVALID_REVIEW' });
});

test('native iroh accepts bounded frames and authenticates each request on a fresh connection', { timeout: 30_000 }, async t => {
  const { Endpoint, EndpointId, EndpointAddr, RelayMode } = require('@number0/iroh/index.js');
  const { pair } = setup(t);
  const host = new PhoneTransport(pair, { localOnly: true });
  t.after(() => host.close());
  const address = await host.address();
  const qr = new URL(pair.invite(scope.walletId, address).uri);
  const b = Endpoint.builder();
  b.applyMinimal(); b.relayMode(RelayMode.disabled());
  b.bindAddr('127.0.0.1:0'); b.bindAddr('[::1]:0');
  const phone = await b.bind();
  t.after(() => phone.close());
  const target = new EndpointAddr(EndpointId.fromBytes(Array.from(Buffer.from(qr.searchParams.get('host'), 'hex'))),
    null, qr.searchParams.getAll('addr'));
  const deviceId = Buffer.from(phone.id().toBytes()).toString('hex');
  async function raw(bytes) {
    const conn = await phone.connect(target, ALPN);
    try {
      const stream = await conn.openBi();
      await stream.send.writeAll(Array.from(bytes));
      await stream.send.finish();
      const size = Buffer.from(await stream.recv.readExact(4)).readUInt32BE();
      const payload = Buffer.from(await stream.recv.readExact(size)).toString();
      return JSON.parse(payload);
    } finally { conn.close(0n, []); }
  }
  const oversized = Buffer.alloc(4);
  oversized.writeUInt32BE(REQUEST_LIMIT + 1);
  assert.equal((await raw(oversized)).error.code, 'INVALID_REQUEST');
  const request = value => raw(frame({ ...scope, ...value }));
  assert.equal((await request({ op: 'status' })).error.code, 'DEVICE_NOT_PAIRED');
  const claim = await request({ op: 'claim', label: 'Phone', invite: qr.searchParams.get('invite') });
  assert.equal(claim.ok, true);
  assert.equal(pair.list(scope.walletId).pending[0].deviceId, deviceId);
  pair.approve(scope.walletId, { deviceId, code: claim.result.code, spend: false });
  assert.equal((await request({ op: 'status' })).result.permissions.spend, false);
  assert.equal((await request({ op: 'wallet', action: 'snapshot', args: [] })).ok, true);
  assert.equal((await request({ op: 'forget' })).result.revoked, true);
  assert.equal((await request({ op: 'status' })).error.code, 'DEVICE_NOT_PAIRED');
});

test('changing approval after a dispatched send preserves an uncertain outcome', async t => {
  let sent, complete;
  const dispatched = new Promise(ok => { sent = ok; });
  const processing = new Promise(ok => { complete = ok; });
  const { approve, pair } = setup(t, ({ authorize }) => ({
    async send() { authorize(true); sent(); await processing; return { status: 'completed' }; },
  }));
  await approve(true);
  const pending = pair.dispatch(dev, { ...scope, op: 'wallet', action: 'send', args: [{}] });
  await dispatched;
  await pair.revoke(scope.walletId, dev);
  complete();
  await assert.rejects(pending, { code: 'RESULT_UNCERTAIN' });
});
test('an error on the wire is its code and its sentence, and nothing else', () => {
  const error = Object.assign(new Error('Busy.', { cause: new Error('/data') }), { public: true, code: 'SWITCH_BUSY', retryAt: 1000000060000,
    status: 409, needs: { side: 'wallet', sats: 5 }, details: { path: '/data' }, refused: true });
  assert.deepEqual(packetError(error), { code: 'SWITCH_BUSY', message: 'Busy.' });
});
