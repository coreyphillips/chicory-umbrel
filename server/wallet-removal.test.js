'use strict';

/**
 * Run with: npm test (from server/).
 *
 * A wallet with a channel has to stay to watch it. Removing one is refused
 * until every channel is over, and whenever its daemon does not say; what is
 * removed is the wallet's place in the list, never its folder.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-removal-'));
process.env.DATA_DIR = root;
const { WalletManager } = require('./wallet-manager');

const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const TXID = 'ab'.repeat(32);

test.beforeEach(() => {
	for (const entry of fs.readdirSync(root)) fs.rmSync(path.join(root, entry), { recursive: true });
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function box(answer) {
	const m = new WalletManager();
	m.settings.load();
	m.registry.load();
	const p = m.paths(ID);
	for (const dir of [p.data, p.secrets]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	fs.writeFileSync(p.mnemonicFile, 'the words', { mode: 0o600 });
	fs.writeFileSync(path.join(p.data, 'regtest.db'), 'channels');
	m.registry.upsert({ id: ID, name: 'Spending', network: 'regtest', port: 3101, running: true });
	const calls = [];
	m._daemonCall = async (rec, method, route) => {
		calls.push([rec.id, method, route].join(' '));
		return answer();
	};
	m.stopWallet = async (id) => { calls.push('stop ' + id); };
	return { m, p, calls };
}

const stays = async (answer, code) => {
	const { m, p, calls } = box(answer);
	await assert.rejects(m.deleteWallet(ID), (err) => err.code === code && err.statusCode === 409);
	assert.deepEqual(calls, [`${ID} GET /channels`], 'the wallet goes on running');
	assert.equal(m.registry.get(ID).running, true);
	assert.equal(fs.existsSync(p.mnemonicFile), true);
};

test('a wallet is not removed while one of its channels is not over', async () => {
	const over = { state: 'CLOSED', closeStatus: { closer: 'local', resolution: 'resolved' } };
	for (const channel of [
		{ state: 'NORMAL' },
		{ state: 'AWAITING_REESTABLISH' },
		{ state: 'AWAITING_FUNDING_CONFIRMED' },
		{ state: 'SPLICING' },
		{ state: 'NEGOTIATING_CLOSING' },
		{ state: 'ERRORED' },
		{ state: 'FORCE_CLOSED', closeStatus: { closer: 'local', resolution: 'pending' } },
		{ state: 'CLOSED' },
		{ state: 'CLOSED', closeStatus: { closer: 'cooperative', resolution: 'pending', broadcast: false } },
		// Sent, and then confirmed, but not final: it can still be dropped or replaced.
		{ state: 'CLOSED', closeStatus: { closer: 'cooperative', resolution: 'pending', broadcast: true, closingTxid: TXID } },
		{ state: 'CLOSED', closeStatus: { closer: 'cooperative', resolution: 'sweeping', broadcast: true, closingTxid: TXID } }
	]) {
		await stays(() => [over, channel], 'WALLET_HAS_CHANNELS');
	}
});

test('a wallet is not removed while its channels cannot be read', async () => {
	await stays(() => { throw new Error('fetch failed'); }, 'CHANNELS_UNKNOWN');
	await stays(() => undefined, 'CHANNELS_UNKNOWN');
	await stays(() => ({ channels: [] }), 'CHANNELS_UNKNOWN');
});

test('a wallet without a live channel leaves the list, and its folder stays', async () => {
	for (const channels of [
		[],
		[
			{ state: 'CLOSED', closeStatus: { closer: 'remote', resolution: 'resolved' } },
			{ state: 'CLOSED', closeStatus: { closer: 'cooperative', resolution: 'resolved', broadcast: true, closingTxid: TXID } }
		]
	]) {
		const { m, p, calls } = box(() => channels);
		await m.deleteWallet(ID, { purge: true });
		assert.deepEqual(calls, [`${ID} GET /channels`, `stop ${ID}`]);
		assert.equal(m.registry.get(ID), undefined);
		assert.equal(fs.readFileSync(p.mnemonicFile, 'utf8'), 'the words');
		assert.equal(fs.existsSync(path.join(p.data, 'regtest.db')), true);
	}
});
