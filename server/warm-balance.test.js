'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const express = require('express');
const { mountWarmBalances, TTL_MS } = require('./warm-balance');

test('last confirmed sums are tab, wallet and network scoped, bounded, ordered and protected', async t => {
  const one = { id: 'w1', network: 'regtest' };
  const two = { id: 'w2', network: 'regtest' };
  const records = new Map([[one.id, one], [two.id, two]]);
  let clock = 1;
  const app = express();
  app.use(express.json());
  const guard = (req, res, next) => req.get('x-fixture-login') ? next() : res.sendStatus(403);
  const close = mountWarmBalances(app, { registry: records }, guard, () => clock);
  t.after(close);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const handle = 'ab'.repeat(24);
  const headers = { 'x-fixture-login': 'signed in', 'Content-Type': 'application/json', 'x-chicory-balance': '1', 'x-chicory-tab': handle };
  const path = '/wallets/w1/warm-balance/regtest';
  const url = 'http://127.0.0.1:' + server.address().port;
  const call = (route = path, options = {}) => fetch(url + route, { headers, ...options });
  const read = async (...args) => (await (await call(...args)).json()).result;
  assert.equal(await read(), null);
  const balance = { totalSats: 6321, availableSats: 6000, pendingSats: 321, receivableSats: 1000 };
  async function write(updatedAt, fields) {
    return call(path, { method: 'PUT', body: JSON.stringify({ balance: fields, updatedAt, history: ['never retained'] }) });
  }
  assert.equal((await write(7000, { ...balance, secret: 'never retained' })).status, 200);
  assert.equal((await write(6999, { ...balance, totalSats: 42 })).status, 200);
  assert.deepEqual(await read(), { updatedAt: 7000, balance });
  assert.equal(await read('/wallets/w2/warm-balance/regtest'), null);
  assert.equal(await read(path, { headers: { ...headers, 'x-chicory-tab': 'dc'.repeat(24) } }), null);
  assert.equal((await call()).headers.get('cache-control'), 'no-store');
  assert.equal((await call('/wallets/w1/warm-balance/mainnet')).status, 404);
  assert.equal((await call(path, { headers: { ...headers, 'x-fixture-login': '' } })).status, 403);
  assert.equal((await call(path, { headers: { ...headers, origin: 'https://other.example' } })).status, 403);
  assert.equal((await write(7001, { ...balance, availableSats: -1 })).status, 400);
  // What a channel on hold keeps is saved with them, and only while there is some.
  assert.equal((await write(7002, { ...balance, heldSats: 300 })).status, 200);
  assert.deepEqual(await read(), { updatedAt: 7002, balance: { ...balance, heldSats: 300 } });
  for (const heldSats of [-1, 1.5, '300', null]) assert.equal((await write(7003, { ...balance, heldSats })).status, 400);
  assert.equal((await write(7003, balance)).status, 200);
  assert.deepEqual(await read(), { updatedAt: 7003, balance });
  one.restoreHold = true;
  assert.equal((await call()).status, 404);
  delete one.restoreHold;
  clock += TTL_MS;
  assert.equal(await read(), null);
});
