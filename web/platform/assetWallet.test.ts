import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { faceOf, problemText, rowShown, words } from './assetWallet.ts';
import type { ActName, AssetWalletState, Coins, Face, Seen, Sending } from './assetWallet.ts';
import { useAssetWallet, useAssetWalletRow } from './useAssetWallet.ts';

const PATH = '/api/asset-wallets';
const KEY = '02' + '11'.repeat(32);
const PRIMARY = KEY + '@192.0.2.1:9735';
const TO = 'bcrt1qsomewhere';
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const electrum = { host: '127.0.0.1', port: 50001, tls: false };
const node = { peer: KEY, connected: true, converts: true };
const offer = { assetId: 'a5'.repeat(32), shortId: 'a5a5a5\u{2026}a5a5a5', name: 'Regtest dollars', ticker: 'TUSD' };

const wallet = (over: Partial<AssetWalletState> = {}): AssetWalletState => ({
  id: 'w1', name: 'Asset wallet', network: 'regtest', electrum, primary: PRIMARY, phrasePending: false,
  running: true, ready: true, reason: null, module: { primary: node }, ...over,
});
const failing = (code: string, over: Partial<AssetWalletState> = {}) =>
  wallet({ ready: false, running: false, module: null, reason: { code, message: 'The server says ' + code, retrying: true }, ...over });
const coins = (over: Partial<Coins> = {}): Coins =>
  ({ confirmedSats: 150000, arrivingSats: 0, minSats: 100000, maxSats: 1025000, sending: null, ...over });
const sending = (status: Sending['status'], requestId = 'r1'): Sending =>
  ({ requestId, address: TO, amountSats: 149780, feeSats: 220, txid: 'ab'.repeat(32), status });
const seen = (one: AssetWalletState | null, over: Partial<Seen> = {}): Seen => ({
  network: 'regtest', online: true, overview: { networks: ['regtest'], making: [], wallets: one ? [one] : [] },
  coins: coins(), address: 'bcrt1qdeposit', offers: [offer], offersAt: 0, other: { name: 'Spending', electrum, primary: PRIMARY }, ...over,
});

/** The parts of the page that a face draws. */
function parts(face: Face) {
  if (face.kind !== 'wallet') return [face.kind];
  return [face.help, 'phrase ' + face.phrase, face.primary && 'primary', face.deposit && (face.deposit.address ? 'address' : 'no address'),
    face.sending && 'sending', face.removable && 'removable'].filter(Boolean);
}

