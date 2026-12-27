'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

test('the manager serves the selected browser build and keeps missing API routes out of the SPA', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chicory-web-'));
  const publicDir = path.join(dir, 'site');
  await fs.mkdir(publicDir);
  await fs.writeFile(path.join(publicDir, 'index.html'), '<title>Chicory test build</title>');
  await fs.writeFile(path.join(publicDir, 'app.js'), 'window.chicory = true;');
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    env: {
      ...process.env, PORT: '0', DATA_DIR: path.join(dir, 'data'),
      PUBLIC_DIR: publicDir, BEIGNET_TRUST_ALL: '1', BEIGNET_BIN: '',
      TOR_PROXY_IP: '', TOR_PROXY_PORT: '', TOR_PASSWORD: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      await exited;
      clearTimeout(timer);
    }
    await fs.rm(dir, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Manager did not start: ${output}`)), 5000);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Manager exited ${code}: ${output}`)); });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /chicory manager listening on :(\d+)/.exec(output);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  for (const pathname of ['/', '/activity/payment']) {
    const response = await fetch(origin + pathname);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Chicory test build/);
  }
  const phones = origin + '/api/wallets/missing/phones';
  assert.equal((await fetch(phones)).status, 403);
  assert.equal((await fetch(phones, { headers: { 'X-Chicory-Pairing': '1' } })).status, 404);
  assert.equal((await fetch(phones + '/invite', { method: 'POST', headers: {
    'X-Chicory-Pairing': '1', 'Content-Type': 'application/json', Origin: 'https://other.invalid',
  }, body: '{}' })).status, 403);
  assert.equal((await fetch(phones + '/invite', { method: 'POST', headers: {
    'X-Chicory-Pairing': '1', Origin: origin, 'Content-Type': 'text/plain',
  }, body: '{}' })).status, 403);
  const settings = origin + '/api/receipt-settings';
  const headers = { 'X-Chicory-Pairing': '1', 'Content-Type': 'application/json' };
  const enable = { enabled: true, origins: ['https://push.example.org'] };
  const put = { method: 'PUT', body: JSON.stringify(enable) };
  assert.equal((await fetch(settings)).status, 403);
  assert.equal((await fetch(settings, { ...put, headers: { ...headers, Origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await fetch(settings, { ...put, headers: { ...headers, 'Content-Type': 'text/plain' } })).status, 403);
  const invalidSettings = await fetch(settings, { ...put, headers, body: JSON.stringify({ enabled: true, origins: [] }) });
  assert.equal(invalidSettings.status, 400);
  assert.equal((await invalidSettings.json()).error.code, 'INVALID_RECEIPT_SETTINGS');
  assert.deepEqual(await (await fetch(settings, { ...put, headers })).json(), { ok: true, result: enable });
  const saved = await fetch(settings, { headers });
  assert.equal(saved.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await saved.json(), { ok: true, result: enable });
  const amountFormat = origin + '/api/amount-format';
  const saveFormat = body => fetch(amountFormat, { method: 'PUT', headers, body: JSON.stringify(body) });
  assert.equal((await fetch(amountFormat)).status, 403);
  assert.equal((await fetch(amountFormat, { ...put, headers: { ...headers, Origin: 'https://other.invalid' } })).status, 403);
  assert.deepEqual(await (await fetch(amountFormat, { headers })).json(), { ok: true, result: { format: null } });
  for (const body of [{}, { format: 'EUR' }, { format: 'btc', onlyIfUnset: 'false' }])
    assert.equal((await saveFormat(body)).status, 400);
  assert.deepEqual(await (await saveFormat({ format: 'sats', onlyIfUnset: true })).json(),
    { ok: true, result: { format: 'sats' } });
  const chosen = { ok: true, result: { format: 'btc' } };
  assert.deepEqual(await (await saveFormat({ format: 'btc' })).json(), chosen);
  assert.deepEqual(await (await saveFormat({ format: 'symbol', onlyIfUnset: true })).json(), chosen);
  assert.deepEqual(await (await fetch(amountFormat, { headers })).json(), chosen);
  const file = path.join(dir, 'data', 'amount-format.json');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { format: 'btc' });
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await fs.writeFile(file, '{');
  assert.equal((await fetch(amountFormat, { headers })).status, 503);
  assert.equal((await saveFormat({ format: 'symbol', onlyIfUnset: true })).status, 503);
  assert.deepEqual(await (await saveFormat({ format: 'btc' })).json(), chosen);
  const switchWallet = origin + '/api/wallets/missing/network-wallet';
  const switchRequest = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
  assert.equal((await fetch(switchWallet, switchRequest)).status, 403);
  const switchHeaders = { ...switchRequest.headers, 'x-chicory-related-wallet': '1' };
  assert.equal((await fetch(switchWallet, { ...switchRequest, headers: { ...switchHeaders, Origin: 'https://other.invalid' } })).status, 403);
  const missing = await fetch(switchWallet, { ...switchRequest, headers: switchHeaders });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'NOT_FOUND');
  const remove = headers => fetch(origin + '/api/wallets/missing', { method: 'DELETE', headers, body: '{}' });
  const removeHeaders = { 'Content-Type': 'application/json', 'X-Chicory-Remove-Wallet': '1' };
  assert.equal((await remove({ 'Content-Type': 'application/json' })).status, 403);
  assert.equal((await remove({ ...removeHeaders, Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await remove(removeHeaders)).status, 404);
  const asset = await fetch(origin + '/app.js');
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /window.chicory/);
  const health = await fetch(origin + '/api/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  for (const pathname of ['/api/not-a-route', '/wallets/not-a-wallet/api/balance']) {
    const response = await fetch(origin + pathname);
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /Chicory test build/);
  }
});

test('the strict pairing guard keeps its source restriction even when the legacy manager override is on', async () => {
  const { createAccessGuard } = require('./access-control');
  const saved = process.env.BEIGNET_TRUST_ALL;
  process.env.BEIGNET_TRUST_ALL = '1';
  try {
    const restricted = createAccessGuard({ allowTrustAll: false, lookup: async () => [], gateways: () => new Set() });
    await restricted.ready;
    const status = await new Promise(resolve => restricted.strict(
      { method: 'GET', url: '/api/wallets/w/phones', socket: { remoteAddress: '192.0.2.15' } },
      { status(code) { return { json() { resolve(code); } }; } }, () => resolve(200)));
    assert.equal(status, 403);
  } finally {
    if (saved === undefined) delete process.env.BEIGNET_TRUST_ALL;
    else process.env.BEIGNET_TRUST_ALL = saved;
  }
});
