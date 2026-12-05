import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_PRIMARY_URI } from '@beignet/wallet-core';
import {
  createHostWalletClient,
  createSameOriginWalletFetch,
} from './walletClient.ts';

const NOW = 1_788_600_000_000;
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// Parser-only fixture; the fake daemon below supplies its decoded fields.
const INVOICE = 'lnbc100u1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq5px80g';
const HASH = 'ab'.repeat(32);
const record = {
  id: 'wallet-1', name: 'My wallet', network: 'mainnet', status: 'running',
  lfbw: {
    enabled: true, primaryUri: DEFAULT_PRIMARY_URI,
    primaryPubkey: DEFAULT_PRIMARY_URI.split('@')[0], setup: 'ready',
  },
};

function response(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: status < 400, result }), {
    status, headers: { 'Content-Type': 'application/json' },
  });
}

function fixture(
  handler: (path: string, init: RequestInit) => Response | Promise<Response>,
  walletId?: string,
) {
  const calls: { path: string; init: RequestInit }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const path = String(input);
    calls.push({ path, init });
    assert.match(path, /^\/(?:api|wallets)\//);
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    assert.equal(JSON.stringify(init).includes('umbrel-session-cookie'), false);
    return handler(path, init);
  };
  return { client: createHostWalletClient({ walletId, fetch, now: () => NOW }), calls };
}

test('lists only Lightning-first wallets and retains shared selection validation', async () => {
  const { client, calls } = fixture(path => {
    assert.equal(path, '/api/wallets');
    return response([{ ...record, firstOpenBackupPending: true }, { ...record, id: 'ordinary', lfbw: { enabled: false } }]);
  });
  const list = await client.listWallets();
  assert.deepEqual(list.map(wallet => wallet.id), ['wallet-1']);
  assert.equal(list[0].firstOpenBackupPending, true);
  client.selectWallet('wallet-1');
  assert.equal(client.connection.walletId, 'wallet-1');
  assert.throws(() => client.selectWallet('../other'), { code: 'INVALID_WALLET' });
  assert.equal(calls.length, 1);
});

test('startup watches only connected, configured peers for the currently selected wallet', async () => {
  const peers = Promise.withResolvers<Response>();
  const { client, calls } = fixture(() => peers.promise, record.id);
  const key = record.lfbw.primaryPubkey;
  const pending = client.hasConnectedPrimary([key]);
  client.selectWallet('wallet-2');
  peers.resolve(response([{ pubkey: key.toUpperCase(), state: 'ready' }, { pubkey: 'other', state: 'disconnected' }]));
  assert.equal(await pending, false, 'a late peer read belongs to the old wallet');
  const open = fixture(() => response([{ pubkey: key.toUpperCase(), connected: true }]), record.id).client;
  assert.equal(await open.hasConnectedPrimary(['different']), false);
  assert.equal(await open.hasConnectedPrimary(['different', key]), true);
  assert.deepEqual(calls.map(call => call.path), ['/wallets/wallet-1/api/peers']);
});

test('the initial snapshot reads supported channel activity alongside a pending daemon read', async () => {
  const info = Promise.withResolvers<Response>();
  const { client, calls } = fixture(path => {
    if (path === '/api/config') return response({ channelSendAvailable: true });
    if (path === '/api/wallets/wallet-1') return response(record);
    if (path.endsWith('/api/info')) return info.promise;
    return response([]);
  }, record.id);
  await client.getConfig();
  const read = client.snapshot();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(call => call.path === '/api/config').length, 1);
  assert.ok(calls.some(call => call.path.endsWith('/api/channel-send/list')));
  info.resolve(response(null, 503));
  await assert.rejects(read);
});

test('new wallet creation remains on the create route and selects its record', async () => {
  const { client, calls } = fixture((path, init) => {
    assert.equal(path, '/api/wallets');
    assert.equal(init.method, 'POST');
    assert.equal(Object.hasOwn(JSON.parse(String(init.body)), 'mnemonic'), false);
    return response({ record, mnemonic: PHRASE });
  });
  const created = await client.createWallet({ name: 'My wallet' });
  assert.equal(created.mnemonic, PHRASE);
  assert.equal(client.connection.walletId, record.id);
  assert.equal(calls.length, 1);
});