test('every state of the server has one face', () => {
  const all = ['phrase again', 'primary', 'address', 'sending', 'removable'];
  const other = { name: 'Spending', electrum: { ...electrum, port: 50002 }, primary: null };
  for (const [state, status, expected, over] of [
    [wallet(), words.running, all],
    [wallet({ primary: null, module: { primary: null } }), words.running, ['phrase again', 'primary', 'sending', 'removable']],
    [wallet({ phrasePending: true }), words.running, ['phrase first', 'removable']],
    [failing('STARTING', { phrasePending: true }), words.reasons.STARTING, ['phrase first']],
    [failing('STARTING'), words.reasons.STARTING, ['phrase again']],
    [failing('STOPPED'), words.reasons.STOPPED, ['start', 'phrase again']],
    [failing('ELECTRUM_UNREACHABLE'), words.reasons.ELECTRUM_UNREACHABLE, ['phrase again']],
    [failing('ELECTRUM_UNREACHABLE'), words.reasons.ELECTRUM_UNREACHABLE, ['server', 'phrase again'], { other }],
    [failing('START_FAILED'), words.reasons.START_FAILED, ['phrase again']],
    [failing('MODULE_FAILED'), words.reasons.MODULE_FAILED, ['phrase again']],
    [failing('MODULE_FAILED', { running: true, module: { primary: node } }), words.reasons.MODULE_FAILED, ['phrase again']],
    [failing('UPDATE_NEEDED'), words.reasons.UPDATE_NEEDED, ['phrase again']],
    [failing('WRONG_NETWORK'), words.reasons.UPDATE_NEEDED, ['phrase again']],
    [failing('NOT_ANSWERING'), words.reasons.NOT_ANSWERING, ['phrase again']],
    [failing('CANNOT_START_HERE'), words.reasons.CANNOT_START_HERE, ['phrase again', 'removable']],
    [failing('CANNOT_START_HERE', { phrasePending: true }), words.reasons.CANNOT_START_HERE, ['phrase first', 'removable']],
    [failing('SOMETHING_NEW'), words.notRunning, ['phrase again']],
    [null, '', ['before']],
  ] as [AssetWalletState | null, string, string[], Partial<Seen>?][]) {
    const face = faceOf(seen(state, over));
    const label = state?.reason?.code ?? (state ? 'ready' : 'none');
    assert.deepEqual([face.status, parts(face)], [status, expected], label);
    assert.doesNotMatch(JSON.stringify(face), /The server says/, label);
  }
  assert.deepEqual(faceOf(seen(null, { overview: { networks: ['regtest'], making: ['regtest'], wallets: [] } })).kind, 'making');
  assert.deepEqual(faceOf(seen(null, { overview: null })), { kind: 'reading', status: words.reading });
  assert.deepEqual(faceOf(seen(null, { overview: null, online: false })), { kind: 'reading', status: words.away });
  assert.equal(faceOf(seen(wallet(), { online: false })).status, words.awayNow, 'what was read last stays, and is said to be that');
  assert.equal(faceOf(seen(wallet({ network: 'mainnet' }))).kind, 'before', 'a wallet of another network is not this one');
});

test('the row is there only where this network has such a wallet, or can', () => {
  const none = { networks: [], making: [], wallets: [] };
  assert.equal(rowShown({ ...none, networks: ['regtest'] }, 'regtest'), true);
  assert.equal(rowShown({ ...none, making: ['regtest'] }, 'regtest'), true);
  assert.equal(rowShown({ ...none, wallets: [failing('UPDATE_NEEDED')] }, 'regtest'), true, 'one that this app cannot run is not hidden');
  assert.equal(rowShown({ ...none, networks: ['regtest'], wallets: [wallet()] }, 'mainnet'), false);
  assert.equal(rowShown(none, 'regtest'), false);
});

test('the address needs written words, a primary, a wallet that runs and one that sees its coins', () => {
  for (const [state, over] of [
    [wallet({ phrasePending: true })], [wallet({ primary: null })], [failing('STARTING')], [wallet(), { coins: null }],
  ] as [AssetWalletState, Partial<Seen>?][]) {
    const face = faceOf(seen(state, over));
    assert.doesNotMatch(JSON.stringify(face), /bcrt1qdeposit/);
  }
  const { deposit } = faceOf(seen(wallet())) as Extract<Face, { kind: 'wallet' }>;
  assert.equal(deposit?.says, 'Send at least 100,000 sats to this address. More than 1,025,000 sats is of no use here.');
});

test('what has arrived, and what it is good for', () => {
  const deposit = (over: Partial<Coins> | null) => {
    const face = faceOf(seen(wallet(), { coins: over && coins(over) }));
    assert.ok(face.kind === 'wallet' && face.deposit);
    const { confirmed, arriving, note } = face.deposit;
    return [confirmed, arriving, note];
  };
  assert.deepEqual(deposit({ confirmedSats: 0 }), ['0 sats', null, null]);
  assert.deepEqual(deposit({ confirmedSats: 0, arrivingSats: 40000 }), ['0 sats', '40,000 sats', words.deposit.small]);
  assert.deepEqual(deposit({ confirmedSats: 60000, arrivingSats: 40000 }), ['60,000 sats', '40,000 sats', null]);
  assert.deepEqual(deposit({ confirmedSats: 99999 }), ['99,999 sats', null, words.deposit.small]);
  assert.deepEqual(deposit(null), [null, null, words.deposit.unknown]);
});

