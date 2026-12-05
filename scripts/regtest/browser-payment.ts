// Run against the disposable wallets provisioned by npm run test:regtest.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { switchWallet } from './switch-wallet.ts';
import { chipText } from '../../web/chicory/src/glyphs/chipText.ts';
import { createHostWalletClient } from '../../web/platform/walletClient.ts';

const file = process.env.REGTEST_STATE_FILE ?? '/private/tmp/chicory-browser-regtest-state.json';
const { manager, senderId, receiverId } = JSON.parse(await readFile(file, 'utf8'));
const origin = new URL(manager);
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.href, origin.origin + '/');
assert.match(senderId, /^[a-zA-Z0-9_-]{1,128}$/);
assert.match(receiverId, /^[a-zA-Z0-9_-]{1,128}$/);
assert.notEqual(senderId, receiverId);

const request: typeof fetch = (input, init) =>
  fetch(new URL(String(input), origin), { ...init, redirect: 'error' });
const client = (walletId: string) => createHostWalletClient({ walletId, fetch: request });
const spending = client(senderId);
const receiving = client(receiverId);
const config = await spending.getConfig();
assert.equal(config.defaultNetwork, 'regtest');
const response = await request('/api/wallets');
assert.ok(response.ok);
const records = (await response.json()).result;
assert.ok(Array.isArray(records) && records.every(w => w.network === 'regtest'));
assert.match(records.find(w => w.id === senderId)?.name ?? '', /^Chicory regtest spending /);
assert.match(records.find(w => w.id === receiverId)?.name ?? '', /^Chicory regtest receiving /);

const browser = await chromium.launch({
  ...(process.env.CHICORY_TEST_CHROMIUM ? { executablePath: process.env.CHICORY_TEST_CHROMIUM } : {}),
});
async function openWallet(walletId: string, width: number) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    const target = new URL(route.request().url());
    return target.origin === origin.origin ? route.continue() : route.abort();
  });
  await context.addInitScript(id => {
    sessionStorage.setItem('chicory:host-selection', JSON.stringify({ walletId: id, locked: false }));
  }, walletId);
  const page = await context.newPage();
  await page.goto(origin.origin);
  await expect(page.locator('.browser-wallet-identity')).toHaveAttribute('data-wallet', walletId);
  await expect(page.getByRole('button', { name: 'Send', exact: true }).last()).toBeEnabled();
  return page;
}

const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Wallet' })
  .getByRole('button', { name, exact: true });
const reviewButton = (page: Page) => page.getByRole('button', { name: 'Review payment', exact: true });

