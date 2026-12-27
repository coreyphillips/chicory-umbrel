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
const DEPOSIT = 'd1'.repeat(32);
const RIVAL = 'e2'.repeat(32);
const CLOSING = 'c3'.repeat(32);

/** `stuck` is held with no way out. */
type State = 'open' | 'checking' | 'held' | 'stuck' | 'closed';
/** `calls` is all that was asked of the engine but reads. `lost` is a close whose answer never arrives. */
type Host = { state: State; close: 'works' | 'refused' | 'lost'; calls: { path: string; body: unknown }[] };

function answers(state: State): Record<string, unknown> {
  const held = state === 'held' || state === 'stuck';
  const channel = {
    channelId: CHANNEL, peerPubkey: PRIMARY, state: state === 'closed' ? 'FORCE_CLOSED' : 'NORMAL',
    htlcUsable: state === 'open', isOpener: false,
    isAnchor: true, feeratePerKw: 253, localBalanceSats: 150_000, remoteBalanceSats: 20_000, capacitySats: 170_000,
    fundingTxid: DEPOSIT, previousFundingTxids: ['a0'.repeat(32)],
    ...(state === 'checking' ? { fundingCheck: { spliceTxid: DEPOSIT, conflictTxid: RIVAL, depth: 2 } } : {}),
    ...(held || state === 'closed' ? {
      maxSendableSats: 0,
      fundingConflict: {
        spliceTxid: DEPOSIT, conflictTxid: RIVAL, inputIndex: 0, height: 700,
        ...(state === 'stuck' ? { exit: 'none', exitBlockedBy: 'a later commitment was signed after the adoption' }
          : { exit: 'earlier-funding-close' }),
      },
    } : {}),
  };
  const lightning = state === 'open' || state === 'checking' ? 150_000 : 0;
  return {
    '/info': { blockHeight: 706, ...(state === 'closed' ? { pendingCloseBalanceSats: 90_000 } : {}) },
    '/balance': { onchain: 0, lightning, ...(held ? { conflictedSats: 90_000 } : {}) },
    '/liquidity': { maxSendableSats: state === 'open' ? 148_000 : 0, maxReceivableSats: 0 },
    '/channels': [channel],
    '/peers': [{ pubkey: PRIMARY, state: 'ready' }],
    '/fees/estimates': { fast: 4, normal: 3, slow: 2 },
    '/utxos': [], '/payments': [], '/invoices': [], '/transactions': [], '/receive/requests': [],
    '/recovery/status': {
      mode: 'off', state: 'disabled', autoApply: { enabled: false, phase: 'idle' }, capsules: { candidates: 0 },
      node: { channels: [] },
    },
  };
}

const wallet = {
  id: WALLET, name: 'Held channel', network: 'mainnet', status: 'running', healthy: true, firstOpenBackupPending: false,
  lfbw: {
    enabled: true, mode: 'external', setup: 'ready', trusted: true,
    primaryPubkey: PRIMARY, primaryUri: PRIMARY + '@127.0.0.1:9735',
  },
};
const config = {
  defaultNetwork: 'mainnet', defaultElectrum: { host: '127.0.0.1', port: 50001, tls: false }, hasDefaultElectrum: true,
  supportedNetworks: ['mainnet'], electrumPresets: [], torAvailable: false, lfbwAvailable: true,
};

/** Answers for one wallet and its engine. Whatever is not here does not exist, and nothing leaves the page. */
export async function heldWallet(page: Page, origin: string): Promise<Host> {
  const host: Host = { state: 'open', close: 'works', calls: [] };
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
    if (engine !== null && request.method() !== 'GET') host.calls.push({ path: engine, body: request.postDataJSON() });
    if (engine === '/channel/forceclose') {
      if (host.close === 'lost') { host.state = 'closed'; return route.abort(); }
      if (host.close === 'refused')
        return refuse(400, 'FORCE_CLOSE_FAILED', 'Refusing to force close: the earlier funding is spent.');
      host.state = 'closed';
      return reply({ forceClosed: true, commitmentTxid: CLOSING });
    }
    const known: Record<string, unknown> = engine === null ? {
      '/api/config': config, '/api/wallets': [wallet], [`/api/wallets/${WALLET}`]: wallet,
      [`/api/wallets/${WALLET}/activity`]: [], [`/api/wallets/${WALLET}/start`]: wallet,
      '/api/wallets/first-open': wallet, '/api/peers': [],
    } : answers(host.state);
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
    const show = async (state: State, close: Host['close'] = 'works') => {
      Object.assign(host, { state, close, calls: [] });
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
    await expect(panel.getByText(/^Force close the channel to get this money back\./)).toBeVisible();
    // 121 vB at the going rate; the primary opened this channel, so its commitment costs the wallet nothing.
    await expect(panel.getByText('₿363', { exact: true })).toBeVisible();
    await expect(panel.getByText(/With ₿25,000 or more, Chicory opens a new channel with it\.$/)).toBeVisible();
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

    // The engine would not close it after all, or its answer was lost: said for what it is, and asked once.
    for (const [close, words] of [
      ['refused', /^The wallet refused to close this channel\. Nothing has changed\./],
      ['lost', /^It is not known yet whether the force close started\./],
    ] as const) {
      await show('held', close);
      await tile.click();
      await panel.getByRole('button', { name: 'Hold to force close the channel' }).click({ delay: 1300 });
      await expect(panel.getByText(words)).toBeVisible();
      assert.equal(host.calls.length, 1, close);
    }

    // No way out: why, no promise, and no control that would fail.
    await show('stuck');
    await page.getByRole('button', { name: /^90,000 sats\. A deposit was cancelled\. This has to wait for now\./ }).click();
    await expect(panel.getByText(/^The wallet cannot close this channel safely: payments went through it after the deposit/)).toBeVisible();
    await expect(panel.getByRole('button', { name: /force close/i })).toHaveCount(0);
    await expect(panel).not.toContainText('get this money back');

    // Only being checked: still in the balance, not spendable, and nothing to do.
    await show('checking');
    await expect(home.getByRole('button', { name: 'Total balance 150,000 sats' })).toBeVisible();
    await expect(vessel('0 sats ready to send, 150,000 sats being checked')).toHaveCount(1);
    await expect(tile).toHaveAttribute('data-hold-tile', 'checking');
    await tile.click();
    await expect(panel.getByRole('heading', { name: 'Channel being checked' })).toBeInViewport();
    await expect(panel.getByText(/has 2 of 6 confirmations/)).toBeVisible();
    await expect(panel.getByRole('button', { name: /force close/i })).toHaveCount(0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
