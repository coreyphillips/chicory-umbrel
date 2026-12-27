'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bip39 = require('bip39');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-first-open-'));
process.env.DATA_DIR = root;
const { WalletManager } = require('./wallet-manager');
const profile = {
	network: 'regtest',
	electrum: { host: '127.0.0.1', port: 60401, tls: false },
	primaryUri: '02' + '11'.repeat(32) + '@127.0.0.1:9735'
};
const skipped = { walletId: null, backupPending: false };

test.beforeEach(() => {
	for (const entry of fs.readdirSync(root)) fs.rmSync(path.join(root, entry), { recursive: true });
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function manager() {
	const m = new WalletManager();
	m.settings.load();
	m.registry.load();
	m.engineVersion = '0.47.11';
	m.lfbwSupported = true;
	m._refuseWrongChain = async () => {};
	m.startWallet = async () => {};
	return m;
}

test('concurrent first opens share one wallet identity and never return its secrets', async () => {
	const m = manager();
	let release;
	let probes = 0;
	let starts = 0;
	m._refuseWrongChain = () => {
		probes++;
		return new Promise(resolve => { release = resolve; });
	};
	m.startWallet = async () => { starts++; };
	const first = m.ensureFirstWallet(profile);
	const second = m.ensureFirstWallet({ ...profile, network: 'mainnet' });
	assert.equal(probes, 1);
	release();
	const [a, b] = await Promise.all([first, second]);
	assert.deepEqual(a, { walletId: m.registry.list()[0].id, backupPending: true });
	assert.deepEqual(b, a);
	assert.equal(starts, 1);
	assert.equal(m.list()[0].firstOpenBackupPending, true);
	assert.deepEqual(fs.readdirSync(path.join(root, 'wallets')), [a.walletId]);
	const rec = m.registry.get(a.walletId);
	assert.equal(rec.network, profile.network);
	assert.equal(rec.electrum.host, profile.electrum.host);
	assert.equal(rec.recovery.mode, 'peer-storage');
	assert.equal(rec.lfbw.primaryUri, profile.primaryUri);
	assert.equal(rec.lfbw.trusted, true);
	assert.equal(rec.lfbw.initialChannelSats, 0);
	const phrase = fs.readFileSync(m.paths(a.walletId).mnemonicFile, 'utf8');
	assert.equal(phrase.split(' ').length, 12);
	assert.ok(bip39.validateMnemonic(phrase));
	assert.ok(!fs.readFileSync(m.registry.file, 'utf8').includes(phrase));
	assert.deepEqual(await manager().ensureFirstWallet(profile), a, 'reopening after a lost response recovers the pending backup');
	m.acknowledgeFirstWalletBackup(a.walletId);
	m.acknowledgeFirstWalletBackup(a.walletId);
	m.registry.upsert(rec); // A daemon callback that already held this record.
	assert.equal(manager().firstWalletBackupPendingId(), null);
	assert.equal(manager().list()[0].firstOpenBackupPending, false);
	assert.deepEqual(await m.ensureFirstWallet(profile), skipped);
	assert.equal(starts, 1);
});

test('manual wallets default to 12 words and existing 24-word phrases restore intact', async () => {
	const m = manager();
	const input = { name: 'Original', network: profile.network, electrum: profile.electrum, onchainOnly: true };
	const ordinary = await m.createWallet(input);
	assert.equal(ordinary.mnemonic.split(' ').length, 12);
	assert.ok(bip39.validateMnemonic(ordinary.mnemonic));
	const longer = await m.createWallet({ ...input, wordCount: 24 });
	assert.equal(longer.mnemonic.split(' ').length, 24);
	assert.ok(bip39.validateMnemonic(longer.mnemonic));
	const restored = await m.importWallet({ ...input, network: 'testnet', mnemonic: longer.mnemonic });
	assert.ok(m.recoveryPhrase(restored.record.id).mnemonic === longer.mnemonic);
});

test('registered, held or deliberately removed wallets are never provisioned on open', async () => {
	const m = manager();
	m.startWallet = async () => assert.fail('never start an existing wallet on first-open');
	const existing = { id: 'other', network: 'testnet', running: false };
	m.registry.upsert(existing);
	assert.deepEqual(await m.ensureFirstWallet(profile), skipped);
	m.registry.upsert({ ...existing, restoreHold: true, firstOpenBackupPending: true });
	assert.equal(m.list()[0].firstOpenBackupPending, false);
	assert.deepEqual(await m.ensureFirstWallet(profile), skipped);
	m.registry.remove(existing.id);
	assert.deepEqual(await manager().ensureFirstWallet(profile), skipped);
});

test('a wallet restored while the Electrum probe runs wins and stays held', async () => {
	const m = manager();
	let release;
	m._refuseWrongChain = () => new Promise(resolve => { release = resolve; });
	m.startWallet = async () => assert.fail('the restore hold must survive');
	const pending = m.ensureFirstWallet(profile);
	const held = { id: 'restored', network: 'regtest', running: false, restoreHold: true };
	m.registry.upsert(held);
	release();
	assert.deepEqual(await pending, skipped);
	assert.deepEqual(m.registry.list(), [held]);
	assert.equal(fs.existsSync(path.join(root, 'wallets')), false);
});

test('an explicit wallet creation takes priority while both probes are pending', async () => {
	const m = manager();
	const probes = [];
	m._refuseWrongChain = () => new Promise(resolve => probes.push(resolve));
	const first = m.ensureFirstWallet(profile);
	const manual = m.createWallet({ name: 'Chosen', network: profile.network, electrum: profile.electrum, onchainOnly: true });
	probes[0]();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(m.registry.list(), []);
	probes[1]();
	const { record } = await manual;
	assert.deepEqual(await first, skipped);
	assert.deepEqual(fs.readdirSync(path.join(root, 'wallets')), [record.id]);
});

test('a missing registry with wallet files or a registry recovery copy fails closed', async () => {
	const m = manager();
	const files = path.join(root, 'wallets', 'retained');
	fs.mkdirSync(files, { recursive: true });
	await assert.rejects(m.ensureFirstWallet(profile), { code: 'FIRST_WALLET_UNAVAILABLE' });
	assert.deepEqual(fs.readdirSync(path.dirname(files)), ['retained']);
	fs.rmdirSync(files);
	fs.writeFileSync(m.registry.file + '.tmp', 'interrupted write');
	await assert.rejects(m.ensureFirstWallet(profile), { code: 'FIRST_WALLET_UNAVAILABLE' });
	assert.equal(fs.existsSync(m.registry.file), false);
});

test('unreadable manager files prevent a first wallet', async () => {
	const m = manager();
	for (const file of [m.settings, m.registry]) {
		file.loadError = { message: 'unreadable' };
		await assert.rejects(m.ensureFirstWallet(profile), { code: 'FIRST_WALLET_UNAVAILABLE' });
		file.loadError = null;
	}
	assert.deepEqual(fs.readdirSync(root), []);
});

test('a failed probe can be retried and a failed daemon start preserves the committed identity', async () => {
	const m = manager();
	m._refuseWrongChain = async () => { throw new Error('wrong chain'); };
	await assert.rejects(m.ensureFirstWallet(profile), /wrong chain/);
	assert.deepEqual(fs.readdirSync(root), []);
	m._refuseWrongChain = async () => {};
	m.startWallet = async () => { throw new Error('daemon unavailable'); };
	await assert.rejects(m.ensureFirstWallet(profile), /daemon unavailable/);
	const [rec] = m.registry.list();
	assert.deepEqual(await m.ensureFirstWallet(profile), { walletId: rec.id, backupPending: true });
	assert.deepEqual(fs.readdirSync(path.join(root, 'wallets')), [rec.id]);
});

test('a failed registry write cannot publish a phantom wallet or erase a backup reminder', async () => {
	const m = manager();
	const save = m.registry.save;
	m.registry.save = () => { throw new Error('disk full'); };
	await assert.rejects(m.ensureFirstWallet(profile), /disk full/);
	assert.deepEqual(m.registry.list(), []);
	await assert.rejects(m.ensureFirstWallet(profile), { code: 'FIRST_WALLET_UNAVAILABLE' });
	assert.equal(fs.readdirSync(path.join(root, 'wallets')).length, 1);
	m.registry.save = save;
	m.registry.upsert({ id: 'pending', firstOpenBackupPending: true });
	m.registry.save = () => { throw new Error('disk full'); };
	assert.throws(() => m.acknowledgeFirstWalletBackup('pending'), /disk full/);
	assert.equal(m.firstWalletBackupPendingId(), 'pending');
	assert.equal(manager().firstWalletBackupPendingId(), 'pending');
});
