import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

// Run against a fresh, disposable manager and isolated servers. Only the
// fixture owner reads the generated phrases. The browser never receives them.
//
// Start the loopback regtest chain, empty manager and built app from
// docs/regtest.md, with the manager's default network set to regtest.
// Start the second server locally with: node scripts/regtest/mainnet-genesis.mjs
// Then run from this checkout (use the ports printed by the two servers):
// REGTEST_MANAGER_URL=http://127.0.0.1:MANAGER_PORT \
// NETWORK_TEST_MAINNET_ELECTRUM=tcp://127.0.0.1:FIXTURE_PORT \
// node scripts/regtest/network-switch.ts
const origin = new URL(process.env.REGTEST_MANAGER_URL ?? '');
assert.equal(origin.href, origin.origin + '/');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.protocol, 'http:');
const mainnet = new URL(process.env.NETWORK_TEST_MAINNET_ELECTRUM ?? '');
assert.equal(mainnet.protocol, 'tcp:');
assert.ok(['127.0.0.1', 'fixture'].includes(mainnet.hostname) && Number(mainnet.port) > 0);
const sourceServer = { host: mainnet.hostname, port: Number(mainnet.port), tls: false };
const key = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const tcpPrimary = key + '@127.0.0.1:1';
const irohPrimary = key + '@iroh:' + '7'.repeat(64) + '?relay=https%3A%2F%2Frelay.invalid%2F';

