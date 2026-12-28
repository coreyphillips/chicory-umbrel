import assert from 'node:assert/strict';
import { expect, type Browser, type Page, type Route } from '@playwright/test';

/*
 * A deposit is in the channel before it confirms. If its coins are spent
 * elsewhere, the engine holds the whole channel. The demo has no such wallet, so
 * here the page is answered as a wallet's host would: 150,000 sats in one
 * channel, 60,000 of them from the deposit that was then cancelled.
 */
const WALLET = 'held-channel';
const PRIMARY = '02' + '11'.repeat(32);
const CHANNEL = '33'.repeat(32);
const SECOND = '44'.repeat(32);
const DEPOSIT = 'd1'.repeat(32);
const RIVAL = 'e2'.repeat(32);
const CLOSING = 'c3'.repeat(32);
// The public coffee example of BOLT 11, for 250,000 sats, and the payment hash it encodes.
const INVOICE = 'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';
const HASH = '0001020304050607080900010203040506070809000102030405060708090102';

/** `both` is two channels on hold with half of the money in each, and `stuck` one with no way out. */
type State = 'open' | 'checking' | 'held' | 'both' | 'stuck';
type Host = {
  state: State;
  /** `lost` is a close whose answer never arrives, and after `gone` the whole host is away. */
  close: 'works' | 'refused' | 'lost' | 'gone';
  /** Confirmed coins of the wallet's beside the channel. */
  onChain: number;
  closed: string[];
  away: boolean;
  /** All that was asked of the engine but reads. */
  calls: { path: string; body: unknown }[];
};