test('first open and its backup confirmation use guarded, phrase-free host requests', async () => {
  const settings = {
    network: 'mainnet' as const, primaryUri: DEFAULT_PRIMARY_URI,
    electrum: { host: 'electrum.local', port: 50001, tls: false },
  };
  const { client, calls } = fixture((path, init) => {
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('x-chicory-first-open'), '1');
    if (path === '/api/wallets/first-open') {
      assert.deepEqual(JSON.parse(String(init.body)), settings);
      return response({ walletId: record.id, backupPending: true });
    }
    assert.equal(path, '/api/wallets/wallet-1/first-backup-saved');
    assert.equal(init.body, '{}');
    return response({});
  });
  assert.equal(await client.ensureFirstWallet(settings), record.id);
  await assert.rejects(client.acknowledgeFirstWalletBackup(record.id), { code: 'WALLET_CHANGED' });
  client.selectWallet(record.id);
  await client.acknowledgeFirstWalletBackup(record.id);
  assert.equal(calls.length, 2);
  const skipped = fixture(() => response({ walletId: null, backupPending: false }));
  assert.equal(await skipped.client.ensureFirstWallet(settings), null);
  for (const malformed of [null, {}, { walletId: '../lost', backupPending: true }, { walletId: null, backupPending: true }]) {
    const invalid = fixture(() => response(malformed));
    await assert.rejects(invalid.client.ensureFirstWallet(settings), { code: 'INVALID_RESPONSE' });
  }
});

test('restoring routes the normalized phrase to import once and never generates a wallet', async () => {
  const { client, calls } = fixture((path, init) => {
    assert.equal(path, '/api/wallets/import');
    assert.equal(init.method, 'POST');
    const body = JSON.parse(String(init.body));
    assert.equal(body.mnemonic, PHRASE);
    assert.equal(body.recoveryMode, 'peer-storage');
    assert.equal(body.lfbw.enabled, true);
    return response({ record });
  });
  const imported = await client.createWallet({ mnemonic: `  ${PHRASE.toUpperCase()}  ` });
  assert.equal(imported.id, record.id);
  assert.equal(Object.hasOwn(imported, 'mnemonic'), false);
  assert.equal(calls.length, 1);
});

test('malformed restore input is refused before any network request', async () => {
  const { client, calls } = fixture(() => { throw new Error('Unexpected request'); });
  await assert.rejects(client.createWallet({ mnemonic: 'too short' }), { code: 'INVALID_MNEMONIC' });
  assert.equal(calls.length, 0);
});

test('recovery phrase uses a manager POST with no caching and keeps epoch protection', async () => {
  let resolve: (value: Response) => void = () => {};
  const pending = new Promise<Response>(done => { resolve = done; });
  const { client, calls } = fixture(() => pending, record.id);
  const phrase = client.getRecoveryPhrase();
  assert.equal(calls[0].path, '/api/wallets/wallet-1/recovery-phrase');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, '{}');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  client.selectWallet('wallet-2');
  resolve(response({ mnemonic: PHRASE }));
  await assert.rejects(phrase, { code: 'WALLET_CHANGED' });
});

test('recovery phrase succeeds only through explicit retrieval', async () => {
  const { client, calls } = fixture(() => response({ mnemonic: PHRASE }), record.id);
  assert.equal(await client.getRecoveryPhrase(), PHRASE);
  assert.equal(calls.length, 1);
});

test('config, start and stop use the authenticated same-origin manager', async () => {
  const { client, calls } = fixture(path => response(path === '/api/config'
    ? { lfbwAvailable: true } : record), record.id);
  assert.equal((await client.getConfig()).lfbwAvailable, true);
  await client.startWallet();
  await client.stopWallet();
  assert.deepEqual(calls.map(call => [call.path, call.init.method]), [
    ['/api/config', 'GET'],
    ['/api/wallets/wallet-1/start', 'POST'],
    ['/api/wallets/wallet-1/stop', 'POST'],
  ]);
});

test('stop without a selected wallet never sends a request', async () => {
  const { client, calls } = fixture(() => response(null));
  await assert.rejects(client.stopWallet(), { code: 'NO_WALLET' });
  assert.equal(calls.length, 0);
});