test('the primary is what the wallet says of it, and never what it is called', () => {
  const primary = (over: Partial<typeof node> | null, more: Partial<Seen> = {}) => {
    const face = faceOf(seen(wallet({ module: { primary: over && { ...node, ...over } } }), more));
    assert.ok(face.kind === 'wallet' && face.primary);
    return [face.primary.says, face.primary.offers];
  };
  assert.deepEqual(primary({}), [words.primary.converts, [offer]]);
  assert.deepEqual(primary({}, { offers: [] }), [words.primary.converts, []]);
  assert.deepEqual(primary({}, { offers: null }), [words.primary.converts, null]);
  assert.deepEqual(primary({ converts: false }), [words.primary.cannot, null], 'what a node offers that cannot switch is of no use');
  assert.deepEqual(primary({ connected: false }), [words.primary.away, null]);
  assert.deepEqual(primary({ connected: true, converts: null }), [words.primary.connected, null]);
});

test('a sending is shown as the server knows it, and the form only when another one can start', () => {
  const shown = (over: Partial<Coins>) => {
    const face = faceOf(seen(wallet(), { coins: coins(over) }));
    return face.kind === 'wallet' && face.sending && [face.sending.form, face.sending.says, face.sending.last?.status];
  };
  assert.equal(shown({ confirmedSats: 0 }), null, 'nothing to send');
  assert.equal(shown({ confirmedSats: 0, arrivingSats: 5000 }), null, 'nothing confirmed to send');
  assert.deepEqual(shown({}), [true, words.sending.how, undefined]);
  assert.deepEqual(shown({ sending: sending('review') }), [false, '149,780 sats arrive there. The fee is 220 sats.', 'review']);
  assert.deepEqual(shown({ confirmedSats: 0, sending: sending('waiting') }), [false, words.sending.waiting, 'waiting']);
  assert.deepEqual(shown({ confirmedSats: 70000, sending: sending('sent') }), [false, words.sending.sent, 'sent']);
  assert.deepEqual(shown({ confirmedSats: 0, sending: sending('confirmed') }), [false, words.sending.confirmed, 'confirmed']);
  assert.deepEqual(shown({ confirmedSats: 70000, sending: sending('confirmed') }), [true, words.sending.confirmed, 'confirmed']);
});

test('every refusal of the server has a sentence, and none of them is written for an engineer', () => {
  const codes: Record<ActName, string> = {
    make: 'ASSETS_UNAVAILABLE ORDINARY_WALLET_FIRST REGISTRY_UNREADABLE NO_ELECTRUM BAD_ELECTRUM ELECTRUM_UNREACHABLE ' +
      'ELECTRUM_WRONG_CHAIN NO_PORT DISK_UNSUPPORTED MAKING_BUSY MAKING_FAILED',
    saved: 'NOT_FOUND', start: 'NOT_FOUND', server: 'ELECTRUM_UNREACHABLE ELECTRUM_WRONG_CHAIN BAD_ELECTRUM NOT_FOUND',
    primary: 'BAD_PRIMARY IROH_UNSUPPORTED PORCH_UNSUPPORTED CHANNELS_UNKNOWN WALLET_HAS_CHANNELS NOT_FOUND',
    review: 'BAD_ADDRESS NO_COINS NO_FEE SEND_REFUSED ALREADY_SENDING CHANNELS_UNKNOWN WALLET_HAS_CHANNELS NOT_READY NOT_SYNCED',
    send: 'REVIEW_OLD REVIEW_GONE SEND_REFUSED NOT_READY NOT_SYNCED', cancel: 'REVIEW_GONE ALREADY_SENDING NOT_READY NOT_SYNCED',
    remove: 'NAME_MISMATCH CHANNELS_UNKNOWN WALLET_HAS_CHANNELS COINS_UNKNOWN WALLET_HAS_COINS STILL_SENDING NOT_FOUND',
  };
  const texts: string[] = [];
  for (const [name, list] of Object.entries(codes)) {
    for (const code of list.split(' ')) {
      const text = problemText(name as ActName, code, 'regtest');
      assert.notEqual(text, words.problems.OTHER, `${name}: ${code}`);
      texts.push(text);
    }
    texts.push(problemText(name as ActName, 'LOST', 'regtest'), words.unknown(name as ActName));
  }
  assert.equal(problemText('make', 'SOMETHING_NEW', 'regtest'), words.problems.OTHER);
  assert.notEqual(problemText('primary', 'WALLET_HAS_CHANNELS', 'regtest'), problemText('remove', 'WALLET_HAS_CHANNELS', 'regtest'));
  const collect = (value: unknown): string[] => typeof value === 'string' ? [value]
    : typeof value === 'object' && value ? Object.values(value).flatMap(collect) : [];
  texts.push(...collect(words));
  for (const text of texts)
    assert.doesNotMatch(text, /\u{2014}|\b(final|generation|extension|signer|RFQ|daemon|module|undefined|null|Electrum)\b/iu, text);
});

