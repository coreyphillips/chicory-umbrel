// Exercise the production UI against an empty, disposable regtest manager.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { checkPairingCode } from './pairing-code.ts';
import { checkRecoveryConcealment } from './recovery-concealment.ts';

const origin = new URL(process.env.REGTEST_MANAGER_URL ?? '');
assert.equal(origin.origin + '/', origin.href);
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.protocol, 'http:');

async function get(path: string) {
  const response = await fetch(new URL(path, origin), { redirect: 'error' });
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

const config = await get('/api/config');
assert.equal(config.defaultNetwork, 'regtest', 'This test needs a dedicated regtest manager.');
assert.equal(config.defaultElectrum.host, '127.0.0.1', 'Use an isolated local Electrs instance.');
assert.deepEqual(await get('/api/wallets'), [], 'The regtest manager must start empty.');
const primaryUri = process.env.REGTEST_PRIMARY_URI ?? '';
assert.match(primaryUri, /^0[23][a-f0-9]{64}@127\.0\.0\.1:\d+$/i, 'Supply the Lightning URI of a separate local regtest primary.');

async function checkSettings(page: Page, layout: 'desktop' | 'phone') {
  const settingsButton = () => (layout === 'desktop'
    ? page.getByRole('navigation', { name: 'Wallet' })
    : page.getByRole('main')).getByRole('button', { name: 'Settings', exact: true }).first();
  await settingsButton().click();
  const main = page.getByRole('main');
  const title = main.getByText('Settings', { exact: true });
  const phones = main.getByRole('button', { name: 'Paired phones', exact: true });
  const backups = main.getByRole('button', { name: 'Wallet backups', exact: true });
  const receipts = main.getByRole('switch', { name: 'Show receipt alerts while this wallet is open' });
  await expect(title).toBeVisible();
  await expect(main.getByRole('button', { name: 'Switch wallet', exact: true })).toHaveCount(0);
  await expect(main.getByText('Haptics', { exact: true })).toHaveCount(0);
  await expect(main.getByRole('switch', { name: /biometric/i })).toHaveCount(0);
  for (const row of [phones, backups, receipts]) {
    await expect(row).toBeVisible();
    const heading = await title.boundingBox();
    const item = await row.boundingBox();
    assert.ok(heading && item && item.y >= heading.y + heading.height, 'The Settings title must appear above each control.');
  }
  const evidence = process.env.REGTEST_SCREENSHOT_DIR;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    // Capture the settled Settings surface after the motion and row fades.
    await expect.poll(() => title.evaluate(element => {
      let opacity = 1;
      for (let parent: Element | null = element; parent; parent = parent.parentElement)
        opacity *= Number(getComputedStyle(parent).opacity);
      return opacity;
    })).toBeGreaterThan(0.995);
    await page.screenshot({ path: join(evidence, `settings-${layout}.png`) });
    await receipts.evaluate(element => element.scrollIntoView({ block: 'end', behavior: 'instant' }));
    await expect(receipts).toBeInViewport();
    await page.screenshot({ path: join(evidence, `settings-${layout}-controls.png`) });
  }
  for (const name of ['Paired phones', 'Wallet backups']) {
    const trigger = main.getByRole('button', { name, exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name, exact: true });
    await expect(dialog).toBeVisible();
    if (layout === 'desktop') await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  await expect(receipts).not.toBeChecked();
  await main.getByText('Receipt alerts', { exact: true }).click();
  await expect(receipts).toBeChecked();
  await page.reload();
  await settingsButton().click();
  await expect(receipts).toBeChecked();
}

const browser = await chromium.launch({ executablePath: process.env.CHICORY_TEST_CHROMIUM });
const together = Promise.withResolvers<void>();
try {
  let opened = 0;
  async function visit(race = false, width = 1360) {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce' });
    // Regtest has no public default primary. Only the two initial tabs
    // get local network settings. The third opens the wallet with no storage.
    if (race) await context.addInitScript(({ primaryUri, electrum }) => {
      const service = 'com.beignet.wallet.network-profiles';
      const profiles = Object.fromEntries(['mainnet', 'testnet', 'regtest'].map(network => [network, {
        network, electrum, primaryUri: network === 'regtest' ? primaryUri : '',
        relayUrl: '', relayToken: '', transport: 'native',
      }]));
      const password = JSON.stringify({ version: 1, selectedNetwork: 'regtest', profiles });
      localStorage.setItem('chicory:public-preference:' + service, JSON.stringify({ service, username: 'beignet-networks', password }));
    }, { primaryUri, electrum: config.defaultElectrum });
    const page = await context.newPage();
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin.origin) return route.abort();
      if (race && url.pathname === '/api/wallets/first-open' && route.request().method() === 'POST') {
        if (++opened === 2) together.resolve();
        // Keep the first tab from creating a wallet until the second has also seen an empty host.
        await together.promise;
      }
      await route.continue();
    });
    await page.goto(origin.href, { waitUntil: 'domcontentloaded' });
    return { page, context };
  }
  const first = await Promise.all([visit(true), visit(true)]);
  await expect.poll(() => opened, { timeout: 15_000 }).toBe(2);
  for (const { page } of first) {
    await expect(page.getByRole('navigation', { name: 'Wallet' }).getByRole('button', { name: 'Send' })).toBeEnabled({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Save your recovery phrase.', exact: true }).first()).toBeVisible();
  }

  const wallets = await get('/api/wallets');
  assert.equal(wallets.length, 1);
  const wallet = wallets[0];
  assert.equal(wallet.network, 'regtest');
  for (const { page, context } of first) {
    const footer = page.locator('.browser-wallet-identity');
    await expect(footer).toHaveAttribute('data-wallet', wallet.id);
    await expect(footer.getByText('regtest', { exact: true })).toBeVisible();
    await expect(footer.getByText('On Umbrel', { exact: true })).toHaveCount(0);
    await expect(footer.getByRole('combobox')).toHaveCount(0);
    await expect(footer.getByText(/^(wallet|my wallet)$/i)).toHaveCount(0);
    await context.close();
  }

  const { page } = await visit();
  await expect(page.locator('.browser-wallet-identity')).toHaveAttribute('data-wallet', wallet.id, { timeout: 30_000 });
  await expect(page.getByRole('navigation', { name: 'Wallet' }).getByRole('button', { name: 'Send' })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Save your recovery phrase.', exact: true }).first()).toBeVisible();
  assert.deepEqual((await get('/api/wallets')).map((item: { id: string }) => item.id), [wallet.id]);
  console.log('Concurrent first opens and a fresh browser reopened one regtest wallet with its recovery reminder.');
  await checkSettings(page, 'desktop');
  const phone = await visit(false, 390);
  await checkSettings(phone.page, 'phone');
  console.log('Desktop and phone Settings both open the pairing and backup dialogs and retain their receipt preference across reloads.');
  await page.bringToFront();
  await page.reload();
  await checkRecoveryConcealment(page);
  console.log('A late recovery phrase response stayed hidden after focus loss, and hiding the page concealed an open phrase.');
  for (const width of [1360, 320]) {
    const pairing = await visit(false, width);
    try {
      const controls = width >= 900 ? pairing.page.getByRole('navigation', { name: 'Wallet' }) : pairing.page.getByRole('main');
      await controls.getByRole('button', { name: 'Settings', exact: true }).first().click();
      await pairing.page.getByRole('button', { name: 'Paired phones', exact: true }).click();
      await checkPairingCode(pairing.page);
    } finally { await pairing.context.close(); }
  }
  console.log('Desktop and phone pairing codes match the visible QR and expire after copying.');
} finally {
  together.resolve();
  await browser.close();
}
