'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const express = require('express');
const { once } = require('node:events');
const { WalletManager } = require('./wallet-manager');
const { createAccessGuard } = require('./access-control');
const { openPaymentNotes, mountPaymentNotes } = require('./payment-notes');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-payment-notes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const records = new Map(['daily', 'savings'].map(id => [id, { id, network: 'regtest' }]));
  const manager = Object.assign(Object.create(WalletManager.prototype), {
    registry: { get: id => records.get(id), list: () => [...records.values()], remove: id => records.delete(id) },
    paths: id => ({ base: path.join(root, 'wallets', id) }),
    runtime: new Map(), channelLogs: new Map(), heldSpliceLogs: new Map(), fallbackLogs: new Map(),
    async stopWallet() {}, async init() {}, async shutdown() {}, async _daemonCall() { return []; },
  });
  return { root, manager };
}

test('Authenticated hosted note edits survive reload and reconcile without overwriting another note', async t => {
  const { root, manager } = fixture(t);
  const app = express();
  app.use(express.json());
  mountPaymentNotes(app, manager, createAccessGuard({ allowTrustAll: false }).strict);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/wallets/daily/payment-notes/regtest';
  assert.equal((await fetch(url, { headers: { Origin: 'https://another.example', 'X-Chicory-Notes': '1' } })).status, 403);
  assert.equal((await fetch(url)).status, 403);
  const call = async (method, body) => {
    const response = await fetch(url, {
      method, headers: { 'X-Chicory-Notes': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).result;
  };
  const raw = 'transaction:one';
  const key = 'activity:one';
  await call('PUT', { key: raw, note: { text: ' first ', address: 'address' } });
  await call('PUT', { key, note: { text: 'separate' } });
  const both = [[raw, { text: 'first', address: 'address' }], [key, { text: 'separate' }]];
  assert.deepEqual(await call('POST', { moves: [[raw, key]] }), both);
  await call('PUT', { key, note: { text: '  ' } });
  await call('PUT', { key: raw, note: { text: ' my local receipt ' } });
  const moved = [[key, { text: 'my local receipt', address: 'address' }]];
  assert.deepEqual(await call('POST', { moves: [[raw, key]] }), moved);
  assert.deepEqual(await call('POST', { moves: [[raw, key]] }), moved, 'retries are idempotent');
  assert.deepEqual(await call('GET'), moved);
  const bytes = fs.readFileSync(path.join(root, 'wallets/daily/payment-notes/regtest.json'));
  assert.equal(Buffer.from(JSON.parse(bytes).tag, 'base64').length, 16);
  assert.equal(bytes.includes(Buffer.from('my local receipt')), false);
  assert.deepEqual(openPaymentNotes(manager, 'savings', 'regtest').read(), []);
  assert.throws(() => openPaymentNotes(manager, 'daily', 'mainnet'), { statusCode: 404 });
  assert.throws(() => openPaymentNotes(manager, 'unknown', 'regtest'), { statusCode: 404 });
  const otherWalletData = path.join(root, 'wallets/daily/retain.json');
  fs.writeFileSync(otherWalletData, '{}');
  await manager.deleteWallet('daily');
  assert.equal(fs.existsSync(path.join(root, 'wallets/daily/payment-notes')), false);
  assert.equal(fs.existsSync(otherWalletData), true);
});

test('damaged ciphertext and a missing key preserve the original notes on disk', t => {
  const { root, manager } = fixture(t);
  const open = () => openPaymentNotes(manager, 'daily', 'regtest');
  open().save({ key: 'receipt', note: { text: 'wallet note' } });
  const directory = path.join(root, 'wallets/daily/payment-notes');
  const file = path.join(directory, 'regtest.json');
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{}');
  assert.throws(open, { statusCode: 503 });
  fs.writeFileSync(file, original);
  fs.unlinkSync(path.join(directory, 'key'));
  assert.throws(open, { statusCode: 503 });
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('a browser without Fetch Metadata still compares the scheme of an owner request', async t => {
  const { manager } = fixture(t);
  const app = express();
  mountPaymentNotes(app, manager, createAccessGuard({ allowTrustAll: false }).strict);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const host = '127.0.0.1:' + server.address().port;
  const url = 'http://' + host + '/wallets/daily/payment-notes/regtest';
  for (const [scheme, status] of [['http', 200], ['https', 403]]) {
    const result = await fetch(url, { headers: { Origin: scheme + '://' + host, 'X-Chicory-Notes': '1' } });
    assert.equal(result.status, status);
  }
});
