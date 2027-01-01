'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { payments, networks } = require('bitcoinjs-lib');

async function fixture(t, version) {
  const patch = await import('../scripts/apply-engine-patches.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-engine-patch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'dist/cli'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'beignet', version: version ?? patch.ENGINE_VERSION }));
  fs.writeFileSync(path.join(dir, 'dist/cli/beignet-node.js'), patch.ORIGINAL_METHOD + '\n' + patch.ORIGINAL_ZERO_RESERVE);
  fs.writeFileSync(path.join(dir, 'dist/cli/daemon.js'), 'const address = await node.getNewAddress();\nreturn success({ address });\nreturn success({ address, bip21: uri.value });');
  fs.appendFileSync(path.join(dir, 'dist/cli/daemon.js'), '\n' + patch.RECEIVED_ROUTE + '\n' + patch.FUNDING_SEND);
  fs.writeFileSync(path.join(dir, 'dist/cli/routes.js'), patch.RECEIVED_SCOPE);
  const { nodeEdits, headerEdits } = await import('../scripts/engine-startup.mjs');
  const startup = nodeEdits.map(([before]) => before).join('\n');
  const file = path.join(dir, 'dist/cli/beignet-node.js');
  fs.appendFileSync(file, '\n' + startup);
  fs.mkdirSync(path.join(dir, 'dist/lightning/chain'), { recursive: true });
  const backend = path.join(dir, 'dist/lightning/chain/electrum-backend.js');
  fs.writeFileSync(backend, headerEdits.map(([before]) => before).join('\n'));
  return { dir, patch, startup, file, backend, original: fs.readFileSync(file, 'utf8') };
}

test('a changed header retry leaves the node and daemon untouched', async t => {
  const { dir, patch, file, backend, original } = await fixture(t);
  const daemon = path.join(dir, 'dist/cli/daemon.js');
  const routes = fs.readFileSync(daemon, 'utf8');
  fs.writeFileSync(backend, fs.readFileSync(backend, 'utf8').replace('subscribeToHeaders(retry)', 'retry'));
  assert.throws(() => patch.patchEngine(dir), /startup patch. No files were changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(fs.readFileSync(daemon, 'utf8'), routes);
});
test('the engine patch is version-checked, shape-checked and idempotent', async t => {
  const { dir, patch } = await fixture(t);
  assert.equal(patch.patchEngine(dir).changed, true);
  assert.match(fs.readFileSync(path.join(dir, 'dist/cli/daemon.js'), 'utf8'), /fresh: true/);
  const first = fs.readFileSync(path.join(dir, 'dist/cli/beignet-node.js'), 'utf8');
  assert.equal(patch.patchEngine(dir).changed, false);
  assert.equal(fs.readFileSync(path.join(dir, 'dist/cli/beignet-node.js'), 'utf8'), first);
  for (const version of ['0.46.2', `${patch.ENGINE_VERSION}0`, `${patch.ENGINE_VERSION}-rc.1`]) {
    const other = await fixture(t, version);
    assert.throws(() => patch.patchEngine(other.dir), /exactly Beignet/);
    assert.equal(fs.readFileSync(other.file, 'utf8'), other.original);
  }
  const changed = await fixture(t);
  fs.writeFileSync(path.join(changed.dir, 'dist/cli/daemon.js'), 'changed source');
  assert.throws(() => patch.patchEngine(changed.dir), /No files were changed/);
  assert.equal(fs.readFileSync(changed.file, 'utf8'), changed.original);
  const source = await fixture(t); fs.mkdirSync(path.join(source.dir, '.git'));
  assert.throws(() => patch.patchEngine(source.dir), /source checkout/);
});
test('fresh addresses advance durably and wait for their exact subscription before acknowledgement', async () => {
  const { FRESH_METHOD } = await import('../scripts/apply-engine-patches.mjs');
  class WalletError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const Node = vm.runInNewContext(`(class Node {${FRESH_METHOD}})`, { require, errors_1: { BeignetError: WalletError } });
  const node = new Node();
  const current = payments.p2wpkh({ hash: Buffer.alloc(20, 1), network: networks.regtest }).address;
  const fresh = payments.p2wpkh({ hash: Buffer.alloc(20, 2), network: networks.regtest }).address;
  const calls = []; let release;
  const subscription = new Promise(resolve => { release = resolve; });
  node.wallet = {
    fetchNextAvailableAddress: async () => ({ isErr: () => false, value: { addressIndex: { address: current } } }),
    generateNewReceiveAddress: async () => { calls.push('persisted'); return { isErr: () => false, value: { address: fresh } }; },
    electrum: { subscribeToAddresses: async value => { calls.push(value); return subscription; } },
  };
  node.getBitcoinNetwork = () => networks.regtest;
  let acknowledged = false;
  const pending = node.getFreshReceiveAddress().then(value => { acknowledged = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0], 'persisted'); assert.equal(calls[1].scriptHashes[0].length, 64); assert.equal(acknowledged, false);
  release({ isErr: () => false });
  assert.equal(await pending, fresh);
  // While a payment arrives, the wallet can give the address that it has just named. That is no limit yet.
  let asked = 0;
  const named = (times) => async () => ({ isErr: () => false, value: { address: ++asked > times ? fresh : current } });
  for (const times of [1, 2]) {
    asked = 0;
    node.wallet.generateNewReceiveAddress = named(times);
    assert.equal(await node.getFreshReceiveAddress(), fresh);
    assert.equal(asked, times + 1);
  }
  asked = 0;
  node.wallet.generateNewReceiveAddress = named(Infinity);
  const watched = calls.length;
  await assert.rejects(node.getFreshReceiveAddress(), { code: 'RECEIVE_ADDRESS_LIMIT' });
  assert.deepEqual([asked, calls.length], [3, watched]);
  // What does not answer at all is not asked again.
  asked = 0;
  node.wallet.generateNewReceiveAddress = async () => { asked += 1; return { isErr: () => true, error: { message: 'gone' } }; };
  await assert.rejects(node.getFreshReceiveAddress(), { code: 'ADDRESS_FAILED', message: 'gone' });
  assert.equal(asked, 1);
});

test('the daemon guards direct funding before it starts and returns only public sender-record fields', async () => {
  const { INVOICE_GUARD, SENT_ROUTE } = await import('../scripts/apply-engine-patches.mjs');
  const record = { requestId: 'id', offerId: 'offer', status: 'SIGNED_PENDING', fundingTxid: 'tx',
    witness: ['private'], receiptPreimage: 'secret', offerBody: 'signed', spentTxid: 'input' };
  const node = { listDirectFundingPayments: () => [record] };
  const handlers = vm.runInNewContext(`({ ${SENT_ROUTE} })`, { node, success: data => data });
  assert.deepEqual(JSON.parse(JSON.stringify(handlers['GET /direct-funding/sent']())), [{
    requestId: 'id', offerId: 'offer', status: 'SIGNED_PENDING', fundingTxid: 'tx',
  }]);
  const admit = vm.runInNewContext(`(body => { ${INVOICE_GUARD} return 'admitted'; })`, { node, failure: code => code });
  for (const outcome of ['live', 'settled', 'gone']) {
    node.paymentOutcome = hash => { assert.equal(hash, 'invoice'); return outcome; };
    assert.equal(admit({ paymentHash: 'invoice' }), outcome === 'gone' ? 'admitted' : 'DUPLICATE_PAYMENT');
  }
  assert.equal(admit({}), 'admitted');
});

test('an Umbrel wallet accepts its primary reserve waiver and a primary keeps its role', async t => {
  const { dir, patch } = await fixture(t);
  assert.equal(patch.patchEngine(dir).changed, true);
  const node = fs.readFileSync(path.join(dir, 'dist/cli/beignet-node.js'), 'utf8');
  assert.equal(node.includes(patch.ORIGINAL_ZERO_RESERVE), false);
  assert.equal(node.split(patch.WALLET_ZERO_RESERVE).length, 2);
  const policy = opts => vm.runInNewContext(`({${patch.WALLET_ZERO_RESERVE}})`, { opts }).zeroReserve;
  assert.deepEqual({ ...policy({}) }, { role: 'wallet', advertise: true, waiveClientReserve: false });
  assert.deepEqual({ ...policy({ waiveClientReserve: false, jitReceive: { enabled: false } }) }, { role: 'wallet', advertise: true, waiveClientReserve: false });
  assert.deepEqual({ ...policy({ waiveClientReserve: true }) }, { role: 'primary', advertise: true, waiveClientReserve: true });
  assert.deepEqual({ ...policy({ jitReceive: { enabled: true } }) }, { role: 'primary', advertise: false, waiveClientReserve: false });
});

test('a wallet with asset conversion keeps the engine reserve setting', async t => {
  const { dir, patch } = await fixture(t);
  patch.patchEngine(dir);
  const node = fs.readFileSync(path.join(dir, 'dist/cli/beignet-node.js'), 'utf8');
  const start = node.indexOf(patch.WALLET_ZERO_RESERVE);
  const read = (text, opts) => ({ ...vm.runInNewContext(`({${text}})`, { opts }).zeroReserve });
  const patched = opts => read(node.slice(start, start + patch.WALLET_ZERO_RESERVE.length), opts);
  const engine = opts => read(patch.ORIGINAL_ZERO_RESERVE, opts);
  assert.deepEqual(patched({ assetConversion: true }), { role: 'primary', advertise: false, waiveClientReserve: false });
  for (const provider of [{}, { jitReceive: { enabled: true } }, { waiveClientReserve: true }, { waiveClientReserve: true, jitReceive: { enabled: true } }]) {
    assert.deepEqual(patched({ ...provider, assetConversion: true }), engine({ ...provider, assetConversion: true }));
  }
  for (const assetConversion of [undefined, false]) {
    assert.deepEqual(patched({ assetConversion }), { role: 'wallet', advertise: true, waiveClientReserve: false });
  }
});

test('an engine patched by the previous release gains only the wallet reserve policy', async t => {
  const { dir, patch, file } = await fixture(t);
  patch.patchEngine(dir);
  const expected = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, expected.replace(patch.WALLET_ZERO_RESERVE, patch.ORIGINAL_ZERO_RESERVE));
  assert.equal(patch.patchEngine(dir).changed, true);
  assert.equal(fs.readFileSync(file, 'utf8'), expected);
  assert.equal(patch.patchEngine(dir).changed, false);
});

test('an engine with the address patch of an earlier release is refused, since both methods would stand in it', async t => {
  const { dir, patch, file } = await fixture(t);
  patch.patchEngine(dir);
  const older = fs.readFileSync(file, 'utf8').replace('fresh-address-v2', 'fresh-address-v1');
  fs.writeFileSync(file, older);
  assert.throws(() => patch.patchEngine(dir), /Install it again first\. No files were changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), older);
});