try {
  const payer = await openWallet(senderId, 1360);
  const payee = await openWallet(receiverId, 390);
  const sender = records.find(w => w.id === senderId);
  const receiver = records.find(w => w.id === receiverId);
  await switchWallet(payer, receiver);
  await switchWallet(payer, sender);
  await switchWallet(payee, sender);
  await switchWallet(payee, receiver);
  // The compact layout reaches Settings through the native Home action.
  await payee.getByRole('main').getByRole('button', { name: 'Settings', exact: true }).first().click();
  const receipts = payee.getByRole('switch', { name: 'Show receipt alerts while this wallet is open' });
  if (!(await receipts.isChecked())) await receipts.click();
  await expect(receipts).toBeChecked();

  await payee.reload();
  await expect(payee.getByRole('main').getByRole('button', { name: 'Send', exact: true }).first()).toBeVisible();

  const amountSats = 1000;
  const invoice = await receiving.receive(await receiving.quoteReceive({
    amountSats, description: 'Chicory hosted browser regtest',
  }));
  assert.match(invoice.bolt11, /^lnbcrt/i);
  const before = (await spending.snapshot()).balance.totalSats;

  await payer.bringToFront();
  await nav(payer, 'Send').click();
  const entry = payer.getByRole('textbox', { name: 'Payment request or address', exact: true });
  await entry.fill(invoice.bolt11);
  await reviewButton(payer).click();
  const hold = payer.locator('[data-hold-confirmation]');
  await expect(hold).toBeVisible();

  let posts = 0;
  let accepted = false;
  await payer.route(`**/wallets/${senderId}/api/invoice/pay-safe`, async route => {
    assert.equal(route.request().method(), 'POST');
    if (++posts > 1) { await route.abort(); return; }
    const submitted = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
    accepted = submitted.ok() && (await submitted.json()).ok !== false;
    await route.abort('connectionreset');
  });
  // Wait for focus to finish moving to the review amount before touching
  // the confirmation. A focus change deliberately cancels an active hold.
  await expect(payer.locator('[aria-label="1,000 sats"]:focus')).toHaveCount(1);
  await hold.focus();
  await expect(hold).toBeFocused();
  await payer.keyboard.press('Enter');
  await expect(hold).toBeEnabled();
  assert.equal(posts, 0);
  await hold.focus();
  await payer.keyboard.down('Enter');
  try {
    await expect.poll(() => posts, { timeout: 10000 }).toBe(1);
  } finally { await payer.keyboard.up('Enter'); }
  await expect.poll(() => accepted, { timeout: 30000 }).toBe(true);
  await expect(payer.getByRole('button', { name: 'Result unknown.', exact: true })).toBeVisible();
  await payee.bringToFront();
  const alert = payee.getByRole('status', { name: 'Receipt alerts' });
  await expect(alert).toHaveText('Payment received.', { timeout: 45000 });
  if (process.env.CHICORY_RECEIPT_SCREENSHOT)
    await payee.screenshot({ path: process.env.CHICORY_RECEIPT_SCREENSHOT });
  await expect.poll(async () => (await receiving.getReceiveStatus(invoice)).phase, { timeout: 30000 })
    .toBe('completed');

  // Only fresh host data can restore the payment after a full browser reload.
  const rows = (await spending.snapshot()).activity.filter(item =>
    item.kind === 'sent' && item.paymentHash === invoice.paymentHash);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.status, 'completed');
  assert.equal(row.feeKnown, true);
  assert.equal(row.amountSats, amountSats);
  const after = await spending.snapshot();
  // The host rounds route fees up and the aggregate msat balance down.
  const displayedDebit = amountSats + row.feeSats;
  assert.ok([displayedDebit - 1, displayedDebit].includes(before - after.balance.totalSats));
  const receipts = (await receiving.snapshot()).activity.filter(item =>
    item.kind === 'received' && item.paymentHash === invoice.paymentHash);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].status, 'completed');
  assert.equal(receipts[0].amountSats, amountSats);

  await payer.bringToFront();
  await payer.reload();
  await nav(payer, 'Activity').click();
  const sats = (value: number) => `${value.toLocaleString('en-US')} sats`;
  await payer.getByRole('button', { name: `${row.title}, ${sats(amountSats)}, Completed`, exact: true })
    .first().click();
  await expect(payer.getByLabel(`Amount, ${sats(amountSats)}`, { exact: true }).first()).toBeVisible();
  await expect(payer.getByLabel(`Fee, ${sats(row.feeSats)}`, { exact: true }).first()).toBeVisible();
  await expect(payer.getByRole('button', { name: 'Copy payment hash', exact: true }))
    .toContainText(chipText(invoice.paymentHash));

  await nav(payer, 'Send').click();
  await entry.fill(invoice.bolt11);
  await reviewButton(payer).click();
  await expect(payer.getByLabel('Already paid.', { exact: true }).first()).toBeVisible();
  await expect(hold).toHaveCount(0);
  assert.equal(posts, 1);
  console.log(`PASS reviewed browser payment, interrupted response, receipt alert, reload and replay guard (${amountSats} sats, ${row.feeSats} sats fee)`);
} finally {
  await browser.close();
}