/** Chicory on an Umbrel, as far as this page asks it. It can lose a request or an answer. */
class Host {
  overview = { networks: ['regtest'], making: [] as string[], wallets: [] as AssetWalletState[] };
  coins: Coins | string = coins({ confirmedSats: 0 });
  /** What happens to the next request of this kind: `METHOD last/part/of/its/path`. */
  next = new Map<string, 'lost request' | 'lost answer' | 'page' | Promise<void> | { code: string }>();
  asked: string[] = [];
  bodies: unknown[] = [];
  addresses = 0;
  away = false;

  of(route: string) { return this.asked.filter(line => line === route); }

  fetch = async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const own = path.startsWith(PATH);
    const [, id, act = ''] = own ? /^\/([^/]+)(?:\/(.+))?$/.exec(path.slice(PATH.length)) ?? [] : [];
    const route = `${method} ${own ? act || (id ? 'state' : 'list') : path}`;
    this.asked.push(route);
    this.bodies.push({ route, body: init.body && JSON.parse(String(init.body)) });
    const headers = new Headers(init.headers);
    if (own) assert.equal(headers.get('x-chicory-asset-wallet'), '1', route);
    if (method === 'DELETE') assert.equal(headers.get('x-chicory-remove-wallet'), '1');
    assert.equal(init.redirect, 'error');
    const lose = this.next.get(route);
    if (lose !== undefined) this.next.delete(route);
    if (lose instanceof Promise) await lose;
    if (this.away || lose === 'lost request') throw new TypeError('Failed to fetch');
    if (lose === 'page') return new Response('<html>Bad gateway</html>', { status: 502 });
    if (lose instanceof Object && 'code' in lose)
      return Response.json({ ok: false, error: { code: lose.code, message: 'The server says no' } }, { status: 409 });
    const result = this.answer(route, id, init.body ? JSON.parse(String(init.body)) : {});
    if (lose === 'lost answer') throw new TypeError('Failed to fetch');
    return typeof result === 'string' ? Response.json({ ok: false, error: { code: result, message: 'x' } }, { status: 503 })
      : Response.json({ ok: true, result });
  };

  answer(route: string, id: string | undefined, body: Record<string, string>): unknown {
    const [one] = this.overview.wallets;
    const change = (over: Partial<AssetWalletState>) => {
      this.overview = { ...this.overview, wallets: [{ ...one, ...over }] };
      return this.overview.wallets[0];
    };
    if (route === 'GET list') return this.overview;
    if (route === 'POST list') {
      this.overview = { ...this.overview, wallets: [wallet({ phrasePending: true, primary: null, module: { primary: null } })] };
      return { wallet: this.overview.wallets[0], made: true };
    }
    if (route === 'GET /api/wallets/other') return { id: 'other', name: 'Spending', electrum, lfbw: { primaryUri: PRIMARY } };
    if (route.startsWith('DELETE ')) { this.overview = { ...this.overview, wallets: [] }; return null; }
    if (route.endsWith('/x/assets/assets')) return [offer];
    assert.equal(id, one?.id, route + ' for a wallet that is not there');
    if (route === 'POST recovery-phrase') return { mnemonic: PHRASE };
    if (route === 'POST phrase-saved') return change({ phrasePending: false });
    if (route === 'PATCH state') return change({ primary: body.primary, module: { primary: node } });
    if (route === 'POST deposit-address') return { address: 'bcrt1qdeposit' + this.addresses++ };
    if (typeof this.coins === 'string') return this.coins;
    if (route === 'POST sending') this.coins = { ...this.coins, sending: sending('review', 'r' + this.asked.length) };
    if (route === 'POST sending/confirm') {
      assert.equal(body.requestId, this.coins.sending?.requestId);
      this.coins = { ...this.coins, confirmedSats: 0, sending: { ...this.coins.sending!, status: 'sent' } };
    }
    if (route === 'POST sending/cancel') this.coins = { ...this.coins, sending: null };
    return this.coins;
  }
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const realFetch = globalThis.fetch;
let host = new Host();
const roots = new Set<ReactTestRenderer>();
beforeEach(() => {
  host = new Host();
  globalThis.fetch = host.fetch as typeof fetch;
});
afterEach(async () => {
  await act(async () => { for (const root of roots) root.unmount(); });
  roots.clear();
  globalThis.fetch = realFetch;
});