test('Electrum settings PATCH only the selected wallet through the manager', async () => {
  const electrum = { host: 'electrum.local', port: 50001, tls: false };
  const { client, calls } = fixture((path, init) => {
    assert.equal(path, '/api/wallets/wallet-1');
    assert.equal(init.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init.body)), { electrum });
    return response(record);
  }, record.id);
  await client.updateWalletSettings({ electrum });
  assert.equal(calls.length, 1);
  assert.equal(client.connection.walletId, record.id);
});

test('settings without a wallet are refused, and a late PATCH cannot update another selection', async () => {
  const electrum = { host: 'electrum.local', port: 50001, tls: false };
  let resolve: (value: Response) => void = () => {};
  const { client, calls } = fixture(() => new Promise<Response>(done => { resolve = done; }));
  await assert.rejects(client.updateWalletSettings({ electrum }), { code: 'NO_WALLET' });
  assert.equal(calls.length, 0);
  client.selectWallet(record.id);
  const save = client.updateWalletSettings({ electrum });
  client.selectWallet('wallet-2');
  client.selectWallet(record.id);
  resolve(response(record));
  await assert.rejects(save, { code: 'WALLET_CHANGED' });
});

test('transport refuses foreign origins and non-API paths before fetch', async () => {
  let calls = 0;
  const transport = createSameOriginWalletFetch(async () => { calls++; return response(null); });
  for (const url of [
    'https://example.org/api/wallets',
    'http://127.0.0.1.evil.test/api/wallets',
    'http://user@127.0.0.1/api/wallets',
    'http://127.0.0.1/api/wallets#fragment',
    'http://127.0.0.1/other',
  ]) {
    await assert.rejects(transport(url), { code: 'INVALID_URL' });
  }
  assert.equal(calls, 0);
});

test('transport discards caller authorization and cannot weaken credential or redirect policy', async () => {
  let seen: RequestInit | undefined;
  const transport = createSameOriginWalletFetch(async (_input, init) => {
    seen = init; return response(null);
  });
  await transport('http://127.0.0.1/api/config', {
    headers: { Authorization: 'Bearer secret', 'X-Token': 'secret' },
    credentials: 'include', redirect: 'follow', cache: 'default',
  });
  assert.equal(new Headers(seen?.headers).has('Authorization'), false);
  assert.equal(new Headers(seen?.headers).has('X-Token'), false);
  assert.equal(seen?.credentials, 'same-origin');
  assert.equal(seen?.redirect, 'error');
  assert.equal(seen?.cache, 'no-store');
});

test('read failures retain network errors and state-changing failures stay uncertain', async () => {
  const { client } = fixture(() => { throw new TypeError('Connection lost'); }, record.id);
  await assert.rejects(client.listWallets(), { code: 'NETWORK_ERROR' });
  await assert.rejects(client.startWallet(), { code: 'RESULT_UNCERTAIN' });
  await assert.rejects(client.stopWallet(), { code: 'RESULT_UNCERTAIN' });
});

test('unknown payment outcomes preserve the consumed review and payment lock', async () => {
  let payments = 0;
  let priorStatus: string | null = null;
  const open = () => fixture((path) => {
    if (path === '/api/wallets/wallet-1') return response(record);
    if (path.endsWith('/invoice/decode')) return response({
      paymentHash: HASH, amountSats: 10_000, description: 'Coffee',
      timestamp: NOW / 1000 - 60, expiry: 3600,
    });
    if (path.endsWith(`/payment?paymentHash=${HASH}`))
      return priorStatus ? response({ paymentHash: HASH, status: priorStatus }) :
        Response.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Payment not found' } }, { status: 404 });
    if (path.endsWith('/liquidity')) return response({ sendableSats: 100_000 });
    if (path.endsWith('/peers')) return response([{ pubkey: record.lfbw.primaryPubkey, connected: true }]);
    if (path.endsWith('/payment/estimate')) return response({ estimatedFeeSats: 7 });
    if (path.endsWith('/invoice/pay-safe')) { payments++; throw new TypeError('Connection lost'); }
    throw new Error(`Unexpected path ${path}`);
  }, record.id).client;
  const client = open();
  const other = open();
  const outstanding = await other.prepareSend({ request: INVOICE });
  const review = await client.prepareSend({ request: INVOICE });
  const result = await client.send(review);
  assert.equal(result.status, 'uncertain');
  await assert.rejects(client.send(review), { code: 'INVALID_REVIEW' });
  await assert.rejects(client.prepareSend({ request: INVOICE }), { code: 'ALREADY_SUBMITTED' });
  // A second open tab and a new session both consult the host after the
  // first caller lost its response.
  for (const status of ['PENDING', 'COMPLETED']) {
    priorStatus = status;
    await assert.rejects(other.send(outstanding), { code: 'ALREADY_SUBMITTED' });
    await assert.rejects(open().prepareSend({ request: INVOICE }), { code: 'ALREADY_SUBMITTED' });
  }
  priorStatus = 'FAILED';
  assert.equal((await open().prepareSend({ request: INVOICE })).amountSats, 10_000);
  assert.equal(payments, 1);
});

