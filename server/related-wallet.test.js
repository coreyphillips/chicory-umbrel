'use strict';

/**
 * Run with: npm test (from server/).
 *
 * A wallet on another network can reuse the recovery phrase of a wallet it
 * names, inside the local service, so the phrase never passes through the
 * page. The reference must match, the network must differ, and a source that
 * is missing or unreadable stops creation rather than making a new phrase
 * on this host.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-related-'));
process.env.DATA_DIR = DATA_DIR;
const { WalletManager } = require('./wallet-manager');

const ELECTRUM = { host: '127.0.0.1', port: 60401, tls: false };
test.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

function box() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const manager = new WalletManager();
  manager.settings.load();
  manager.registry.load();
  manager._refuseWrongChain = async () => {};
  manager.startWallet = async () => {};
  manager._portsFree = async () => true;
  manager._log = () => {};
  return manager;
}
const phraseOf = (manager, id) => fs.readFileSync(manager.paths(id).mnemonicFile, 'utf8').trim();
const create = (manager, options) => manager.createWallet({ name: 'Wallet', electrum: ELECTRUM, onchainOnly: true, ...options });
function noPhrase(code, ...phrases) {
  return (error) => {
    assert.equal(error.code, code);
    for (const phrase of phrases) {
      assert.equal(error.message.includes(phrase.split(' ')[0] + ' ' + phrase.split(' ')[1]), false);
      assert.equal(JSON.stringify(error).includes(phrase), false);
    }
    return true;
  };
}

test('a related wallet on another network reuses the named wallet\'s phrase and joins its family', async () => {
  const manager = box();
  const { record: source, mnemonic } = await create(manager, { name: 'Everyday', network: 'regtest' });
  const related = await create(manager, { name: 'Everyday testnet', network: 'testnet', seedFrom: { walletId: source.id, network: 'regtest' } });
  assert.equal(related.mnemonic, undefined, 'the phrase is not sent back: there is nothing new to save');
  assert.deepEqual(related.seedFrom, { walletId: source.id, name: 'Everyday', network: 'regtest' });
  assert.equal(phraseOf(manager, related.record.id), mnemonic);
  assert.equal(related.record.familyId, source.familyId);
  assert.equal(source.familyId, source.id, 'a wallet made with its own phrase starts its own family');
  assert.equal(phraseOf(manager, source.id), mnemonic, 'the source is left as it was');
  assert.equal(manager.registry.get(source.id).network, 'regtest', 'no existing record is retagged');

  const separate = await create(manager, { name: 'Separate', network: 'testnet' });
  assert.notEqual(phraseOf(manager, separate.record.id), mnemonic, 'an explicitly separate wallet has its own phrase');
  assert.notEqual(separate.record.familyId, source.familyId);
});

test('a missing, mismatched or same-network source stops creation and makes no phrase', async () => {
  const manager = box();
  const { record: source, mnemonic } = await create(manager, { name: 'Everyday', network: 'regtest' });
  const count = () => manager.registry.list().length;
  await assert.rejects(create(manager, { network: 'testnet', seedFrom: { walletId: 'not-here', network: 'regtest' } }), noPhrase('SEED_SOURCE_MISSING', mnemonic));
  await assert.rejects(create(manager, { network: 'testnet', seedFrom: { walletId: source.id, network: 'mainnet' } }), noPhrase('SEED_SOURCE_MISMATCH', mnemonic));
  // Once a wallet has started, its node id binds the reference too.
  manager.registry.upsert({ ...manager.registry.get(source.id), nodeId: '03' + 'b'.repeat(64) });
  await assert.rejects(create(manager, { network: 'testnet', seedFrom: { walletId: source.id, network: 'regtest', nodeId: '02' + 'a'.repeat(64) } }), noPhrase('SEED_SOURCE_MISMATCH', mnemonic));
  await assert.rejects(create(manager, { network: 'regtest', seedFrom: { walletId: source.id, network: 'regtest' } }), noPhrase('SEED_SOURCE_SAME_NETWORK', mnemonic));
  await assert.rejects(create(manager, { network: 'testnet', seedFrom: 'everyday' }), { code: 'BAD_SEED_SOURCE' });
  assert.equal(count(), 1, 'nothing was created');
});

test('an unreadable source phrase stops creation rather than making a replacement seed', async () => {
  const manager = box();
  const { record: source } = await create(manager, { name: 'Everyday', network: 'regtest' });
  fs.writeFileSync(manager.paths(source.id).mnemonicFile, 'not a valid recovery phrase at all');
  await assert.rejects(create(manager, { network: 'testnet', seedFrom: { walletId: source.id, network: 'regtest' } }), { code: 'SEED_SOURCE_UNREADABLE' });
  fs.rmSync(manager.paths(source.id).mnemonicFile);
  await assert.rejects(create(manager, { network: 'testnet', seedFrom: { walletId: source.id, network: 'regtest' } }), { code: 'SEED_SOURCE_UNREADABLE' });
  assert.equal(manager.registry.list().length, 1);
});

test('a family gets one wallet per network: a second related wallet on that network is refused', async () => {
  const manager = box();
  const { record: source, mnemonic } = await create(manager, { name: 'Everyday', network: 'regtest' });
  await create(manager, { network: 'testnet', seedFrom: { walletId: source.id, network: 'regtest' } });
  await assert.rejects(create(manager, { network: 'testnet', seedFrom: { walletId: source.id, network: 'regtest' } }), noPhrase('WALLET_ALREADY_EXISTS', mnemonic));
  assert.equal(manager.registry.list().length, 2);
});

test('concurrent related creates on one network produce exactly one wallet with the phrase', async () => {
  const manager = box();
  const { record: source } = await create(manager, { name: 'Everyday', network: 'regtest' });
  const results = await Promise.allSettled([1, 2, 3].map(() => create(manager, { network: 'testnet', seedFrom: { walletId: source.id, network: 'regtest' } })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(manager.registry.list().filter(rec => rec.network === 'testnet').length, 1);
});

const primary = '03' + '25'.repeat(32) + '@iroh:' + '13'.repeat(32) + '?relay=https%3A%2F%2Frelay.example.%2F';
const regtest = { network: 'regtest', electrum: { host: 'regtest.local', port: 60401, tls: false }, primaryUri: primary };
function switchable() {
  const manager = box();
  manager.engineVersion = '0.47.12';
  manager.lfbwSupported = true;
  manager.irohModuleSupported = true;
  manager.irohSupported = true;
  return manager;
}

test('switching provisions one wallet per seed and chain, preserves unrelated wallets, and returns no phrase', async () => {
  const manager = switchable();
  const { record: unrelated, mnemonic: otherPhrase } = await create(manager, { network: 'regtest' });
  const { record: main, mnemonic } = await create(manager, { network: 'mainnet', wordCount: 24 });
  manager.startWallet = async () => assert.fail('the network picker must receive its selection before the daemon starts');
  const [one, two] = await Promise.all([manager.networkWallet(main.id, regtest), manager.networkWallet(main.id, regtest)]);
  assert.deepEqual(one, two);
  const selected = one.record.id;
  assert.notEqual(selected, unrelated.id);
  assert.deepEqual(Object.keys(one), ['record']);
  assert.ok(!JSON.stringify(one).includes(mnemonic));
  assert.ok(phraseOf(manager, selected) === mnemonic);
  assert.ok(phraseOf(manager, unrelated.id) === otherPhrase);
  assert.equal(one.record.familyId, main.familyId);
  assert.equal(one.record.firstOpenBackupPending, false);
  const rec = manager.registry.get(selected);
  assert.equal(rec.electrum.host, regtest.electrum.host);
  assert.equal(rec.lfbw.primaryUri, primary);
  assert.equal(rec.recovery.mode, 'peer-storage');
  assert.equal(rec.running, false);
  const returned = await manager.networkWallet(main.id, { ...regtest, primaryUri: '02' + '33'.repeat(32) + '@localhost:9735' });
  assert.equal(returned.record.id, selected);
  assert.equal(manager.registry.get(selected).lfbw.primaryUri, primary);
  const reopened = new WalletManager();
  reopened.registry.load();
  const back = await reopened.networkWallet(selected, { network: 'mainnet', electrum: ELECTRUM });
  assert.equal(back.record.id, main.id);
  const third = await manager.networkWallet(selected, { ...regtest, network: 'testnet' });
  assert.ok(phraseOf(manager, third.record.id) === mnemonic);
  assert.equal(manager.registry.list().length, 4);
});

test('switching finds a legacy import by its actual phrase and keeps its primaries and certificate policy', async () => {
  const manager = switchable();
  const { record: main, mnemonic } = await create(manager, { network: 'mainnet' });
  const { record: imported } = await manager.importWallet({ mnemonic, network: 'regtest', electrum: regtest.electrum, onchainOnly: true });
  const rec = manager.registry.get(imported.id);
  delete rec.familyId;
  rec.electrum = { ...regtest.electrum, tls: true, tlsVerify: true, tlsFingerprints: ['ab'.repeat(32)] };
  manager.registry.upsert(rec);
  const same = await manager.networkWallet(main.id, { ...regtest, electrum: { ...regtest.electrum, tls: true } });
  assert.equal(same.record.id, imported.id);
  assert.equal(same.record.electrum.tlsVerify, true);
  assert.equal(rec.lfbw, null);
  const changed = await manager.networkWallet(main.id, { ...regtest, primaryUri: '', electrum: ELECTRUM });
  assert.equal(changed.record.electrum.host, ELECTRUM.host);
  assert.equal(changed.record.id, imported.id);
  assert.equal(rec.lfbw, null);
  rec.restoreHold = true;
  await assert.rejects(manager.networkWallet(main.id, regtest), { code: 'RESTORED_WALLET_STOPPED' });
  assert.equal(manager.registry.list().length, 2);
});

test('a failed or interrupted switch leaves the source and unrelated wallets untouched', async () => {
  const manager = switchable();
  const { record: main } = await create(manager, { network: 'mainnet' });
  await assert.rejects(manager.networkWallet(main.id, { ...regtest, primaryUri: ' ' }), { code: 'PRIMARY_REQUIRED' });
  manager._refuseWrongChain = async () => { throw Object.assign(new Error('wrong chain'), { code: 'ELECTRUM_WRONG_CHAIN' }); };
  await assert.rejects(manager.networkWallet(main.id, regtest), { code: 'ELECTRUM_WRONG_CHAIN' });
  let release;
  manager._refuseWrongChain = () => new Promise(resolve => { release = resolve; });
  const switching = manager.networkWallet(main.id, regtest);
  manager.registry.remove(main.id);
  release();
  await assert.rejects(switching, { code: 'SEED_SOURCE_MISSING' });
  assert.deepEqual(fs.readdirSync(path.join(DATA_DIR, 'wallets')), [main.id]);
});

test('two browser switches changing one server share the restart, and a deleted target stays deleted', async () => {
  const manager = switchable();
  const { record: main } = await create(manager, { network: 'mainnet' });
  const { record: target } = await manager.networkWallet(main.id, regtest);
  const next = { ...regtest, electrum: { ...ELECTRUM, host: 'alternate.local' } };
  let probes = 0;
  let release;
  manager._refuseWrongChain = () => new Promise(resolve => { probes++; release = resolve; });
  const one = manager.networkWallet(main.id, next);
  const two = manager.networkWallet(main.id, next);
  assert.equal(probes, 1);
  release();
  const [first, second] = await Promise.all([one, two]);
  assert.equal(first.record.id, second.record.id);
  assert.equal(probes, 1);
  const pending = manager.networkWallet(main.id, regtest);
  manager.registry.remove(target.id);
  release();
  await assert.rejects(pending, { code: 'NOT_FOUND' });
  assert.equal(manager.registry.get(target.id), undefined);
});

test('a quick switch from another browser preserves existing servers and needs a profile only for new targets', async () => {
  const manager = switchable();
  const { record: main } = await create(manager, { network: 'mainnet' });
  const quick = { network: 'regtest', electrum: { ...ELECTRUM, host: '' }, editServers: false };
  await assert.rejects(manager.networkWallet(main.id, quick), { code: 'BAD_ELECTRUM' });
  await assert.rejects(manager.networkWallet(main.id, { ...quick, electrum: regtest.electrum }), { code: 'PRIMARY_REQUIRED' });

  // Two browser profiles race to open one target. The first that creates it
  // configures the server, and the second opens it with that configuration.
  const [first, second] = await Promise.all([
    manager.networkWallet(main.id, { ...regtest, editServers: false }),
    manager.networkWallet(main.id, { ...regtest, electrum: ELECTRUM, editServers: false }),
  ]);
  for (const result of [first, second, await manager.networkWallet(main.id, quick)]) {
    assert.equal(result.record.id, first.record.id);
    assert.equal(result.record.electrum.host, regtest.electrum.host);
  }
  const back = await manager.networkWallet(first.record.id, { network: 'mainnet', editServers: false });
  assert.equal(back.record.id, main.id);
  assert.equal(back.record.electrum.host, ELECTRUM.host);
  const edited = await manager.networkWallet(main.id, { ...regtest, electrum: ELECTRUM, editServers: true });
  assert.equal(edited.record.electrum.host, ELECTRUM.host);
});
