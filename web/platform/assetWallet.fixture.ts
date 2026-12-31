import assert from 'node:assert/strict';
import type { Channel, Leaving, Opening } from './assetChannel.ts';
import type { Switching } from './assetSwitch.ts';
import type { AssetWalletState, Coins, Sending } from './assetWallet.ts';

/* What the tests put in place of Chicory's server, for the asset wallet's page and for nothing else. */
const PATH = '/api/asset-wallets';
const KEY = '02' + '11'.repeat(32);
export const PRIMARY = KEY + '@192.0.2.1:9735';
// The program of BIP 173's example, on regtest.
export const TO = 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';
/** The address that the wallet gives after `n` others, as long as a real one. */
export const depositAddress = (n: number) => ('bcrt1qdeposit' + n).padEnd(44, 'q');
export const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
export const electrum = { host: '127.0.0.1', port: 50001, tls: false };
export const node = { peer: KEY, connected: true, converts: true };
export const offer = { assetId: 'a5'.repeat(32), shortId: 'a5a5a5\u{2026}a5a5a5', name: 'Regtest dollars', ticker: 'TUSD', decimals: 2 };
/** The wallet's own. */
export const OWN_ID = '02' + 'ab'.repeat(32);

/** What a switch of 264,053 sats brings into the channel. */
export const dollars = { ...offer, units: '25695', receivableUnits: '12847' };
export const noDollars = { ...dollars, units: '0' };

export const wallet = (over: Partial<AssetWalletState> = {}): AssetWalletState => ({
  id: 'w1', name: 'Asset wallet', network: 'regtest', electrum, primary: PRIMARY, phrasePending: false,
  running: true, ready: true, reason: null, module: { primary: node }, ...over,
});
/** What mainnet's rules allow of one switch into an asset, and the deposits that fit. */
export const limits = { leastSats: 100000, mostSats: 1000000 };
export const fits = { minSats: 153000, maxSats: 1025000 };
export const failing = (code: string, over: Partial<AssetWalletState> = {}): AssetWalletState =>
  wallet({ ready: false, running: false, module: null, reason: { code, message: 'The server says ' + code, retrying: true }, ...over });
export const coins = (over: Partial<Coins> = {}): Coins =>
  ({ confirmedSats: 150000, arrivingSats: 0, freeSats: over.confirmedSats ?? 150000, minSats: 100000, maxSats: 1025000, keptSats: 25000,
    sending: null, channel: null, opening: null, leaving: null, switching: null, offers: [], onChain: [], ...over });
export const sending = (status: Sending['status'], requestId = 'r1'): Sending =>
  ({ requestId, address: TO, amountSats: 149780, feeSats: 220, txid: 'ab'.repeat(32), status });

/** What a deposit of 300,000 sats becomes. */
export const plan = { amountSats: 274650, feeSats: 350, keptSats: 25000, reserveSats: 2797, laterSats: 0 };
export const opening = (waits: Opening['waits'], over: Partial<Opening> = {}): Opening => ({ waits, tries: 0, ...over });
/** Of one in trouble the engine lists nothing on either side. */
export const channel = (step: Channel['step'], over: Partial<Channel> = {}): Channel =>
  ({ step, sizeSats: 274650, oursSats: step === 'trouble' ? 0 : 271853, theirsSats: step === 'trouble' ? 0 : 2797, payments: 0, blocks: null, needed: 3, reserve: null, asset: null,
    ...((step === 'closed' || step === 'forced') && { units: false }), ...over });
/** Of a wallet with that channel. */
export const beside = (over: Partial<Coins> = {}): Coins => coins({ confirmedSats: 25000, freeSats: 0, channel: channel('open'), ...over });
export const leaving = { requestId: 'l1', address: TO, leastSats: 295373 };
/** What the primary node offers for that channel. */
export const offered = (over = {}): Switching =>
  ({ status: 'offer', id: 'q1', to: offer.assetId, unit: offer, gives: { sats: 264053 }, gets: { assetId: offer.assetId, units: '25695' },
    feeSats: 4500, ownFeeSats: 0, keepsSats: 7800, receiveUnits: '12847', unpaid: 0, leftMs: 115000, ...over } as Switching);
