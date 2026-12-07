'use strict';

// Run after payments.ts against the packaged manager with CHICORY_CONTROL_LOCAL_ONLY=1.
// Each call starts a fresh phone endpoint in the manager's loopback namespace.
// Only the endpoint identity survives between calls, as on a sleeping phone.
const fs = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chromium, expect } = require('@playwright/test');
const { PNG } = require('pngjs');
const { BitMatrix, QRCodeReader } = require('@zxing/library');

async function phoneWorker() {
  if (process.env.DEFAULT_NETWORK !== 'regtest' || process.env.CHICORY_CONTROL_LOCAL_ONLY !== '1') throw Error('Expected isolated regtest');
  const { Endpoint, RelayMode, EndpointAddr, EndpointId } = require('./server/node_modules/@number0/iroh/index.js');
  const { key, host, addresses, request } = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  const b = Endpoint.builder();
  b.applyMinimal(); b.relayMode(RelayMode.disabled()); b.bindAddr('127.0.0.1:0'); b.bindAddr('[::1]:0');
  b.secretKey(Array.from(Buffer.from(key, 'hex')));
  const ep = await b.bind();
  try {
    const addr = new EndpointAddr(EndpointId.fromBytes(Array.from(Buffer.from(host, 'hex'))), null, addresses);
    const conn = await ep.connect(addr, Array.from(Buffer.from('chicory/wallet-control/1')));
    const stream = await conn.openBi();
    const body = Buffer.from(JSON.stringify(request));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    await stream.send.writeAll(Array.from(Buffer.concat([head, body]))); await stream.send.finish();
    const size = Buffer.from(await stream.recv.readExact(4)).readUInt32BE();
    if (size > 8 * 1024 * 1024) throw Error('Unexpected response size');
    process.stdout.write(Buffer.from(await stream.recv.readExact(size)));
    conn.close(0n, []);
  } finally { await ep.close(); }
}