const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
async function until(done: () => unknown, what: string) {
  const end = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > end) assert.fail('Waited in vain for ' + what);
    await wait(2);
  }
}
/** The page over this host, reading every `every` ms. */
async function open(every = 5) {
  const page = {} as ReturnType<typeof useAssetWallet>;
  function Probe() {
    Object.assign(page, useAssetWallet({ id: 'other', network: 'regtest' }, every));
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(React.createElement(Probe)); });
  roots.add(root);
  return {
    page,
    status: () => page.face.status,
    parts: () => parts(page.face),
    last: () => page.face.kind === 'wallet' ? page.face.sending?.last?.status : undefined,
    address: () => page.face.kind === 'wallet' ? page.face.deposit?.address : undefined,
    press: async (name: ActName, value?: string) => { await act(async () => { void page.run(name, value); }); },
    settled: () => until(() => !page.pending, 'the page to settle'),
    close: async () => { await act(async () => root.unmount()); roots.delete(root); },
  };
}
const ready = () => { host.overview.wallets = [wallet()]; host.coins = coins(); };

test('making it: one request, and the server says what came of it', async () => {
  const one = await open();
  await until(() => one.page.face.kind === 'before', 'the first answer');
  await act(async () => { void one.page.run('make'); void one.page.run('make'); });
  await until(() => one.page.face.kind === 'wallet', 'the wallet');
  await one.settled();
  assert.deepEqual(one.parts(), ['phrase first', 'removable']);
  assert.equal(host.of('POST list').length, 1, 'two presses are one request');
  assert.deepEqual(host.bodies.find(({ route }: any) => route === 'POST list'), { route: 'POST list', body: { network: 'regtest', electrum } });
  assert.equal(host.of('POST deposit-address').length, 0);
});

test('making it, and the answer is lost: another window and a reload show the same wallet', async () => {
  let made!: () => void;
  host.next.set('POST list', new Promise<void>(resolve => { made = resolve; }));
  const one = await open();
  await until(() => one.page.face.kind === 'before', 'the first answer');
  await one.press('make');
  host.overview.making = ['regtest'];
  await until(() => one.page.face.kind === 'making', 'the server to say that it is being made');
  await one.close();
  const other = await open();
  await until(() => other.page.face.kind === 'making', 'the same in a new window');
  await act(async () => { host.overview.making = []; made(); });
  await until(() => other.page.face.kind === 'wallet', 'the wallet');
  assert.equal(host.of('POST list').length, 1);
});