export const turning = (over = {}): Switching =>
  ({ status: 'agreed', phase: 'confirming', confirmations: 1, needed: 3, to: offer.assetId, unit: offer, feeSats: 4500, ownFeeSats: 0,
    gives: { sats: 264053 }, gets: { assetId: offer.assetId, units: '25695' }, ...over });
export const review = (over = {}): Leaving =>
  ({ ...leaving, status: 'review', heldSats: 296853, openSats: 0, closeSats: 360, sendSats: 380, aboutSats: 296113, ...over });
export const agreed = (waits: Extract<Leaving, { status: 'agreed' }>['waits'], over = {}): Leaving => ({ ...leaving, status: 'agreed', waits, ...over });

/** Chicory on an Umbrel, as far as the asset wallet's page asks it. It can lose a request or an answer. */
export class Host {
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

  answer(route: string, id: string | undefined, body: Record<string, any>): unknown {
    const [one] = this.overview.wallets;
    const change = (over: Partial<AssetWalletState>) => {
      this.overview = { ...this.overview, wallets: [{ ...one, ...over }] };
      return this.overview.wallets[0];
    };
    if (route === 'GET list') return this.overview;
    if (route === 'POST list') {
      this.overview = { ...this.overview, wallets: [wallet({ network: body.network, phrasePending: true, primary: null, module: { primary: null } })] };
      return { wallet: this.overview.wallets[0], made: true };
    }
    if (route === 'GET /api/wallets/other') return { id: 'other', name: 'Spending', electrum, lfbw: { primaryUri: PRIMARY } };
    if (route.startsWith('DELETE ')) { this.overview = { ...this.overview, wallets: [] }; return null; }
    if (route.endsWith('/x/assets/assets')) return [offer];
    if (route.endsWith('/api/info')) return { nodeId: OWN_ID, network: one?.network };
    assert.equal(id, one?.id, route + ' for a wallet that is not there');
    if (route === 'POST recovery-phrase') return { mnemonic: PHRASE };
    if (route === 'POST phrase-saved') return change({ phrasePending: false });
    if (route === 'PATCH state') return change({ primary: body.primary, module: { primary: node } });
    if (route === 'POST deposit-address') return { address: depositAddress(this.addresses++) };
    if (typeof this.coins === 'string') return this.coins;
    if (route === 'POST sending') this.coins = { ...this.coins, sending: sending('review', 'r' + this.asked.length) };
    if (route === 'POST sending/confirm') {
      assert.equal(body.requestId, this.coins.sending?.requestId);
      this.coins = { ...this.coins, confirmedSats: 0, sending: { ...this.coins.sending!, status: 'sent' } };
    }
    if (route === 'POST sending/cancel') this.coins = { ...this.coins, sending: null };
    if (route === 'POST channel') this.coins = { ...this.coins, opening: opening('NOW', plan) };
    if (route === 'POST switch') this.coins = { ...this.coins, switching: offered({ to: body.to }) };
    if (route === 'POST switch/confirm') this.coins = { ...this.coins, channel: channel('switching'), switching: turning() };
    if (route === 'POST switch/cancel') this.coins = { ...this.coins, switching: null };
    if (route === 'POST leaving') this.coins = { ...this.coins, leaving: review() };
    if (route.startsWith('POST leaving/')) assert.equal(body.requestId, this.coins.leaving?.requestId);
    if (route === 'POST leaving/confirm') this.coins = { ...this.coins, leaving: agreed('CLOSING', { leastSats: body.leastSats }) };
    if (route === 'POST leaving/cancel') this.coins = { ...this.coins, leaving: null };
    if (route === 'POST leaving/force')
      this.coins = { ...this.coins, channel: channel('forced', { owedSats: 270709 }), leaving: agreed('FORCED', { leastSats: body.leastSats }) };
    return this.coins;
  }
}