async function run() {
  const { manager, senderId, receiverId, createdId, primaryId } = JSON.parse(fs.readFileSync(process.env.REGTEST_STATE_FILE, 'utf8'));
  const container = process.env.REGTEST_MANAGER_CONTAINER;
  assert.match(container || '', /^chicory-[a-z0-9-]+$/);
  const published = execFileSync('docker', ['port', container, '3000'], { encoding: 'utf8' }).trim();
  assert.equal(new URL(manager).host, published);
  assert.equal(new URL(manager).hostname, '127.0.0.1');
  const config = await (await fetch(manager + '/api/config')).json();
  assert.equal(config.result.defaultNetwork, 'regtest');
  const records = (await (await fetch(manager + '/api/wallets')).json()).result;
  assert.ok(records.every(r => r.network === 'regtest'));
  assert.match(records.find(r => r.id === senderId).name, /^Chicory regtest spending /);
  assert.match(records.find(r => r.id === receiverId).name, /^Chicory regtest receiving /);
  const key = crypto.randomBytes(32).toString('hex');
  const browser = await chromium.launch(process.env.CHICORY_TEST_CHROMIUM ? { executablePath: process.env.CHICORY_TEST_CHROMIUM } : {});
  async function openWallet(walletId, width, legacyFormat) {
    const page = await browser.newPage({ viewport: { width, height: width < 900 ? 640 : 900 } });
    await page.route('**/*', route => new URL(route.request().url()).origin === manager ? route.continue() : route.abort());
    await page.addInitScript(id => sessionStorage.setItem('chicory:host-selection', JSON.stringify({ walletId: id, locked: false })), walletId);
    if (legacyFormat) await page.addInitScript(format => {
      const service = 'com.beignet.wallet.balance-face';
      localStorage.setItem('chicory:public-preference:' + service, JSON.stringify({
        username: 'beignet-balance-face', password: format, service,
      }));
    }, legacyFormat);
    await page.goto(manager);
    const area = width < 900 ? page.getByRole('main') : page.getByRole('navigation', { name: 'Wallet' });
    await expect(page.locator('.browser-wallet-identity')).toHaveAttribute('data-wallet', walletId, { timeout: 60_000 });
    await expect(area.getByRole('button', { name: 'Send', exact: true }).first()).toBeEnabled({ timeout: 60_000 });
    return { page, area };
  }
  async function openPairedPhones(walletId, width = 1360) {
    const { page, area } = await openWallet(walletId, width);
    await area.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByRole('button', { name: 'Paired phones' }).click();
    return page;
  }
  async function checkAmountFormat() {
    const readFormat = async () => {
      const response = await fetch(manager + '/api/amount-format', { headers: { 'X-Chicory-Pairing': '1' } });
      assert.equal(response.status, 200);
      return (await response.json()).result.format;
    };
    assert.equal(await readFormat(), null, 'Start with an unmigrated host.');
    const { page } = await openWallet(receiverId, 1360, 'sats');
    await expect.poll(readFormat).toBe('sats');
    const balance = page.getByRole('button', { name: /^Total balance / }).first();
    for (const next of ['symbol', 'btc']) {
      await balance.click();
      await expect.poll(readFormat).toBe(next);
    }
    await page.close();

    const { page: narrow } = await openWallet(receiverId, 375, 'sats');
    const narrowBalance = narrow.getByRole('button', { name: /^Total balance / }).first();
    await expect(narrowBalance).toHaveAccessibleName(/ BTC$/);
    assert.equal(await readFormat(), 'btc', 'An older local preference must not replace the saved host choice.');

    const demoWrites = [];
    narrow.on('request', req => {
      if (new URL(req.url()).pathname === '/api/amount-format') demoWrites.push(req.method());
    });
    await narrow.goto(manager + '/?demo');
    const demoBalance = narrow.getByRole('button', { name: /^Total balance / }).first();
    await demoBalance.click();
    assert.deepEqual(demoWrites, [], 'Demo display preferences stay in the browser.');
    assert.equal(await readFormat(), 'btc');
    await narrow.close();
    console.log('PASS migrated the saved browser display, selected symbol and BTC on the balance and preserved the host preference across stale and demo browsers');
  }
  async function pair(walletId, spend) {
    const page = await openPairedPhones(walletId);
    await page.getByRole('button', { name: 'Pair a phone' }).click();
    const qr = page.getByRole('button', { name: 'Copy pairing code', exact: true }).locator('img');
    await expect(qr).toBeVisible();
    const png = PNG.sync.read(Buffer.from((await qr.getAttribute('src')).split(',')[1], 'base64'));
    // The native dialog supplies a square QR raster with four quiet modules.
    // Sample module centers so fractional CSS or PNG widths do not change the grid.
    const dark = (x, y) => png.data[4 * (y * png.width + x)] < 128;
    let edge = 0;
    while (edge < png.width && !dark(edge, edge)) edge++;
    assert.ok(edge > 0 && edge < png.width / 4);
    let finder = 0;
    while (dark(edge + finder, edge)) finder++;
    const dimension = 17 + 4 * Math.round(((png.width - 2 * edge) / (finder / 7) - 17) / 4);
    assert.ok(dimension >= 21 && dimension <= 177);
    const grid = new BitMatrix(dimension);
    const center = n => Math.floor((n + 4.5) * png.width / (dimension + 8));
    for (let y = 0; y < dimension; y++)
      for (let x = 0; x < dimension; x++) if (dark(center(x), center(y))) grid.set(x, y);
    const invitation = new URL(new QRCodeReader().getDecoder().decodeBitMatrix(grid).getText()).searchParams;
    assert.equal(invitation.get('wallet'), walletId);
    assert.equal(invitation.get('network'), 'regtest');
    const host = invitation.get('host'), addresses = invitation.getAll('addr');
    function rpc(fields) {
      const request = { walletId, network: 'regtest', ...fields };
      const packet = JSON.parse(execFileSync('docker', ['exec', '-i', container, 'node', '-e',
        '(' + phoneWorker.toString() + ')().catch(e => { console.error(e.message); process.exitCode = 1; })'],
      { input: JSON.stringify({ key, host, addresses, request }), encoding: 'utf8', timeout: 60_000 }));
      if (!packet.ok) throw Object.assign(new Error(packet.error.message), { code: packet.error.code });
      return packet.result;
    }
    const label = 'Regtest phone ' + crypto.randomUUID().slice(0, 8);
    const claim = rpc({ op: 'claim', invite: invitation.get('invite'), label });
    assert.match(claim.code, /^\d{6}$/);
    await expect(page.locator('.paired-phones-code')).toHaveText(claim.code);
    if (spend) await page.getByRole('checkbox', { name: 'Allow this phone to send payments' }).check();
    await page.getByRole('button', { name: 'Codes match, approve phone' }).click();
    await expect(page.getByRole('dialog', { name: 'Paired phones' }).locator('section').filter({ has: page.getByRole('heading', { name: label }) })
      .getByRole('button', { name: 'Revoke access' })).toBeVisible();
    assert.equal(rpc({ op: 'status' }).permissions.spend, spend);
    await page.close();
    return { label, rpc, wallet: (action, ...args) => rpc({ op: 'wallet', action, args }) };
  }
  async function checkSendMax(payer) {
    // payments.ts creates this wallet with an external primary and no channel.
    // Its first Lightning receipt requests a private channel from that primary.
    assert.match(records.find(r => r.id === createdId).name, /^Chicory regtest browser-created /);
    assert.match(records.find(r => r.id === primaryId).name, /^Chicory regtest primary /);
    async function api(id, path, body) {
      const response = await fetch(manager + '/wallets/' + id + '/api/' + path, body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const packet = await response.json();
      assert.ok(packet.ok, packet.error?.message);
      return packet.result;
    }
    const phone = await pair(createdId, true);
    assert.equal(phone.wallet('snapshot').balance.totalSats, 0);
    const quote = phone.wallet('quoteReceive', { amountSats: 50_000, description: 'Paired Send Max' });
    const receive = phone.wallet('receive', quote);
    const fundingReview = payer.wallet('prepareSend', { request: receive.bolt11 });
    const funding = payer.wallet('send', fundingReview);
    assert.equal(funding.status, 'completed', funding.message);
    await expect.poll(() => phone.wallet('snapshot').balance.totalSats, { timeout: 60_000 }).toBe(50_000);
    const [channel] = await api(createdId, 'channels');
    assert.equal(channel.capacitySats, 70_000);
    assert.equal(channel.isOpener, false);
    assert.equal(channel.localReserveWaived, true);
    assert.equal(channel.localReserveSats, 0);
    const invoice = await api(primaryId, 'invoice/create', { description: 'Amountless Send Max' });
    assert.match(invoice.bolt11, /^lnbcrt1/);
    const request = invoice.bolt11;
    const maximum = phone.wallet('quoteMax', { request });
    assert.equal(maximum.keptSats, 0);
    const review = phone.wallet('prepareSend', { request, max: true });
    assert.equal(review.debitMsat, '50000000');
    const result = phone.wallet('send', review);
    assert.equal(result.status, 'completed', result.message);
    assert.equal(result.paymentHash, invoice.paymentHash);
    assert.equal(result.payAll.deliveredMsat, '50000000');
    assert.equal(result.payAll.feeMsat, '0');
    assert.equal(result.payAll.remainderMsat, '0');
    const receipt = await api(primaryId, 'payment?paymentHash=' + invoice.paymentHash);
    assert.equal(receipt.status, 'COMPLETED');
    assert.equal(receipt.amountSats, 50_000);
    await expect.poll(() => phone.wallet('snapshot').balance.totalSats, { timeout: 60_000 }).toBe(0);
    const [after] = await api(createdId, 'channels');
    assert.equal(after.channelId, channel.channelId);
    assert.equal(after.state, 'NORMAL');
    assert.equal(after.localBalanceSats, 0);
    assert.deepEqual(phone.rpc({ op: 'forget' }), { revoked: true });
    console.log('PASS paired Send Max paid a 50,000 sat balance to an amountless invoice and left zero in the open 70,000 sat channel');
  }

  try {
    if (process.env.REGTEST_DISTRIBUTOR_CONTAINER) await checkAmountFormat();
    const payer = await pair(senderId, true);
    const payee = await pair(receiverId, false);
    const distributor = process.env.REGTEST_DISTRIBUTOR_CONTAINER;
    let count;
    if (distributor) {
      assert.match(distributor, /^chicory-[a-z0-9-]+$/);
      const read = file => execFileSync('docker', ['exec', distributor, 'cat', file], { encoding: 'utf8' });
      const subscription = JSON.parse(read('/tmp/phone-subscription.json'));
      count = () => {
        const output = execFileSync('docker', ['exec', distributor, 'node', '-e',
          "const fs = require('fs'); const path = '/tmp/phone-deliveries.jsonl'; if (fs.existsSync(path)) process.stdout.write(fs.readFileSync(path));"],
        { encoding: 'utf8' }).trim();
        return output ? output.split('\n').length : 0;
      };
      assert.equal(count(), 0, 'Choose a fresh distributor for this run');
      const origin = new URL(subscription.endpoint).origin;
      assert.equal(origin, 'https://distributor:8443');
      assert.equal(payee.rpc({ op: 'status' }).notifications.unifiedpush, false, 'Start without a push provider.');
      const desktop = await openPairedPhones(receiverId);
      const settings = page => page.getByRole('region', { name: 'Android payment notifications' });
      await settings(desktop).getByRole('button', { name: 'Enable with ntfy.sh' }).click();
      await expect(settings(desktop).getByRole('button', { name: 'Change servers' })).toBeVisible();
      const ntfy = payee.rpc({ op: 'status' }).notifications;
      assert.equal(ntfy.unifiedpush, true);
      assert.equal(ntfy.receiptDetails, true);
      assert.ok(ntfy.vapidPublicKey);
      assert.throws(() => payee.rpc({ op: 'notifications', subscription }), { code: 'INVALID_SUBSCRIPTION' });
      await desktop.close();

      const mobile = await openPairedPhones(receiverId, 320);
      await settings(mobile).getByRole('button', { name: 'Change servers' }).click();
      const servers = settings(mobile).getByRole('textbox', { name: 'Allowed push servers' });
      await expect(servers).toHaveValue('https://ntfy.sh');
      await servers.fill(origin);
      await settings(mobile).getByRole('button', { name: 'Save servers' }).click();
      await expect(servers).toHaveCount(0);
      const dialog = mobile.getByRole('dialog', { name: 'Paired phones' });
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Phone settings should fit a 320px window.');
      await settings(mobile).getByRole('button', { name: 'Turn off notifications' }).click();
      await expect(settings(mobile).getByRole('button', { name: 'Enable notifications' })).toBeVisible();
      assert.equal(payee.rpc({ op: 'status' }).notifications.unifiedpush, false);
      await mobile.close();

      const reopened = await openPairedPhones(receiverId);
      await settings(reopened).getByRole('button', { name: 'Enable notifications' }).click();
      await expect(settings(reopened).getByRole('button', { name: 'Turn off notifications' })).toBeVisible();
      assert.equal(payee.rpc({ op: 'status' }).notifications.vapidPublicKey, ntfy.vapidPublicKey);
      await reopened.close();
      assert.deepEqual(payee.rpc({ op: 'notifications', subscription }), { enabled: true });
      console.log('PASS enabled Android push in desktop Settings, changed server at phone width and resumed on the existing pairing');
    }
    const snapshot = payee.wallet('snapshot');
    assert.equal(snapshot.wallet.id, receiverId);
    assert.throws(() => payee.wallet('prepareSend', {}), { code: 'SPEND_DISABLED' });
    const quote = payee.wallet('quoteReceive', { amountSats: 1000, description: 'Remote phone regtest' });
    const request = payee.wallet('receive', quote);
    assert.match(request.bolt11, /^lnbcrt/);
    const review = payer.wallet('prepareSend', { request: request.bolt11 });
    assert.equal(review.amountSats, 1000);
    const result = payer.wallet('send', review);
    assert.equal(result.paymentHash, request.paymentHash);
    assert.throws(() => payer.wallet('send', review), { code: 'INVALID_REVIEW' });
    if (count) {
      // The payee endpoint last ran during invoice creation. No receiver RPC
      // or browser is active until the distributor confirms decryption.
      await expect.poll(count, { timeout: 75_000 }).toBe(1);
      console.log('PASS encrypted amount, selected BTC format and payment method reached the isolated HTTPS distributor while the receiving phone endpoint was closed');
    }
    await expect.poll(() => payee.wallet('getReceiveStatus', request).phase, { timeout: 60_000 }).toBe('completed');
    const receipts = payee.wallet('snapshot').activity.filter(a => a.paymentHash === request.paymentHash && a.kind === 'received');
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].amountSats, 1000);
    const owner = await openPairedPhones(receiverId, 375);
    const dialog = owner.getByRole('dialog', { name: 'Paired phones' });
    const device = dialog.locator('section').filter({ has: owner.getByRole('heading', { name: payee.label, exact: true }) });
    const revoke = device.getByRole('button', { name: 'Revoke access', exact: true });
    for (const cancel of ['button', 'keyboard']) {
      await revoke.click();
      const keep = device.getByRole('button', { name: 'Keep paired' });
      await expect(keep).toBeFocused();
      await expect(device.getByText('Revoke access for ' + payee.label + '?', { exact: true })).toBeVisible();
      if (cancel === 'button') await keep.click();
      else await owner.keyboard.press('Escape');
      await expect(revoke).toBeFocused();
      assert.equal(payee.rpc({ op: 'status' }).state, 'approved');
    }
    await revoke.click();
    await device.getByRole('button', { name: 'Revoke phone' }).click();
    await expect(device).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Pair a phone' })).toBeFocused();
    assert.throws(() => payee.wallet('snapshot'), { code: 'DEVICE_NOT_PAIRED' });
    await owner.close();

    // The spending phone belongs to a different wallet. Its grant still works.
    assert.equal(payer.rpc({ op: 'status' }).state, 'approved');
    await checkSendMax(payer);
    assert.deepEqual(payer.rpc({ op: 'forget' }), { revoked: true });
    assert.throws(() => payer.wallet('snapshot'), { code: 'DEVICE_NOT_PAIRED' });
    console.log('PASS browser QR scan, owner approval, restricted spending, 1000-sat iroh Lightning payment, receipt after reconnect and revocation');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