/** The engine of a bitcoin wallet, as far as Overview and Settings ask it. */
export function answers({ state, onChain, closed }: Pick<Host, 'state' | 'onChain' | 'closed'>): Record<string, unknown> {
  const held = state === 'held' || state === 'both' || state === 'stuck';
  const ids = state === 'both' ? [CHANNEL, SECOND] : [CHANNEL];
  const share = (sats: number) => sats / ids.length;
  const channels = ids.map(channelId => ({
    channelId, peerPubkey: PRIMARY, state: closed.includes(channelId) ? 'FORCE_CLOSED' : 'NORMAL',
    htlcUsable: state === 'open', isOpener: false, isAnchor: true, feeratePerKw: 253,
    localBalanceSats: share(150_000), remoteBalanceSats: 20_000, capacitySats: share(150_000) + 20_000,
    fundingTxid: DEPOSIT, previousFundingTxids: ['a0'.repeat(32)],
    ...(state === 'checking' ? { fundingCheck: { spliceTxid: DEPOSIT, conflictTxid: RIVAL, depth: 2 } } : {}),
    ...(held ? {
      maxSendableSats: 0,
      fundingConflict: {
        spliceTxid: DEPOSIT, conflictTxid: RIVAL, inputIndex: 0, height: 700,
        ...(state === 'stuck' ? { exit: 'none', exitBlockedBy: 'a later commitment was signed after the adoption' }
          : { exit: 'earlier-funding-close' }),
      },
    } : {}),
  }));
  const conflictedSats = held ? share(90_000) * (ids.length - closed.length) : 0;
  return {
    '/info': { blockHeight: 706, ...(closed.length ? { pendingCloseBalanceSats: share(90_000) * closed.length } : {}) },
    '/balance': { onchain: onChain, lightning: held ? 0 : 150_000, ...(conflictedSats ? { conflictedSats } : {}) },
    '/utxos': onChain ? [{ txid: 'b0'.repeat(32), vout: 0, height: 700, valueSats: onChain }] : [],
    '/liquidity': { maxSendableSats: state === 'open' ? 148_000 : 0, maxReceivableSats: 0 },
    '/channels': channels,
    '/peers': [{ pubkey: PRIMARY, state: 'ready' }],
    '/fees/estimates': { fast: 4, normal: 3, slow: 2 },
    // The primary would open another channel for a payment, but the engine takes
    // the one on hold for one that receives, and its invoice names no way in.
    '/jit/quote': { accepted: true, withinCeilings: true, feeSats: 0, flatFeeSat: 0, feePpm: 0, lspPubkey: PRIMARY },
    '/address/new': { address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' },
    '/jit/invoice': { bolt11: INVOICE, paymentHash: HASH, flatFeeSat: 0, feePpm: 0, feeMode: 'skim' },
    '/invoice/decode': { paymentHash: HASH, amountSats: 250_000, timestamp: Math.floor(Date.now() / 1000), expiry: 600 },
    '/payments': [], '/invoices': [], '/transactions': [], '/receive/requests': [],
    '/recovery/status': {
      mode: 'off', state: 'disabled', autoApply: { enabled: false, phase: 'idle' }, capsules: { candidates: 0 },
      node: { channels: [] },
    },
  };
}

export const wallet = {
  id: WALLET, name: 'Held channel', network: 'mainnet', status: 'running', healthy: true, firstOpenBackupPending: false,
  lfbw: {
    enabled: true, mode: 'external', setup: 'ready', trusted: true,
    primaryPubkey: PRIMARY, primaryUri: PRIMARY + '@127.0.0.1:9735',
  },
};
export const config = {
  defaultNetwork: 'mainnet', defaultElectrum: { host: '127.0.0.1', port: 50001, tls: false }, hasDefaultElectrum: true,
  supportedNetworks: ['mainnet'], electrumPresets: [], torAvailable: false, lfbwAvailable: true,
};

/** Answers for one wallet and its engine. Whatever is not here does not exist, and nothing leaves the page. */
export async function heldWallet(page: Page, origin: string): Promise<Host> {
  const host: Host = { state: 'open', close: 'works', onChain: 0, closed: [], away: false, calls: [] };
  const answer = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!/^\/(?:api|wallets)\//.test(url.pathname)) return route.continue();
    const reply = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    const refuse = (status: number, code: string, message: string) =>
      route.fulfill({ status, json: { ok: false, error: { code, message } } });
    const engine = url.pathname.startsWith(`/wallets/${WALLET}/api`)
      ? url.pathname.slice(`/wallets/${WALLET}/api`.length) : null;
    if (host.away) return route.abort();
    if (engine !== null && request.method() !== 'GET') host.calls.push({ path: engine, body: request.postDataJSON() });
    if (engine === '/channel/forceclose') {
      if (host.close === 'refused')
        return refuse(400, 'FORCE_CLOSE_FAILED', 'Refusing to force close: the earlier funding is spent.');
      // Long enough to see that it is on its way.
      if (host.close === 'works') await new Promise(resolve => setTimeout(resolve, 500));
      host.closed.push(request.postDataJSON().channelId);
      host.away = host.close === 'gone';
      return host.close === 'works' ? reply({ forceClosed: true, commitmentTxid: CLOSING }) : route.abort();
    }
    const known: Record<string, unknown> = engine === null ? {
      '/api/config': config, '/api/wallets': [wallet], [`/api/wallets/${WALLET}`]: wallet,
      [`/api/wallets/${WALLET}/activity`]: [], [`/api/wallets/${WALLET}/start`]: wallet,
      '/api/wallets/first-open': wallet, '/api/peers': [],
    } : answers(host);
    const path = engine ?? url.pathname;
    if (path in known) return reply(known[path]);
    return refuse(404, 'NOT_FOUND', 'Not found');
  };
  await page.route('**/*', answer);
  return host;
}

const WINDOWS = [
  { width: 1360, height: 900 },
  { width: 390, height: 844 },
  { width: 667, height: 375 },
  { width: 320, height: 430 },
  { width: 568, height: 320 },
];