for (const [lost, happened] of [['lost request', false], ['lost answer', true], ['page', false]] as const) {
  test(`a ${lost === 'page' ? 'page of the proxy in place of an answer' : lost} is not known, until the server says what became of it`, async () => {
    ready();
    const one = await open();
    await until(() => one.address(), 'the address');

    host.next.set('POST sending', lost);
    await one.press('review', TO);
    await one.settled();
    assert.equal(one.last(), happened ? 'review' : undefined);
    assert.equal(one.page.problem?.code, happened ? undefined : 'LOST');
    if (!happened) { await one.press('review', TO); await one.settled(); }
    assert.equal(one.page.problem, null);

    // Nobody can say yet: said so, and nothing can be pressed.
    host.coins = Object.assign(host.coins, {});
    const known = host.coins as Coins;
    const answers = host.answer.bind(host);
    host.answer = (route, ...rest) => {
      const result = answers(route, ...rest);
      return route === 'GET coins' ? 'NOT_SYNCED' : result;
    };
    host.next.set('POST sending/confirm', lost);
    await one.press('send', known.sending!.requestId);
    await until(() => one.page.pending?.lost, 'the page to say that it does not know');
    await wait(30);
    assert.deepEqual([one.page.pending?.name, one.page.pending?.lost], ['send', true]);
    await one.press('send', known.sending!.requestId);
    assert.equal(host.of('POST sending/confirm').length, 1, 'and it is not asked again while nobody knows');

    host.answer = answers;
    await one.settled();
    assert.equal(one.last(), happened ? 'sent' : 'review');
    assert.equal(one.page.problem?.code, happened ? undefined : 'LOST');
    assert.equal(host.of('POST sending/confirm').length, 1, 'the page never sends by itself');
    if (!happened) { await one.press('send', known.sending!.requestId); await until(() => one.last() === 'sent', 'the sending'); }
    await one.settled();
    assert.equal(one.page.problem, null);
  });
}

test('an answer that was asked for before the last act counts no more', async () => {
  ready();
  host.coins = coins({ sending: sending('review') });
  const one = await open();
  await until(() => one.last() === 'review', 'the review');
  let late!: () => void;
  const old = Response.json({ ok: true, result: host.coins });
  const through = host.fetch;
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    if (!path.endsWith('/coins') || late) return through(path, init);
    await new Promise<void>(resolve => { late = resolve; });
    return old;
  }) as typeof fetch;
  await until(() => late, 'a read that is slow');
  await one.press('send', 'r1');
  await until(() => host.of('POST sending/confirm').length === 1, 'the sending');
  await act(async () => late());
  await one.settled();
  assert.equal(one.last(), 'sent');
});

test('a refusal says why, and what is there stays there', async () => {
  ready();
  const one = await open();
  await until(() => one.address(), 'the address');
  host.next.set('POST sending', { code: 'BAD_ADDRESS' });
  await one.press('review', 'bc1qmainnet');
  await one.settled();
  assert.deepEqual([one.page.problem?.act, one.page.problem?.code], ['review', 'BAD_ADDRESS']);
  await wait(20);
  assert.equal(one.page.problem?.code, 'BAD_ADDRESS', 'it stays until something else is pressed');
  host.next.set('DELETE /api/wallets/w1', { code: 'WALLET_HAS_COINS' });
  await one.press('remove', 'Asset wallet');
  await one.settled();
  assert.deepEqual([one.page.problem?.act, one.page.problem?.code, one.page.face.kind], ['remove', 'WALLET_HAS_COINS', 'wallet']);
  await one.press('remove', 'Asset wallet');
  await until(() => one.page.face.kind === 'before', 'the removal');
  await one.settled();
  assert.equal(one.page.problem, null);
  assert.deepEqual(host.bodies.findLast(({ route }: any) => route.startsWith('DELETE')), { route: 'DELETE /api/wallets/w1', body: { name: 'Asset wallet' } });
});