test('explicit completed debit semantics project recipient amount while retaining the total debit', async () => {
  const rows = [
    { paymentHash: HASH, direction: 'OUTGOING', status: 'COMPLETED', amountSats: 12002, feeSats: 2, amountSemantics: 'total-debit-including-fee' },
    { paymentHash: 'zero-fee', direction: 'OUTGOING', status: 'COMPLETED', amountSats: 1000, feeSats: 0, amountSemantics: 'total-debit-including-fee' },
    // A real 1000-sat send paid 1001 msat. Both debit and fee round up,
    // preserving the exact integer recipient despite balance remainders.
    { paymentHash: 'fractional-fee', direction: 'OUTGOING', status: 'COMPLETED', amountSats: 1002, feeSats: 2, route: { totalFeeMsat: 1001 }, amountSemantics: 'total-debit-including-fee' },
  ];
  const transport = createSameOriginWalletFetch(async () => response(rows));
  const packet = await transport('http://127.0.0.1/wallets/wallet-1/api/payments').then(result => result.json());
  assert.equal(packet.result[0].amountSats, 12000);
  assert.equal(packet.result[0].debitSats, 12002);
  assert.equal(packet.result[0].feeSats, 2);
  assert.equal(packet.result[1].amountSats, 1000);
  assert.equal(packet.result[2].amountSats, 1000);
  assert.equal(packet.result[2].debitSats, 1002);
  assert.equal(packet.result[2].feeSats, 2);
});

test('unmarked, incoming, pending, failed, unknown fee and pay-all amounts are never guessed', async () => {
  const base = { direction: 'OUTGOING', status: 'COMPLETED', amountSats: 1002, feeSats: 2, amountSemantics: 'total-debit-including-fee' };
  const rows = [
    { ...base, amountSemantics: undefined }, { ...base, direction: 'INCOMING' },
    { ...base, status: 'PENDING' }, { ...base, status: 'FAILED' },
    { ...base, feeSats: undefined }, { ...base, payAll: { deliveredMsat: '1000000' } },
  ];
  const transport = createSameOriginWalletFetch(async () => response(rows));
  const packet = await transport('http://127.0.0.1/wallets/wallet-1/api/payments').then(result => result.json());
  assert.deepEqual(packet.result, JSON.parse(JSON.stringify(rows)));
});

test('contradictory explicit debit and fee fields fail rather than inventing a recipient amount', async () => {
  const transport = createSameOriginWalletFetch(async () => response([
    { direction: 'OUTGOING', status: 'COMPLETED', amountSats: 1, feeSats: 2, amountSemantics: 'total-debit-including-fee' },
  ]));
  await assert.rejects(transport('http://127.0.0.1/wallets/wallet-1/api/payments'), { code: 'INVALID_RESPONSE' });
});

