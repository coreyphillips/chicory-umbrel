import assert from 'node:assert/strict';
import test from 'node:test';
import { pubkyOf, payableEndpoints, fallbacks } from '../chicory/src/scenes/send/pubky.ts';
import { lookupPaymentList } from '../chicory/src/services/paykit.ts';

/** The owner in paykit-discovery's fixtures/discovery.json. */
const KEY = '5jsjx1o6fzu6aeeo697r3i5rx15zq41kikcye8wtwdqm4nb4tryo';
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const REGTEST = 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';
// BOLT 11's own vectors, both stamped 1496314658: one naming no amount or
// expiry, and 2500u (250,000 sats) expiring a minute on.
const STAMP_MS = 1_496_314_658_000;
const DONATION =
  'lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq9qrsgq357wnc5r2ueh7ck6q93dj32dlqnls087fxdwk8qakdyafkq3yap9us6v52vjjsrvywa6rt52cm9r9zqt8r2t7mlcwspyetp5h2tztugp9lfyql';
const COFFEE =
  'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';

const endpoint = (identifier: string, payload: string, appId = 'bitkit') => ({
  appId,
  identifier,
  payload,
});

test('a payment lookup accepts only a canonical public identity', () => {
  for (const identity of [KEY, 'pubky' + KEY, 'pubky://' + KEY]) assert.equal(pubkyOf(identity), KEY);
  for (const input of [KEY.toUpperCase(), KEY + '?amount=1', KEY + '/pay', KEY.slice(0, -1) + 'b', ADDRESS, DONATION])
    assert.equal(pubkyOf(input), null);
});

test('Paykit uses the wallet network, invoice expiry and the published order within each rail', () => {
  const list = [
    endpoint('btc-bitcoin-p2wpkh', ADDRESS),
    endpoint('btc-lightning-bolt12', 'lno1ignored'),
    endpoint('btc-regtest-p2wpkh', REGTEST),
    endpoint('btc-lightning-bolt11', JSON.stringify({ value: DONATION })),
    endpoint('btc-lightning-bolt11', COFFEE),
    endpoint('btc-bitcoin-p2tr', REGTEST),
  ];
  const usable = (network: string, now: number) => payableEndpoints(list, network, now).map(option => option.request);
  assert.deepEqual(usable('mainnet', STAMP_MS - 1), [DONATION, COFFEE, ADDRESS]);
  assert.deepEqual(usable('mainnet', STAMP_MS + 1000), [DONATION, ADDRESS]);
  assert.deepEqual(usable('mainnet', STAMP_MS + 7_200_000), [ADDRESS]);
  assert.deepEqual(usable('regtest', STAMP_MS), [REGTEST]);
  assert.deepEqual(usable('testnet', STAMP_MS), []);
});

test('only routing, funds or expiry refusals may try a later endpoint at the same amount', () => {
  const options = payableEndpoints([
    endpoint('btc-lightning-bolt11', DONATION),
    endpoint('btc-lightning-bolt11', COFFEE),
    endpoint('btc-bitcoin-p2wpkh', 'bitcoin:' + ADDRESS + '?amount=0.00001'),
    endpoint('btc-bitcoin-p2wpkh', ADDRESS),
  ], 'mainnet', STAMP_MS - 1);
  assert.deepEqual(fallbacks(options, 0, 'NO_ROUTE', 250_000), [1, 3]);
  assert.deepEqual(fallbacks(options, 0, 'INSUFFICIENT_FUNDS', 1000), [2, 3]);
  assert.deepEqual(fallbacks(options, 0, 'INVOICE_EXPIRED', 5000), [3]);
  assert.deepEqual(fallbacks(options, 0, 'UNCERTAIN', 1000), []);
  assert.deepEqual(fallbacks(options, 2, 'NO_ROUTE', 1000), []);
});

test('cancelling an old lookup terminates its worker and discards the response', async t => {
  let posted = '';
  let stopped = false;
  class TestWorker {
    postMessage(value: string) { posted = value; }
    terminate() { stopped = true; }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: TestWorker, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
  const controller = new AbortController();
  const running = lookupPaymentList(KEY, controller.signal);
  assert.equal(posted, KEY);
  controller.abort();
  await assert.rejects(running, /cancelled/);
  assert.equal(stopped, true);
});