test('unknown or partially patched reserve policies fail before any file is written', async t => {
  const { dir, patch, file, backend, original } = await fixture(t);
  const header = fs.readFileSync(backend, 'utf8');
  for (const policy of [
    "zeroReserve: { role: 'primary' },",
    patch.WALLET_ZERO_RESERVE.replace("role: 'wallet'", "role: 'primary'"),
    patch.WALLET_ZERO_RESERVE + '\n' + patch.ORIGINAL_ZERO_RESERVE,
  ]) {
    const changed = original.replace(patch.ORIGINAL_ZERO_RESERVE, policy);
    fs.writeFileSync(file, changed);
    assert.throws(() => patch.patchEngine(dir), /No files were changed/);
    assert.equal(fs.readFileSync(file, 'utf8'), changed);
    assert.equal(fs.readFileSync(backend, 'utf8'), header);
  }
});

test('the engine is one version wherever it is named, and installs from npm on both Linux architectures', async () => {
  const { ENGINE_VERSION } = await import('../scripts/apply-engine-patches.mjs');
  const read = file => JSON.parse(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
  const { '': root, ...packages } = read('engine/package-lock.json').packages;
  for (const [file, version] of [
    ['engine/package.json', read('engine/package.json').dependencies.beignet],
    ['engine/package-lock.json', root.dependencies.beignet],
    ['engine/package-lock.json, its beignet row', packages['node_modules/beignet'].version],
    ['sources.json', read('sources.json').engineVersion],
  ]) assert.equal(version, ENGINE_VERSION, `${file} names Beignet ${version}, scripts/apply-engine-patches.mjs ${ENGINE_VERSION}`);
  // The asset module is two packages of one release.
  const { doberge, '@doberge/beignet': adapter } = read('engine/package.json').dependencies;
  assert.equal(adapter, doberge, `engine/package.json names doberge ${doberge} and @doberge/beignet ${adapter}`);
  for (const name of ['doberge', '@doberge/beignet'])
    assert.equal(packages['node_modules/' + name].version, doberge, `engine/package-lock.json, its ${name} row`);
  for (const [name, { resolved, integrity }] of Object.entries(packages)) {
    assert.match(resolved, /^https:\/\/registry\.npmjs\.org\//, name);
    assert.match(integrity, /^sha512-/, name);
  }
  for (const arch of ['x64', 'arm64']) assert.ok(packages[`node_modules/@number0/iroh-linux-${arch}-gnu`], arch);
});
