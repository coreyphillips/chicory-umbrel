'use strict';

/**
 * Run with: npm test (from server/).
 *
 * The app can end while the engine's own `init` runs. Here the engine that the
 * image installs is killed before each of its writes, and the next try has to
 * end in one wallet.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cli = path.join(__dirname, '../engine/node_modules/beignet/dist/cli/cli.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-asset-init-'));
const data = path.join(root, 'data');
process.env.DATA_DIR = data;
const { ORDINARY, engine, layOut } = require('./fixtures/stand-in');
const standIn = engine(path.join(root, 'engine'), { real: cli });
process.env.BEIGNET_BIN = standIn.bin;
const { makeAssetWallet } = require('./asset-maker');
const { WalletManager } = require('./wallet-manager');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const settings = { name: 'Dollars', electrum: { host: '127.0.0.1', port: 9, tls: false }, primary: null };
const read = (...file) => fs.readFileSync(path.join(data, 'wallets', ...file), 'utf8');
function make() {
	const manager = new WalletManager();
	manager.registry.load();
	return makeAssetWallet(manager, 'regtest', settings);
}
function fresh(stopInit) {
	fs.rmSync(data, { recursive: true, force: true });
	layOut(data);
	standIn.says({ stopInit });
}

test('killed at any write of the real init, the next try ends in one wallet', { skip: !fs.existsSync(cli) && !process.env.CI }, async () => {
	const count = path.join(root, 'writes');
	fresh({ count });
	await make();
	const writes = Number(fs.readFileSync(count, 'utf8'));
	assert.ok(writes > 20, `only ${writes} writes were seen`);
	for (let at = 1; at <= writes; at++) {
		fresh({ at });
		await assert.rejects(make(), { code: 'MAKING_FAILED' }, `write ${at}`);
		standIn.says({});
		const id = await make();
		const records = JSON.parse(fs.readFileSync(path.join(data, 'registry.json')));
		assert.deepEqual(records.map((rec) => rec.id), [ORDINARY.id, id], `write ${at}`);
		assert.deepEqual(fs.readdirSync(path.join(data, 'wallets')).sort(), [ORDINARY.id, id].sort(), `write ${at}`);
		const left = JSON.parse(read(id, 'engine/.beignet/config.json'));
		assert.equal(read(id, 'secrets/mnemonic'), left.mnemonic);
		const settled = fs.readdirSync(path.join(data, 'wallets', id, 'engine/.beignet')).filter((name) => !name.endsWith('.tmp'));
		assert.deepEqual(settled, ['config.json'], `write ${at}`);
	}
});
