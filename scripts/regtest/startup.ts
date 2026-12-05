// Measure the production UI against an unfunded, dedicated Lightning-first wallet.
import assert from 'node:assert/strict';
import { chromium, expect, type Page } from '@playwright/test';

const manager = new URL(process.env.REGTEST_MANAGER_URL ?? '');
assert.equal(manager.origin + '/', manager.href);
assert.equal(manager.hostname, '127.0.0.1');
assert.equal(manager.protocol, 'http:');
const walletId = process.env.REGTEST_STARTUP_WALLET_ID ?? '';
assert.match(walletId, /^[a-z0-9-]{8,64}$/);
const walletPath = '/api/wallets/' + walletId;
async function api(path: string, method = 'GET') {
  const response = await fetch(new URL(path, manager), { method, redirect: 'error' });
  assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status);
  return (await response.json()).result;
}
const config = await api('/api/config');
assert.equal(config.defaultNetwork, 'regtest');
const managed = await api('/api/wallets');
assert.deepEqual(managed.filter((item: { lfbw?: { enabled: boolean } }) => item.lfbw?.enabled)
  .map((item: { id: string }) => item.id), [walletId], 'Use a dedicated manager with one Chicory wallet.');
const wallet = await api(walletPath);
assert.equal(wallet.name, 'Startup test wallet');
assert.equal(wallet.network, 'regtest');
assert.equal(wallet.lfbw?.enabled, true);
let irohPeer: { pubkey: string; endpointId: string } | undefined;
if (process.env.REGTEST_IROH_RELAY_URL) {
  const relay = new URL(process.env.REGTEST_IROH_RELAY_URL);
  assert.equal(relay.protocol, 'http:');
  assert.equal(relay.hostname, '127.0.0.1');
  assert.ok(relay.port);
  assert.equal(relay.href, relay.origin + '/');
  const uri = /^(0[23][a-f0-9]{64})@iroh:([a-f0-9]{64})\?(.+)$/i.exec(wallet.lfbw.primaryUri);
  assert.ok(uri, 'Supply a regtest wallet configured with an iroh primary.');
  assert.deepEqual([...new URLSearchParams(uri[3])], [['relay', relay.href]]);
  assert.ok(!wallet.lfbw.primaryFallbackUri, 'Use the private relay without an onion fallback.');
  irohPeer = { pubkey: uri[1], endpointId: uri[2] };
} else {
  assert.match(wallet.lfbw.primaryUri, /^0[23][0-9a-f]{64}@127\.0\.0\.1:\d+$/i);
}
const rounds = Number(process.env.REGTEST_STARTUP_ROUNDS ?? 3);
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 20);
const browser = await chromium.launch({ executablePath: process.env.CHICORY_TEST_CHROMIUM });

interface Times { shown?: number; live?: number; connected?: number }
declare global { interface Window { startupTimes: Times } }

async function measure(page: Page, scenario: string, round: number) {
  await page.goto(manager.origin);
  await page.waitForFunction(() => {
    const { shown, live, connected } = window.startupTimes;
    return !!(shown && live && connected);
  }, undefined, { timeout: 60000 });
  const times = await page.evaluate(() => window.startupTimes);
  const footer = page.locator('.browser-wallet-identity');
  await expect(footer.getByText('regtest', { exact: true })).toBeVisible();
  if (process.env.REGTEST_EXPECT_NO_CAPTION === '1')
    await expect(footer.getByText('On Umbrel', { exact: true })).toHaveCount(0);
  const expected = irohPeer;
  if (expected) {
    const peers = await api('/wallets/' + walletId + '/api/peers');
    assert.ok(peers.some((peer: { pubkey: string; transport: string; iroh?: { endpointId: string } }) =>
      peer.transport === 'iroh' && peer.pubkey === expected.pubkey && peer.iroh?.endpointId === expected.endpointId),
    'Connected to the configured iroh Lightning peer.');
  }
  console.log(JSON.stringify({ round, scenario, ...times }));
}

try {
  for (let round = 1; round <= rounds; round++) {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
    try {
      await context.addInitScript(id => {
        const times: Times = {};
        window.startupTimes = times;
        const elapsed = () => Math.round(performance.now());
        const fetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input), location.href);
          // The tab only writes these sums after reading a verified live snapshot.
          if (init?.method === 'PUT' && url.pathname === '/api/wallets/' + id + '/warm-balance/regtest')
            times.live ??= elapsed();
          return fetch(input, init);
        };
        const observe = () => {
          if (document.querySelector('.browser-wallet-identity')?.getAttribute('data-wallet') !== id) return;
          const balance = document.querySelector<HTMLElement>('[role="button"][aria-label^="Total balance "]');
          if (balance?.getClientRects().length) times.shown ??= elapsed();
          if (document.querySelector('.browser-network [data-connected="true"]')) times.connected ??= elapsed();
        };
        new MutationObserver(observe).observe(document, { childList: true, subtree: true, attributes: true });
      }, walletId);
      const page = await context.newPage();
      if (process.env.REGTEST_THROTTLE === '1') {
        const network = await context.newCDPSession(page);
        await network.send('Network.enable');
        await network.send('Network.emulateNetworkConditions', {
          offline: false, latency: 40, downloadThroughput: 1_250_000, uploadThroughput: 625_000,
        });
      }
      await measure(page, 'running, fresh tab', round);
      await measure(page, 'running, returning tab', round);
      // Navigate away before stopping so a mounted page cannot refresh during the test.
      await page.goto('about:blank');
      await api(walletPath + '/stop', 'POST');
      await measure(page, 'stopped, returning tab', round);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
