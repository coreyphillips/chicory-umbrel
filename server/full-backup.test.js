'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const fullBackup = require('./full-backup');

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-umbrel-full-backup-'));
}

test('full-backup seals and opens an authenticated CHICORYFULL1 archive and rejects tampering or weak passphrases', () => {
	const key = fullBackup.createExportKey();
	const payload = {
		kind: fullBackup.KIND,
		format: fullBackup.FORMAT,
		databaseEncoding: 'sqlite',
		createdAt: '2026-12-23T00:00:00.000Z',
		wallets: [
			{
				id: 'wallet-1',
				record: { id: 'wallet-1', name: 'Main', network: 'regtest' },
				mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
				apiToken: 'a'.repeat(64),
				databases: [{ name: 'regtest.db', encoding: 'sqlite', content: Buffer.from('SQLite format 3\0test').toString('base64') }],
				files: {},
				history: {}
			}
		],
		settings: { defaultNetwork: 'regtest' }
	};
	assert.throws(() => fullBackup.seal(payload, 'short', key), (err) => err.code === 'PASSPHRASE_TOO_SHORT');
	const archive = fullBackup.seal(payload, 'correct horse battery staple', key, { kdf: { logN: 14, r: 8, p: 1 } });
	assert.equal(archive.subarray(0, 12).toString('utf8'), 'CHICORYFULL1');

	const opened = fullBackup.open(archive, 'correct horse battery staple');
	assert.equal(opened.payload.wallets[0].id, 'wallet-1');
	assert.equal(opened.exportKey.equals(key), true);

	assert.throws(() => fullBackup.open(archive, 'wrong passphrase here'), (err) => err.code === 'BAD_PASSPHRASE');
	const tampered = Buffer.from(archive);
	tampered[tampered.length - 1] ^= 0xff;
	assert.throws(() => fullBackup.open(tampered, 'correct horse battery staple'), (err) => err.code === 'BAD_ARCHIVE');
});