test('private notes use the local wallet and network, and reject old selections before and after a request', async () => {
  const note = { text: 'Local lunch' };
  const entries = [['activity:paid', note]];
  let finishRead: (reply: Response) => void = () => {};
  let delayRead = false;
  const { client, calls } = fixture((path, init) => {
    assert.equal(path, '/api/wallets/wallet-1/payment-notes/mainnet');
    assert.equal(new Headers(init.headers).get('x-chicory-notes'), '1');
    assert.equal(init.cache, 'no-store');
    if (delayRead) return new Promise(resolve => { finishRead = resolve; });
    if (init.method === 'PUT') assert.deepEqual(JSON.parse(String(init.body)), { key: 'activity:paid', note });
    if (init.method === 'POST') assert.deepEqual(JSON.parse(String(init.body)), { moves: [['raw', 'matched']] });
    return response(entries);
  }, record.id);
  const store = client.openPaymentNotes({ id: record.id, network: 'mainnet' });
  assert.equal((await store.read()).get('activity:paid')?.text, 'Local lunch');
  await store.save('activity:paid', note);
  await store.move(new Map([['raw', 'matched']]));
  delayRead = true;
  const staleRead = store.read();
  client.selectWallet('wallet-2');
  finishRead(response(entries));
  await assert.rejects(staleRead, { code: 'WALLET_CHANGED' });
  await assert.rejects(store.save('activity:paid', note), { code: 'WALLET_CHANGED' });
  assert.deepEqual(calls.map(call => call.init.method), ['GET', 'PUT', 'POST', 'GET']);
});

test('hosted restore status reaches the picker and the explicit start uses the owner route', async () => {
  const { client, calls } = fixture((path, init) => {
    if (path === '/api/wallets') return response([{ ...record, status: 'restored' }]);
    assert.equal(path, '/api/wallets/wallet-1/resume-restored');
    assert.equal(new Headers(init.headers).get('X-Chicory-Backup'), '1');
    return response({ ...record, status: 'running' });
  });
  const [restored] = await client.listWallets();
  assert.equal(restored.status, 'restored');
  client.selectWallet(restored.id);
  await client.resumeRestoredWallet();
  assert.equal(calls.length, 2);
});

test('network switching requests the source family through the guarded route and confirms the network', async () => {
  const settings = { network: 'regtest' as const, editServers: false, electrum: { host: 'lab.local', port: 60401, tls: false }, primaryUri: DEFAULT_PRIMARY_URI };
  let wrong = false;
  const { client } = fixture((path, init) => {
    assert.equal(path, '/api/wallets/wallet-1/network-wallet');
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('x-chicory-related-wallet'), '1');
    assert.deepEqual(JSON.parse(String(init.body)), settings);
    assert.ok(init.signal);
    return response({ record: { ...record, network: wrong ? 'mainnet' : 'regtest', id: 'target', electrum: settings.electrum } });
  }, record.id);
  assert.deepEqual(await client.networkWallet(record.id, settings), { id: 'target', electrum: settings.electrum, primaryUri: DEFAULT_PRIMARY_URI });
  assert.equal(client.connection.walletId, record.id);
  wrong = true;
  await assert.rejects(client.networkWallet(record.id, settings), { code: 'INVALID_RESPONSE' });
});

test('engine readiness identifies the unreachable Electrum endpoint while the supervisor retries', async () => {
  const { client } = fixture(() => response({ status: 'waiting-electrum', healthy: false, electrum: { host: 'lab.local', port: 60401 } }), record.id);
  await assert.rejects(client.readyForSnapshot(), { code: 'WAITING_ELECTRUM', message: /lab.local:60401/ });
});

test('creating a related wallet sends only the named source to the host and does not return a phrase', async () => {
  const seedFrom = { walletId: 'spending', network: 'regtest' as const };
  const { client, calls } = fixture((path, init) => {
    assert.equal(path, '/api/wallets');
    assert.equal(new Headers(init.headers).get('x-chicory-related-wallet'), '1');
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body.seedFrom, seedFrom);
    assert.equal(Object.hasOwn(body, 'mnemonic'), false);
    return response({ record });
  });
  const created = await client.createWallet({ name: 'Another network', network: 'mainnet', seedFrom });
  assert.equal(created.mnemonic, undefined);
  await assert.rejects(client.createWallet({ network: 'regtest', seedFrom }), { code: 'INVALID_PARAMS' });
  await assert.rejects(client.createWallet({ mnemonic: PHRASE, seedFrom }), { code: 'INVALID_PARAMS' });
  assert.equal(calls.length, 1);
});
