import assert from 'node:assert/strict';
import type { AssetWalletState, Coins, Offer, Sending } from './assetWallet.ts';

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
export const offer = { assetId: 'a5'.repeat(32), shortId: 'a5a5a5\u{2026}a5a5a5', name: 'Regtest dollars', ticker: 'TUSD' };

export const wallet = (over: Partial<AssetWalletState> = {}): AssetWalletState => ({
  id: 'w1', name: 'Asset wallet', network: 'regtest', electrum, primary: PRIMARY, phrasePending: false,
  running: true, ready: true, reason: null, module: { primary: node }, ...over,
});
export const failing = (code: string, over: Partial<AssetWalletState> = {}): AssetWalletState =>
  wallet({ ready: false, running: false, module: null, reason: { code, message: 'The server says ' + code, retrying: true }, ...over });
export const coins = (over: Partial<Coins> = {}): Coins =>
  ({ confirmedSats: 150000, arrivingSats: 0, minSats: 100000, maxSats: 1025000, sending: null, ...over });
export const sending = (status: Sending['status'], requestId = 'r1'): Sending =>
  ({ requestId, address: TO, amountSats: 149780, feeSats: 220, txid: 'ab'.repeat(32), status });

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
    if (route === 'POST deposit-address') return { address: depositAddress(this.addresses++) };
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