test('the address is asked for once, again after coins came, and belongs to the wallet that is there', async () => {
  host.overview.wallets = [wallet({ phrasePending: true })];
  const one = await open();
  await until(() => one.page.face.kind === 'wallet', 'the wallet');
  await wait(20);
  assert.equal(host.of('POST deposit-address').length, 0, 'the words come first');
  await one.press('saved');
  await until(() => one.address() === 'bcrt1qdeposit0', 'the address');
  await wait(30);
  assert.equal(host.of('POST deposit-address').length, 1);
  host.coins = coins({ confirmedSats: 0, arrivingSats: 100000 });
  await until(() => one.address() === 'bcrt1qdeposit1', 'the next address');
  host.overview.wallets = [wallet({ id: 'w2', phrasePending: true })];
  await until(() => one.parts()[0] === 'phrase first', 'the other wallet');
  assert.equal(one.address(), undefined);
  host.overview.wallets = [wallet({ id: 'w2' })];
  await until(() => one.address(), 'the address of the other wallet');
  assert.equal(one.address(), 'bcrt1qdeposit2');
});

test('while Chicory is away the last state stays, is said to be old, and settles nothing', async () => {
  ready();
  const one = await open();
  await until(() => one.address(), 'the address');
  host.away = true;
  await until(() => one.status() === words.awayNow, 'the page to say so');
  assert.equal(one.page.face.kind, 'wallet');
  await one.press('review', TO);
  await wait(20);
  assert.equal(one.page.pending?.lost, true);
  assert.equal(one.page.problem, null, 'it does not know that it did not arrive');
  host.away = false;
  await one.settled();
  assert.equal(one.page.problem?.code, 'LOST');
});

test('the words come for one request of their owner, and stay nowhere on the way', async () => {
  host.overview.wallets = [wallet({ phrasePending: true })];
  const one = await open();
  await until(() => one.page.face.kind === 'wallet', 'the wallet');
  assert.equal(await one.page.phrase(), PHRASE);
  await wait(20);
  assert.equal(host.of('POST recovery-phrase').length, 1);
  assert.doesNotMatch(JSON.stringify(one.page), /sausage/);
  host.next.set('POST recovery-phrase', { code: 'NO_SEED' });
  await assert.rejects(one.page.phrase(), { message: words.problems.NO_SEED });
  host.next.set('POST recovery-phrase', 'lost answer');
  await assert.rejects(one.page.phrase(), { message: words.problems.PHRASE });
});

test('the row asks once, tries again when nobody answers, and does not ask where it cannot be', async () => {
  let shown = false;
  function Row({ network }: { network: string | null }) {
    shown = useAssetWalletRow(network, 5);
    return null;
  }
  const show = async (network: string | null) => {
    let root!: ReactTestRenderer;
    await act(async () => { root = create(React.createElement(Row, { network })); });
    roots.add(root);
    return root;
  };
  await show(null);
  await wait(20);
  assert.deepEqual([shown, host.asked], [false, []]);
  host.next.set('GET list', 'lost request');
  const row = await show('regtest');
  assert.equal(shown, false);
  await until(() => shown, 'the row');
  await wait(20);
  assert.equal(host.of('GET list').length, 2);
  await act(async () => row.update(React.createElement(Row, { network: 'mainnet' })));
  await wait(20);
  assert.equal(shown, false);
  host.next.set('GET list', { code: 'NOT_FOUND' });
  await act(async () => row.update(React.createElement(Row, { network: 'regtest' })));
  await wait(20);
  assert.deepEqual([shown, host.of('GET list').length], [false, 4], 'an app that has no such wallets is asked once');
});
