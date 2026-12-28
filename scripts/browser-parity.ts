import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium, expect } from '@playwright/test';
import QRCode from 'qrcode';
import { preview } from 'vite';
import { checkOverviewLayout } from './overview-layout.ts';
import { checkActivityLayout } from './activity-layout.ts';
import { checkPaymentLayout } from './payment-layout.ts';
import { checkSettingsLayout } from './settings-layout.ts';
import { checkPaymentReviewLayout } from './payment-review-layout.ts';
import { checkHeldChannel } from './held-channel.ts';
import { checkAssetWallet } from './asset-wallet.ts';

// Serve the built app on loopback. The demo gets no wallet API or external network.
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
const address = server.httpServer.address();
assert(address && typeof address !== 'string');
const origin = 'http://127.0.0.1:' + address.port;
try {
  const browser = await chromium.launch({ executablePath: process.env.CHICORY_TEST_CHROMIUM });
  try {
    const context = await browser.newContext({ viewport: { width: 1380, height: 900 }, reducedMotion: 'reduce' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !/^\/(api|wallets)\b/.test(url.pathname) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const nav = (name: string) => page.getByRole('navigation', { name: 'Wallet' }).getByRole('button', { name, exact: true });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.goto(origin + '/?demo');
    await button('Hide balances').click();
    await page.reload();
    await expect(button('Show balances')).toBeVisible();
    await expect(page.getByRole('button', { name: /Total balance .*sats/ })).toHaveCount(0);
    await button('Show balances').click();
    await page.keyboard.press('Control+4');
    await expect(nav('Activity')).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: /Payment sent, 4,200 sats/ }).first().click();
    await button('Add a private note').click();
    await page.getByRole('textbox', { name: 'Private note' }).fill('Market receipt');
    await button('Save private note').click();
    await expect(page.getByText('Market receipt', { exact: true }).last()).toBeVisible();
    await nav('Activity').click();
    await button('Search activity').click();
    const search = page.getByRole('textbox', { name: 'Search activity' });
    await search.fill('market receipt');
    await expect(page.getByRole('button', { name: /Payment sent, 4,200 sats/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Payment received, 150,000 sats/ })).toHaveCount(0);

    // A fresh tab exercises the real local worker and discards the edited demo.
    await page.goto(origin + '/?demo');
    const request = 'bitcoin:1BoatSLRHtKNngkdXEeobR76b53LETtpyT?amount=0.00001';
    await button('Scan a payment request').click();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('Choose QR image').click()]);
    await picker.setFiles({ name: 'request.png', mimeType: 'image/png', buffer: await QRCode.toBuffer(request, { width: 400 }) });
    await expect(nav('Send')).toHaveAttribute('aria-current', 'page');
    await expect(button('Review payment')).toBeVisible();
    await expect(button('Payment request or address')).toContainText('1Boa');
    await nav('Receive').click();
    await expect(nav('Receive')).toHaveAttribute('aria-current', 'page');
    await page.evaluate(value => { location.hash = 'pay=' + encodeURIComponent(value); }, request);
    await expect(nav('Send')).toHaveAttribute('aria-current', 'page');
    await expect(button('Review payment')).toBeVisible();
    assert.equal(new URL(page.url()).hash, '');
    await page.setViewportSize({ width: 990, height: 650 });
    await expect(nav('Send')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(nav('Send')).toHaveCount(0);
    await expect(button('Review payment')).toBeVisible();
    await checkOverviewLayout(page, origin);
    await checkActivityLayout(page, origin);
    await checkSettingsLayout(page, origin);
    await checkPaymentReviewLayout(page, origin, request);
    await checkPaymentLayout(browser, origin);
    await checkHeldChannel(browser, origin);
    await checkAssetWallet(browser, origin);
    assert.deepEqual(errors, []);
    console.log('Passed hosted balance privacy, note search, QR review, payment links, responsive layouts, a held channel and an asset wallet.');
  } finally { await browser.close(); }
} finally {
  const closed = once(server.httpServer, 'close');
  server.httpServer.close();
  await closed;
}