export async function checkHeldChannel(browser: Browser, origin: string) {
  const context = await browser.newContext({ viewport: WINDOWS[0], reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const host = await heldWallet(page, origin);
    const home = page.locator('[data-pane="home"]');
    const tile = page.locator('[data-hold-tile]');
    const button = page.getByRole('button', { name: /^90,000 sats\. A deposit was cancelled\./ });
    const panel = page.getByTestId('scene-settings');
    const vessel = (words: string) => home.getByLabel(words, { exact: true });
    const show = async (state: State, over: Partial<Host> = {}) => {
      Object.assign(host, { state, close: 'works', onChain: 0, closed: [], away: false, calls: [], ...over });
      await page.goto(origin + '/');
      await expect(home.getByRole('button', { name: /^Total balance / })).toBeVisible();
    };

    // A wallet with no such channel has no tile, and nothing on hold to say.
    await show('open');
    await expect(home.getByRole('button', { name: 'Total balance 150,000 sats' })).toBeVisible();
    await expect(vessel('148,000 sats ready to send')).toHaveCount(1);
    await expect(tile).toHaveCount(0);

    // Held: the total falls by the deposit alone, and the rest is named, never as money to spend.
    await show('held');
    await expect(home.getByRole('button', { name: 'Total balance 90,000 sats' })).toBeVisible();
    await expect(vessel('0 sats ready to send, 90,000 sats on hold')).toHaveCount(1);
    for (const size of WINDOWS) {
      await page.setViewportSize(size);
      const label = `${size.width}x${size.height}`;
      const controls = ['Send', 'Scan a payment request', 'Receive'].map(name =>
        home.getByRole('button', { name, exact: true }));
      for (const control of [home.getByRole('button', { name: /^Total balance / }), ...controls, tile])
        await expect(control, label).toBeInViewport({ ratio: 0.99 });
      const pill = await tile.boundingBox();
      const target = await button.boundingBox();
      const scan = await controls[1].boundingBox();
      const figures = await home.getByTestId('home-total').boundingBox();
      assert.ok(pill && target && scan && figures, label);
      assert.ok(target.height >= 44 && target.width >= 44, label + ' tile is too small a target');
      assert.ok(figures.y + figures.height <= pill.y && pill.y + pill.height <= scan.y, label + ' tile covers something');
      // A figure and a picture: why it is held is whispered and read out, not written there.
      await expect(tile).toHaveText('₿90,000');
      await expect(home).not.toContainText(/hold|cancel/i);
    }

    // Asking what it means says so and goes nowhere; a tap opens the way out.
    await page.setViewportSize({ width: 390, height: 844 });
    await tile.click({ delay: 600 });
    await expect(page.getByText('A deposit was cancelled. Close the channel to get this back.', { exact: true })).toBeVisible();
    await expect(panel).toHaveCount(0);
    await button.press('Enter');
    const row = panel.getByRole('button', { name: 'Channel recovery', exact: true });
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(row).toContainText('Action needed');
    await expect(panel.getByRole('heading', { name: 'Channel on hold' })).toBeInViewport();
    await expect(panel.getByText(/^Force close this channel to get the money in it back, less the network fees\./)).toBeVisible();
    // 121 vB at the going rate; the primary opened this channel, so its commitment costs the wallet nothing.
    await expect(panel.getByText('About ₿363', { exact: true })).toBeVisible();
    await expect(panel.getByText(/With ₿25,000 or more, Chicory moves it into a channel again\.$/)).toBeVisible();
    const hold = panel.getByRole('button', { name: 'Hold to force close the channel' });
    await hold.click();
    assert.deepEqual(host.calls, [], 'A tap must not close the channel.');
    await hold.click({ delay: 1300 });
    await expect(panel.getByText(/^Force close started\. The money returns to this wallet/)).toBeVisible();
    assert.deepEqual(host.calls, [{ path: '/channel/forceclose', body: { channelId: CHANNEL } }]);
    await expect(panel.getByRole('heading', { name: 'Channel on hold' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(tile).toHaveCount(0);
    await expect(home.getByRole('button', { name: 'Total balance 90,000 sats' })).toBeVisible();

    // The engine would not close it after all: said so, and asked once.
    const press = async (within = panel) =>
      within.getByRole('button', { name: 'Hold to force close the channel' }).click({ delay: 1300 });
    await show('held', { close: 'refused' });
    await tile.click();
    await press();
    await expect(panel.getByText(/^The wallet did not close this channel\. Nothing has changed\./)).toBeVisible();
    assert.equal(host.calls.length, 1);

    // Its answer was lost. The channel itself says that the close started.
    await show('held', { close: 'lost' });
    await tile.click();
    await press();
    await expect(panel.getByText(/^Force close started\. The money returns to this wallet/)).toBeVisible();
    // While nobody can say, neither does the page, and once somebody can, that is over.
    await show('held', { close: 'gone' });
    await tile.click();
    await press();
    await expect(panel.getByText(/^It is not known yet whether the force close started\./)).toBeVisible();
    host.away = false;
    await expect(panel.getByText('This channel is not on hold any more.', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText(/^It is not known yet/)).toHaveCount(0);
    assert.equal(host.calls.length, 1);

    // Two channels that can both be closed: the one that was held is, and says so alone.
    await show('both');
    await tile.click();
    await expect(panel.getByRole('heading', { name: 'Channels on hold' })).toBeInViewport();
    const [first, second] = [CHANNEL, SECOND].map(id => panel.getByTestId(`held-${id}`));
    await expect(first.getByText(/It stays on chain while another channel is on hold\.$/)).toBeVisible();
    await press(second);
    await expect(second.getByText('Starting the force close…')).toBeVisible();
    await expect(first.getByText('Starting the force close…')).toHaveCount(0);
    await expect(panel.getByText(/^Force close started\./)).toBeVisible();
    assert.deepEqual(host.calls, [{ path: '/channel/forceclose', body: { channelId: SECOND } }]);
    await expect(second).toHaveCount(0);
    await expect(first.getByRole('button', { name: 'Hold to force close the channel' })).toBeVisible();

    // Money on chain does not move into a channel on hold, so nothing says that it arrives.
    await show('held', { onChain: 20_000 });
    await expect(home.getByRole('button', { name: 'Total balance 110,000 sats' })).toBeVisible();
    await expect(vessel('0 sats ready to send, 20,000 sats on chain, 90,000 sats on hold')).toHaveCount(1);

    // No way out: why, no promise, and no control that would fail.
    await show('stuck');
    await page.getByRole('button', { name: /^90,000 sats\. A deposit was cancelled\. This has to wait for now\./ }).click();
    await expect(panel.getByText(/^The wallet cannot close this channel safely: payments went through it after the deposit/)).toBeVisible();
    await expect(panel.getByRole('button', { name: /force close/i })).toHaveCount(0);
    await expect(panel).not.toContainText('get the money in it back');

    // A request that nobody could pay is not given out, and says why: the hold, and nothing asked wrongly.
    await show('held');
    await home.getByRole('button', { name: 'Receive', exact: true }).click();
    // A click like a person's: until there is one, a new scene still moves the focus to its own place.
    const amount = page.getByLabel('Amount in sats');
    await amount.click();
    await expect(amount).toBeFocused();
    await page.keyboard.type('250000');
    await expect(amount).toHaveText(/250,000/);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByLabel('Your channel is on hold, so this payment needs a new one.')).toBeVisible();
    await page.getByRole('button', { name: 'Create request', exact: true }).click();
    await expect(page.getByRole('alert', { name: 'Your channel is on hold, so this wallet cannot be paid over Lightning right now.' })).toBeVisible();
    await expect(page.getByLabel('Payment request QR code')).toHaveCount(0);
    assert.deepEqual(host.calls.map(call => call.path), ['/address/new', '/jit/invoice', '/invoice/decode'], 'nothing is kept');

    // Only being checked: still in the balance, not spendable, and nothing to do.
    await show('checking');
    await expect(home.getByRole('button', { name: 'Total balance 150,000 sats' })).toBeVisible();
    await expect(vessel('0 sats ready to send, 150,000 sats being checked')).toHaveCount(1);
    await expect(tile).toHaveAttribute('data-hold-tile', 'checking');
    await tile.click();
    await expect(panel.getByRole('heading', { name: 'Channel being checked' })).toBeInViewport();
    await expect(panel.getByText(/It will probably not confirm, .* The other transaction has 2 of 6 confirmations\./)).toBeVisible();
    await expect(panel.getByRole('button', { name: /force close/i })).toHaveCount(0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
