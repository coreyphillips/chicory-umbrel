'use strict';

/**
 * Run with: npm test (from server/).
 *
 * A backup of this Umbrel leaves an asset wallet out and says so by name, and
 * nothing puts its words into another wallet while it is here.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openArchive, sealArchive } = require('./backup');
const fullBackup = require('./full-backup');
const { ORDINARY, box } = require('./fixtures/stand-in');

const passphrase = 'correct horse battery staple';
const LEFT_OUT = [{ name: 'Dollars', network: 'regtest' }];
const NEW = { id: 'bbbbbbbb-0000-0000-0000-000000000000', words: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong' };

async function made(t) {
	const own = await (await box(t)).run();
	const { body } = await own.make();
	const { id } = body.result.wallet;
	await own.reaches(id, 'ready');
	const read = (file) => fs.readFileSync(path.join(own.folder(id), 'secrets', file), 'utf8');
	const backup = (what, body) => own.app.call('POST', '/api/backup' + what, { passphrase, ...body }, { 'x-chicory-backup': '1' });
	return { own, id, words: read('mnemonic'), token: read('api_token'), backup };
}

/** Archives of the two kinds with these wallets, written by an app that does not know asset wallets. */
function archives(wallets) {
	const records = wallets.map(({ words, ...record }) => ({ network: 'regtest', name: record.id, port: 3150, ...record }));
	const file = (name, text) => ({ path: name, mode: 0o600, data: Buffer.from(text).toString('base64') });
	const identity = sealArchive({ createdAt: '2026-05-01T10:00:00.000Z', files: [file('registry.json', JSON.stringify(records)),
		...wallets.flatMap(({ id, words }) => [file(`wallets/${id}/secrets/mnemonic`, words), file(`wallets/${id}/secrets/api_token`, 'b'.repeat(64))])] }, passphrase);
	const full = fullBackup.seal({ kind: fullBackup.KIND, format: fullBackup.FORMAT, databaseEncoding: 'sqlite', createdAt: '2026-05-01T10:00:00.000Z',
		wallets: wallets.map(({ id, words }, i) => ({ id, record: records[i], mnemonic: words, apiToken: 'b'.repeat(64), databases: [] })) },
	passphrase, fullBackup.createExportKey(), { kdf: { logN: 14, r: 8, p: 1 } });
	return { '': identity.toString('base64'), '/full': full.toString('base64') };
}

test('neither backup file holds anything of it but its name', async (t) => {
	const { own, id, words, token, backup } = await made(t);
	for (const [kind, open] of [['', openArchive], ['/full', (bytes) => fullBackup.open(bytes, passphrase).payload]]) {
		const { body: archive } = await backup(kind + '/export');
		const payload = open(archive, passphrase);
		const text = JSON.stringify(payload) + (payload.files ?? []).map((file) => Buffer.from(file.data, 'base64')).join('\n');
		for (const secret of [id, words, token]) assert.equal(text.includes(secret), false, kind);
		assert.ok(text.includes(ORDINARY.id));
		assert.deepEqual(payload.leftOut, LEFT_OUT);
		for (const what of ['/inspect', '/restore']) {
			const { result } = (await backup(kind + what, { archive: archive.toString('base64') })).body;
			assert.deepEqual(result.leftOut, LEFT_OUT, kind + what);
		}
	}
	assert.equal('lastBackupAt' in own.records().find((rec) => rec.id === id), false, 'it was not backed up');
});

test('its words are no other wallet, on no network, and no confirmation changes that', async (t) => {
	const { own, id, words, backup } = await made(t);
	const bring = (network) => own.app.call('POST', '/api/wallets/import', { network, mnemonic: words, onchainOnly: true, electrum: own.endpoint, allowChainMismatch: true });
	const before = own.records();
	for (const network of ['regtest', 'testnet']) assert.equal((await bring(network)).body.error.code, 'WALLET_ALREADY_EXISTS', network);
	for (const network of ['regtest', 'testnet']) {
		const files = archives([{ id: NEW.id, words, network }]);
		for (const kind of ['', '/full']) {
			const { status, body } = await backup(kind + '/restore', { archive: files[kind], confirm: true });
			assert.deepEqual([status, body.ok], [409, false], `${kind} ${network}`);
		}
	}
	assert.deepEqual(own.records(), before);
	assert.equal(fs.existsSync(own.folder(NEW.id)), false);
	fs.writeFileSync(path.join(own.folder(id), 'secrets/mnemonic'), '');
	assert.equal((await bring('regtest')).body.error.code, 'WALLET_IDENTITY_UNAVAILABLE');
	assert.equal((await bring('testnet')).status, 200, 'what cannot be read stands in the way on its own network only');
});

test('its record in a file of an app that did not know it is named and not restored', async (t) => {
	const own = await (await box(t)).run();
	const files = archives([{ ...NEW, name: 'Savings' }, { id: 'cccccccc-0000-0000-0000-000000000000', name: 'Dollars', assets: true, words: ORDINARY.words }]);
	for (const kind of ['', '/full']) {
		const backup = async (what) => (await own.app.call('POST', `/api/backup${kind}${what}`, { passphrase, archive: files[kind] }, { 'x-chicory-backup': '1' })).body.result;
		const seen = await backup('/inspect');
		assert.deepEqual([seen.leftOut, seen.wallets.map((w) => w.name)], [LEFT_OUT, ['Savings']], kind);
		const { leftOut, restored } = await backup('/restore');
		assert.deepEqual([leftOut, restored.map((w) => w.name)], [LEFT_OUT, kind ? [] : ['Savings']], kind);
	}
	assert.deepEqual(own.records().map((rec) => rec.id), [ORDINARY.id, NEW.id]);
});