async function api(path: string, body?: unknown, method = 'POST') {
  const response = await fetch(new URL(path, origin), {
    redirect: 'error', signal: AbortSignal.timeout(30_000),
    ...(body === undefined ? {} : {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  });
  assert.equal(response.status, 200, 'Manager response for ' + path);
  const result = await response.json();
  assert.ok(result.ok);
  return result.result;
}

const config = await api('/api/config');
assert.equal(config.defaultNetwork, 'regtest');
assert.ok(['127.0.0.1', 'electrs'].includes(config.defaultElectrum.host) && !config.defaultElectrum.tls);
assert.deepEqual(await api('/api/wallets'), [], 'Use a new, empty test manager.');
const create = (name: string, network: string, electrum: typeof sourceServer) => api('/api/wallets', {
  name, network, electrum, lfbw: { enabled: true, primaryUri: tcpPrimary, trusted: true, initialChannelSats: 0 },
});
const source = await create('Network switch source', 'mainnet', sourceServer);
const independent = await create('Earlier separate regtest wallet', 'regtest', config.defaultElectrum);
assert.ok(typeof source.mnemonic === 'string' && source.mnemonic.split(' ').length === 12);
assert.ok(typeof independent.mnemonic === 'string' && independent.mnemonic !== source.mnemonic);

const browser = await chromium.launch({ executablePath: process.env.CHICORY_TEST_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const main = page.getByRole('main');
  const identity = page.locator('.browser-wallet-identity');
  const settings = page.getByRole('navigation', { name: 'Wallet' }).getByRole('button', { name: 'Settings' });
  const radio = (name: string) => page.getByRole('radio', { name, exact: true });
  async function choose(network: string) {
    await settings.click({ timeout: 45_000 });
    await button('Change network or Bitcoin server').click();
    await radio(network).click();
  }
  const calls: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin.origin) return route.abort();
    if (route.request().method() === 'POST') calls.push(url.pathname);
    return route.continue();
  });
  // Set only fixture endpoints. Leave regtest and testnet unconfigured so
  // choosing them really opens the editor used on a fresh installation.
  await page.addInitScript(({ id, sourceServer, tcpPrimary }) => {
    const service = 'com.beignet.wallet.network-profiles';
    const slot = 'chicory:public-preference:' + service;
    if (localStorage.getItem(slot)) return;
    const profiles = Object.fromEntries(['mainnet', 'testnet', 'regtest'].map(network => [network, {
      network, electrum: network === 'mainnet' ? sourceServer : { host: '', port: 50002, tls: true },
      primaryUri: network === 'mainnet' ? tcpPrimary : '', transport: 'native', relayUrl: '', relayToken: '',
    }]));
    localStorage.setItem(slot, JSON.stringify({ username: 'beignet-networks', service,
      password: JSON.stringify({ version: 1, selectedNetwork: 'mainnet', profiles }) }));
    sessionStorage.setItem('chicory:host-selection', JSON.stringify({ walletId: id, locked: false }));
  }, { id: source.record.id, sourceServer, tcpPrimary });
  await page.goto(origin.href);
  await choose('regtest');
  const host = page.getByRole('textbox', { name: 'Default Electrum server', exact: true });
  const port = page.getByRole('textbox', { name: 'Default Electrum port', exact: true });
  const primary = page.getByRole('textbox', { name: 'Default primary node', exact: true });
  const { host: server, port: serverPort } = config.defaultElectrum;
  await host.fill(server + ':' + serverPort + ':t');
  await primary.fill(irohPrimary);
  await expect(host).toHaveValue(server);
  await expect(port).toHaveValue(String(serverPort));
  await expect(page.getByRole('switch', { name: 'Default Electrum TLS' })).not.toBeChecked();
  await button('Use regtest').click();
  await expect(settings).toBeEnabled({ timeout: 45_000 });
  await expect.poll(() => identity.getAttribute('data-wallet')).not.toBe(source.record.id);
  const regId = await identity.getAttribute('data-wallet');
  assert.ok(regId && regId !== independent.record.id, 'Selected a new sibling even with a pre-existing regtest wallet.');
  const reg = await api('/api/wallets/' + regId);
  assert.equal(reg.network, 'regtest');
  assert.equal(reg.familyId, source.record.familyId);
  assert.equal(reg.electrum.host, server);
  assert.equal(reg.electrum.port, serverPort);
  assert.equal(reg.electrum.tls, false);
  assert.equal(reg.lfbw.primaryUri, irohPrimary);
  await expect(button('Save your recovery phrase.')).toHaveCount(0);
  await choose('mainnet');
  await expect(identity).toHaveAttribute('data-wallet', source.record.id);
  await choose('regtest');
  await expect(identity).toHaveAttribute('data-wallet', regId);
  await page.reload();
  await expect(identity).toHaveAttribute('data-wallet', regId);

  // A closed loopback port never starts the target engine. Its Settings must
  // stay reachable and allow leaving that network without retrying a payment
  // or creating another wallet.
  await choose('testnet');
  await host.fill('127.0.0.1:1:t');
  await primary.fill(irohPrimary);
  await button('Use testnet').click();
  const offlineSettings = main.getByRole('button', { name: 'Settings', exact: true });
  await expect(offlineSettings).toBeEnabled({ timeout: 12_000 });
  await offlineSettings.click();
  await button('Switch wallet').click();
  await button(source.record.name + ' · mainnet').click();
  await expect(identity).toHaveAttribute('data-wallet', source.record.id);
  await expect(settings).toBeEnabled();
  // A fresh browser knows only the defaults. The manager's existing sibling
  // and custom servers must still win over its empty regtest preferences.
  const fresh = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  await fresh.goto(origin.href);
  await expect(fresh.locator('.browser-wallet-identity')).toHaveAttribute('data-wallet', source.record.id);
  await fresh.getByRole('navigation', { name: 'Wallet' }).getByRole('button', { name: 'Settings' }).click();
  await fresh.getByRole('button', { name: 'Change network or Bitcoin server', exact: true }).click();
  await fresh.getByRole('radio', { name: 'regtest', exact: true }).click();
  await expect(fresh.locator('.browser-wallet-identity')).toHaveAttribute('data-wallet', regId);
  await expect(fresh.getByRole('button', { name: 'Use regtest' })).toHaveCount(0);
  const retained = await api('/api/wallets/' + regId);
  assert.deepEqual(retained.electrum, reg.electrum);
  assert.equal(retained.lfbw.primaryUri, irohPrimary);
  await fresh.close();

  // Model an upgrade of the independently seeded regtest wallet while its
  // previously saved host cannot be reached. Correct that wallet in place.
  await api('/api/wallets/' + independent.record.id, {
    electrum: { host: '127.0.0.1', port: 1, tls: false },
  }, 'PATCH');
  const cold = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await cold.addInitScript(id => sessionStorage.setItem('chicory:host-selection',
    JSON.stringify({ walletId: id, locked: false })), independent.record.id);
  await cold.goto(origin.href);
  const coldMain = cold.getByRole('main');
  await coldMain.getByRole('button', { name: 'Settings', exact: true }).first().click({ timeout: 12_000 });
  await coldMain.getByRole('button', { name: 'Change network or Bitcoin server', exact: true }).click();
  await cold.getByRole('textbox', { name: 'Default Electrum server', exact: true }).fill(server + ':' + serverPort + ':t');
  await cold.getByRole('button', { name: 'Save network settings', exact: true }).click();
  await expect(coldMain.getByRole('button', { name: 'Send', exact: true }).first()).toBeEnabled({ timeout: 45_000 });
  const repaired = await api('/api/wallets/' + independent.record.id);
  assert.equal(repaired.electrum.host, server);
  assert.equal(repaired.electrum.port, serverPort);
  assert.equal(repaired.lfbw.primaryUri, tcpPrimary);
  await cold.close();

  const records = await api('/api/wallets');
  assert.equal(records.length, 4);
  const third = records.find((rec: { network: string }) => rec.network === 'testnet');
  assert.equal(third.familyId, source.record.familyId);
  for (const id of [source.record.id, regId, third.id]) {
    const { mnemonic } = await api('/api/wallets/' + id + '/recovery-phrase', {});
    assert.ok(mnemonic === source.mnemonic, 'All three network wallets must have the original phrase.');
  }
  const separate = await api('/api/wallets/' + independent.record.id + '/recovery-phrase', {});
  assert.ok(separate.mnemonic === independent.mnemonic, 'Pre-existing unrelated wallet keeps its own phrase.');
  assert.ok(!calls.some(path => path === '/api/wallets' || path.endsWith('/recovery-phrase')),
    'The switch must never create an independent wallet or request the mnemonic from the browser.');
  console.log('All three networks share the source phrase. Direct switches, compact Electrum and iroh settings, fresh-browser selection and offline wallet repair passed.');
} finally {
  await browser.close();
}