test('WalletManager exports live WAL SQLite databases and restores them with restore markers and restoreHold', async () => {
	const dir = tmpDir();
	const prevDataDir = process.env.DATA_DIR;
	process.env.DATA_DIR = dir;
	try {
		delete require.cache[require.resolve('./config')];
		delete require.cache[require.resolve('./wallet-manager')];
		const { WalletManager } = require('./wallet-manager');
		const manager = new WalletManager();
		const id = '11111111-1111-4111-8111-111111111111';
		const p = manager.paths(id);
		for (const d of [p.home, p.data, p.secrets]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
		const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
		fs.writeFileSync(p.mnemonicFile, phrase, { mode: 0o600 });
		fs.writeFileSync(p.tokenFile, 'b'.repeat(64), { mode: 0o600 });
		fs.writeFileSync(path.join(p.data, 'channels.scb'), 'beignet-scb-v1:test', { mode: 0o600 });

		// Create a real WAL-mode SQLite DB and leave it open to simulate a running daemon.
		const dbPath = path.join(p.data, 'regtest.db');
		const liveDb = new DatabaseSync(dbPath);
		liveDb.exec("PRAGMA journal_mode=WAL; CREATE TABLE channels (id TEXT PRIMARY KEY, sats INTEGER); INSERT INTO channels VALUES ('ch1', 250000);");
		manager.registry.upsert({
			id,
			name: 'My wallet',
			network: 'regtest',
			port: 4100,
			running: true,
			nodeId: '02' + '11'.repeat(32)
		});

		const exported = await manager.exportFullBackup({ passphrase: 'long secure passphrase' });
		liveDb.close();
		assert.equal(exported.walletCount, 1);
		assert.ok(exported.filename.endsWith('.chicory'));

		// Restore into a fresh data directory.
		const restoreDir = tmpDir();
		process.env.DATA_DIR = restoreDir;
		try {
			delete require.cache[require.resolve('./config')];
			delete require.cache[require.resolve('./wallet-manager')];
			const { WalletManager: RestoreManager } = require('./wallet-manager');
			const fresh = new RestoreManager();
			const b64 = exported.archive.toString('base64');

			const preview = fresh.inspectFullBackup({ passphrase: 'long secure passphrase', archive: b64 });
			assert.equal(preview.wallets.length, 1);
			assert.equal(preview.wallets[0].action, 'restore');
			assert.deepEqual(preview.wallets[0].databases, ['regtest.db']);

			const restored = await fresh.restoreFullBackup({ passphrase: 'long secure passphrase', archive: b64 });
			assert.equal(restored.restored.length, 1);
			assert.equal(restored.failed.length, 0);

			const rec = fresh.registry.get(id);
			assert.equal(rec.running, false);
			assert.equal(rec.restoreHold, true);

			const restoredDbPath = path.join(fresh.paths(id).data, 'regtest.db');
			assert.ok(fs.existsSync(`${restoredDbPath}.restored`), 'restored marker must arm recency hold');
			const marker = JSON.parse(fs.readFileSync(`${restoredDbPath}.restored`, 'utf8'));
			assert.equal(marker.source, 'chicory-full-backup');

			const check = new DatabaseSync(restoredDbPath, { readOnly: true });
			const rows = check.prepare('SELECT id, sats FROM channels').all().map((row) => ({ ...row }));
			check.close();
			assert.deepEqual(rows, [{ id: 'ch1', sats: 250000 }]);
		} finally {
			fs.rmSync(restoreDir, { recursive: true, force: true });
		}
	} finally {
		if (prevDataDir === undefined) delete process.env.DATA_DIR;
		else process.env.DATA_DIR = prevDataDir;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('adoptCapsuleGuardians writes auth credentials to home/.beignet/config.json, preserves hasGuardianAuth on rename, and refuses pinned guardian edits', async () => {
	const dir = tmpDir();
	const prevDataDir = process.env.DATA_DIR;
	process.env.DATA_DIR = dir;
	try {
		delete require.cache[require.resolve('./config')];
		delete require.cache[require.resolve('./wallet-manager')];
		const { WalletManager } = require('./wallet-manager');
		const manager = new WalletManager();
		const id = '22222222-2222-4222-8222-222222222222';
		const p = manager.paths(id);
		for (const d of [p.home, p.data, p.secrets]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
		fs.writeFileSync(p.mnemonicFile, 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', { mode: 0o600 });
		fs.writeFileSync(p.tokenFile, 'c'.repeat(64), { mode: 0o600 });
		manager.registry.upsert({
			id,
			name: 'Restoring wallet',
			network: 'regtest',
			port: 4101,
			running: true,
			electrum: { host: '127.0.0.1', port: 50001, tls: false },
			recovery: { mode: 'peer-storage', guardians: [], autoApply: true }
		});
		manager.runtimeState(id).proc = { pid: 1234 };
		const entries = [
			{ guardianId: 'aa'.repeat(32), url: 'https://g1.example', auth: { type: 'bearer', token: 'tok-1' } },
			{ guardianId: 'bb'.repeat(32), url: 'https://g2.example' },
			{ guardianId: 'cc'.repeat(32), url: `bolt8://${'02' + '22'.repeat(32)}@g3.example:9735` }
		];
		manager._daemonCall = async (_rec, method, route, body) => {
			if (method === 'GET' && route === '/channels') return [];
			if (method === 'GET' && route === '/recovery/status') return { mode: 'quorum', state: 'restore-required' };
			assert.equal(method, 'POST');
			assert.equal(route, '/recovery/capsule-guardians');
			assert.deepEqual(body, { confirm: true });
			return { entries };
		};
		const lifecycle = [];
		manager.stopWallet = async () => { lifecycle.push('stop'); };
		manager.startWallet = async () => { lifecycle.push('start'); };

		const result = await manager.adoptCapsuleGuardians(id, { mode: 'quorum' });
		assert.deepEqual(lifecycle, ['stop', 'start']);
		assert.equal(result.mode, 'quorum');
		assert.equal(result.guardians.length, 3);
		assert.ok(!JSON.stringify(result).includes('tok-1'));

		const cfgPath = path.join(p.home, '.beignet', 'config.json');
		const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
		assert.equal(cfg.recoveryGuardians[0].auth.token, 'tok-1');

		const env = manager._daemonEnv(manager.registry.get(id), p, {
			mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
			apiToken: 'c'.repeat(64)
		});
		assert.equal(env.BEIGNET_RECOVERY_MODE, 'quorum');
		assert.equal(env.BEIGNET_RECOVERY_GUARDIANS, undefined);

		// Ordinary edits preserve hasGuardianAuth and refuse swapping a pinned guardian set.
		manager.recoveryAvailable = () => true;
		const kept = manager._normalizeRecovery(undefined, manager.registry.get(id).recovery, undefined, undefined);
		assert.equal(kept.hasGuardianAuth, true);
		assert.throws(
			() =>
				manager._normalizeRecovery('quorum', manager.registry.get(id).recovery, undefined, [
					`${'11'.repeat(32)}@https://new1.example`,
					`${'22'.repeat(32)}@https://new2.example`,
					`${'33'.repeat(32)}@https://new3.example`
				]),
			(err) => err.code === 'GUARDIANS_PINNED'
		);

		// Full backup carries home/.beignet/config.json and restores quorum wallets without stale channel DBs.
		const exported = await manager.exportFullBackup({ passphrase: 'long secure passphrase' });
		const restoreDir = tmpDir();
		process.env.DATA_DIR = restoreDir;
		try {
			delete require.cache[require.resolve('./config')];
			delete require.cache[require.resolve('./wallet-manager')];
			const { WalletManager: RestoreManager } = require('./wallet-manager');
			const fresh = new RestoreManager();
			const restored = await fresh.restoreFullBackup({
				passphrase: 'long secure passphrase',
				archive: exported.archive.toString('base64')
			});
			assert.equal(restored.restored.length, 1);
			assert.equal(restored.restored[0].databases, 0);
			const restoredCfg = JSON.parse(
				fs.readFileSync(path.join(fresh.paths(id).home, '.beignet', 'config.json'), 'utf8')
			);
			assert.equal(restoredCfg.recoveryGuardians[0].auth.token, 'tok-1');
		} finally {
			fs.rmSync(restoreDir, { recursive: true, force: true });
		}
	} finally {
		if (prevDataDir === undefined) delete process.env.DATA_DIR;
		else process.env.DATA_DIR = prevDataDir;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function withManager(run) {
	return async () => {
		const dir = tmpDir();
		const prevDataDir = process.env.DATA_DIR;
		process.env.DATA_DIR = dir;
		try {
			delete require.cache[require.resolve('./config')];
			delete require.cache[require.resolve('./wallet-manager')];
			const { WalletManager } = require('./wallet-manager');
			const manager = new WalletManager();
			const id = '33333333-3333-4333-8333-333333333333';
			const p = manager.paths(id);
			for (const d of [p.home, p.data, p.secrets]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
			fs.writeFileSync(p.mnemonicFile, 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', { mode: 0o600 });
			fs.writeFileSync(p.tokenFile, 'd'.repeat(64), { mode: 0o600 });
			manager.registry.upsert({ id, name: 'Wallet', network: 'regtest', port: 4102, running: false, recovery: { mode: 'peer-storage', guardians: [] } });
			await run({ manager, id, p, dir });
		} finally {
			if (prevDataDir === undefined) delete process.env.DATA_DIR;
			else process.env.DATA_DIR = prevDataDir;
			fs.rmSync(dir, { recursive: true, force: true });
		}
	};
}

test('a full backup fails rather than leaving out a file it could not read or fit', withManager(async ({ manager, p, dir }) => {
	const passphrase = 'long secure passphrase';
	const scb = path.join(p.data, 'channels.scb');
	fs.mkdirSync(scb);
	await assert.rejects(manager.exportFullBackup({ passphrase }), (err) => err.code === 'EISDIR');
	fs.rmSync(scb, { recursive: true });
	// A sparse file reaches the limit without writing it to disk.
	fs.writeFileSync(scb, '');
	fs.truncateSync(scb, fullBackup.MAX_RAW_SNAPSHOT_BYTES + 1);
	await assert.rejects(manager.exportFullBackup({ passphrase }), (err) => err.code === 'BACKUP_TOO_LARGE');
	assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('.full-backup-')), []);
}));

test('guardian takeover stops unless the wallet is known to have no channels', withManager(async ({ manager, id }) => {
	manager.runtimeState(id).proc = { pid: 1234 };
	const asked = [];
	let channels = async () => { throw new Error('timed out'); };
	manager._daemonCall = async (_rec, _method, route) => {
		asked.push(route);
		if (route === '/channels') return channels();
		return { entries: [] };
	};
	await assert.rejects(manager.adoptCapsuleGuardians(id), (err) => err.code === 'CHANNEL_CHECK_FAILED');
	channels = async () => [{ channelId: 'ch1' }];
	await assert.rejects(manager.adoptCapsuleGuardians(id), (err) => err.code === 'LOCAL_STATE_PRESENT');
	assert.deepEqual(asked, ['/channels', '/channels']);
	channels = async () => { throw Object.assign(new Error('restore first'), { code: 'NODE_RESTORE_PENDING' }); };
	await assert.rejects(manager.adoptCapsuleGuardians(id), (err) => err.code === 'NO_CAPSULE_GUARDIANS');
}));

test('startup clears snapshots left by an unfinished full backup and nothing else', withManager(async ({ manager, dir }) => {
	const left = path.join(dir, '.full-backup-44444444-4444-4444-8444-444444444444');
	fs.mkdirSync(left);
	fs.writeFileSync(path.join(left, 'wallet-0.db'), 'snapshot');
	const other = path.join(dir, '.full-backup-notes');
	fs.writeFileSync(other, 'keep');
	manager._sweepBackupStaging();
	assert.equal(fs.existsSync(left), false);
	assert.equal(fs.existsSync(other), true);
}));
