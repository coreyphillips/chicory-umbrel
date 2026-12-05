import test from 'node:test';
import assert from 'node:assert/strict';
import { cachedAmountFormat, loadAmountFormat, saveAmountFormat } from './amountFormat.ts';
import type { AmountFormat } from './amountFormat.ts';
import { resetGenericPassword, setGenericPassword } from './keychain.ts';

const service = 'com.beignet.wallet.balance-face';

async function fixture() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  } });
  const dataset = { demo: 'false' };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset } } });
  await resetGenericPassword({ service });
  const state = { format: null as AmountFormat | null, offline: false };
  const writes: { format: AmountFormat; onlyIfUnset: boolean }[] = [];
  const mock = test.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/amount-format');
    if (state.offline) throw new Error('Offline');
    if (init.method === 'PUT') {
      const update = JSON.parse(String(init.body));
      writes.push(update);
      if (!update.onlyIfUnset || !state.format) state.format = update.format;
    }
    return Response.json({ ok: true, result: { format: state.format } });
  });
  return { state, writes, mock, dataset };
}

test('a fresh browser leaves migration open for a browser with an existing selection', async t => {
  const { state, writes, mock } = await fixture();
  t.after(() => mock.mock.restore());
  assert.equal(await loadAmountFormat(), 'symbol');
  assert.deepEqual(writes, []);
  await setGenericPassword('beignet-balance-face', 'sats', { service });
  assert.equal(await loadAmountFormat(), 'sats');
  assert.deepEqual(writes, [{ format: 'sats', onlyIfUnset: true }]);
  state.format = 'btc';
  assert.equal(await loadAmountFormat(), 'btc');
  assert.equal(await cachedAmountFormat(), 'btc');
  assert.equal(writes.length, 1);
});

test('rapid selections and an offline change reach the host in their final format', async t => {
  const { state, mock } = await fixture();
  t.after(() => mock.mock.restore());
  await Promise.all([saveAmountFormat('btc'), saveAmountFormat('sats')]);
  assert.equal(state.format, 'sats');
  state.offline = true;
  assert.equal(await saveAmountFormat('symbol'), 'symbol');
  assert.equal(await cachedAmountFormat(), 'symbol');
  state.offline = false;
  assert.equal(await loadAmountFormat(), 'symbol');
  assert.equal(state.format, 'symbol');
});

test('demo format changes stay in the demo even if its host uses a different format', async t => {
  const { state, dataset, mock } = await fixture();
  t.after(() => mock.mock.restore());
  state.format = 'btc';
  dataset.demo = 'true';
  assert.equal(await saveAmountFormat('sats'), 'sats');
  assert.equal(await loadAmountFormat(), 'sats');
  assert.equal(mock.mock.callCount(), 0);
  dataset.demo = 'false';
  assert.equal(await loadAmountFormat(), 'btc');
});
