'use strict';

/**
 * Run with: npm test (from server/).
 *
 * An ordinary wallet is what it was before the app knew asset wallets: the same
 * record, folder and settings of its daemon, and the same answers, whether an
 * asset wallet lives beside it or not. fixtures/ordinary-wallets.json was
 * recorded on the last version without them. A change to ordinary wallets that
 * is wanted is recorded again: RECORD=1 node --test server/ordinary-wallets.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openArchive } = require('./backup');
const fullBackup = require('./full-backup');
const { electrum, engine, freePorts, serve, until } = require('./fixtures/stand-in');

const FIXTURE = path.join(__dirname, 'fixtures', 'ordinary-wallets.json');
const recorded = process.env.RECORD ? {} : JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const PASSPHRASE = 'correct horse battery staple';
const PRIMARY = '02' + '11'.repeat(32);
const WORDS = {
	a: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
	b: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
	c: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong',
	f: 'scheme spot photo card baby mountain device kick cradle pact join borrow',
	new: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
};
// How far the link to the primary has come when somebody asks. What the daemon was asked for it is recorded.
const MOVING = new Set(['setup', 'setupAt', 'setupError', 'primariesSyncedAt', 'lastChannelize']);
const id = (letter) => `${letter.repeat(8)}-0000-0000-0000-000000000000`;
const ASSET = id('f');

/** Records the way three earlier versions left them. */
function records(electrumServer, port) {
	const common = { network: 'regtest', electrum: electrumServer, createdAt: '2026-05-01T10:00:00.000Z' };
	return [
		{ id: id('a'), name: 'Spending', ...common, networkMode: 'hybrid', iroh: { enabled: false }, publicHost: '',
			announce: false, onchainOnly: false, recovery: { mode: 'peer-storage', guardians: [], autoApply: true },
			lfbw: { enabled: true, mode: 'external', primaryUri: PRIMARY + '@127.0.0.1:9', trusted: true,
				initialChannelSats: 0, setup: 'ready' },
			port, familyId: id('a'), running: true },
		{ id: id('b'), name: 'Savings', ...common, tor: true, onchainOnly: true, port: port + 1, running: true },
		{ id: id('c'), name: 'Restored', ...common, port: port + 2, running: false, restoreHold: true,
			lastBackupAt: '2026-06-01T10:00:00.000Z' }
	];
}

function layOut(data, list) {
	for (const record of list) {
		const base = path.join(data, 'wallets', record.id);
		const letter = record.id[0];
		for (const dir of ['home', 'data']) fs.mkdirSync(path.join(base, dir), { recursive: true });
		fs.mkdirSync(path.join(base, 'secrets'), { mode: 0o700 });
		fs.writeFileSync(path.join(base, 'secrets/mnemonic'), WORDS[letter], { mode: 0o600 });
		fs.writeFileSync(path.join(base, 'secrets/api_token'), letter.repeat(64), { mode: 0o600 });
		const db = new DatabaseSync(path.join(base, 'data/regtest.db'));
		db.exec('CREATE TABLE channels (id TEXT); VACUUM');
		db.close();
	}
	if (list.length) fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify(list, null, 2));
}

/** An asset wallet beside them. Its port is far from theirs, so that it changes none of theirs. */
function layOutAsset(data, electrumServer, port) {
	const base = path.join(data, 'wallets', ASSET);
	for (const dir of ['home', 'engine', 'data', 'secrets']) fs.mkdirSync(path.join(base, dir), { recursive: true });
	fs.writeFileSync(path.join(base, 'secrets/mnemonic'), WORDS.f, { mode: 0o600 });
	fs.writeFileSync(path.join(base, 'secrets/api_token'), 'f'.repeat(64), { mode: 0o600 });
	const file = path.join(data, 'registry.json');
	const list = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : [];
	list.push({ id: ASSET, name: 'Dollars', network: 'regtest', electrum: electrumServer, port: port + 50, assets: true,
		wanted: true, running: false, restoreHold: true, phrasePending: false, primary: null,
		createdAt: '2026-12-01T10:00:00.000Z' });
	fs.writeFileSync(file, JSON.stringify(list, null, 2));
}

const still = (value) => JSON.parse(JSON.stringify(value, (key, v) => (MOVING.has(key) ? undefined : v)));

/** What of a wallet is not as the answer before said, so that the recording holds each thing once. */
function changes(before, after) {
	return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
		.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
		.map((key) => [key, after[key] ?? null]));
}

function tree(root, at = '') {
	return fs.readdirSync(path.join(root, at), { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))
		.flatMap((entry) => {
			const file = path.join(at, entry.name);
			const mode = (fs.statSync(path.join(root, file)).mode & 0o777).toString(8);
			return [`${file} ${mode}`, ...(entry.isDirectory() ? tree(root, file) : [])];
		});
}

/** Everything one app does with these wallets, as plain values. */
async function record(t, list, { asset = false } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-ordinary-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const data = path.join(root, 'data');
	fs.mkdirSync(data);
	const server = await electrum(t);
	const { close, open, ...endpoint } = server;
	const port = await freePorts(t);
	const wallets = list ? records(endpoint, port).slice(0, list) : [];
	layOut(data, wallets);
	if (asset) layOutAsset(data, endpoint, port);
	const standIn = engine(path.join(root, 'engine'));
	const app = await serve(t, { data, bin: standIn.bin,
		env: { CHILD_PORT_BASE: String(port), CHILD_PORT_MAX: String(port + 59) } });

	const done = [];
	const known = new Map();
	const ask = async (method, route, body, headers) => {
		const { status, body: said } = await app.call(method, route, body, headers);
		const answer = still(said);
		const wallet = answer.result?.id;
		done.push({ step: `${method} ${route}`, status,
			answer: known.has(wallet) ? { of: wallet, changed: changes(known.get(wallet), answer.result) } : answer });
		for (const seen of [answer.result].flat()) if (seen?.id) known.set(seen.id, seen);
		return answer.result;
	};
	const settled = () => until(async () => {
		const { body } = await app.call('GET', '/api/wallets');
		return body.result.every((w) => !w.desiredRunning || (w.healthy && (!w.lfbw || w.lfbw.setup === 'ready') &&
			(w.onchainOnly || w.nodeId))) && body.result;
	}, 'the wallets to run');
	const owner = (name) => ({ ['x-chicory-' + name]: '1' });
	const make = { network: 'regtest', electrum: endpoint };

	await settled();
	for (const route of ['health', 'config', 'settings', 'wallets', 'guardians/candidates', 'wallets/unknown']) {
		await ask('GET', '/api/' + route);
	}
	await ask('GET', '/wallets/unknown/api/info');
	await ask('POST', '/api/wallets/first-open', { ...make, primaryUri: PRIMARY + '@127.0.0.1:9' }, owner('first-open'));
	await ask('POST', '/api/wallets', { ...make, name: 'Second', onchainOnly: true });
	await ask('POST', '/api/wallets', { ...make, network: 'nowhere' });
	await ask('POST', '/api/wallets/import', { ...make, name: 'Brought', onchainOnly: true, mnemonic: WORDS.new });
	await ask('POST', '/api/wallets/import', { ...make, mnemonic: WORDS.new });
	await settled();
	for (const wallet of await ask('GET', '/api/wallets')) {
		const own = '/api/wallets/' + wallet.id;
		await ask('GET', own);
		await ask('GET', own + '/phones', undefined, owner('pairing'));
		await ask('POST', own + '/recovery-phrase');
		await ask('GET', `/wallets/${wallet.id}/api/info?x=1`);
		await ask('GET', `/wallets/${wallet.id}/api/x/assets/info`);
		await ask('POST', `/wallets/${wallet.id}/api/label`, { label: 'x' });
		await ask('PATCH', own, { name: wallet.name + ' 2' });
		await settled();
		await ask('POST', own + '/stop');
		await ask('GET', `/wallets/${wallet.id}/api/info`);
		await ask('POST', own + '/start');
	}
	await settled();

	const before = done.length;
	const archives = {};
	for (const kind of ['backup', 'backup/full']) {
		const { status, body } = await app.call('POST', `/api/${kind}/export`, { passphrase: PASSPHRASE }, owner('backup'));
		if (status !== 200) {
			done.push({ step: kind, status, answer: body });
			continue;
		}
		archives[kind] = body.toString('base64');
		const payload = kind === 'backup' ? openArchive(body, PASSPHRASE) : fullBackup.open(body, PASSPHRASE).payload;
		done.push({ step: kind, status, answer: readable(payload) });
		for (const action of ['inspect', 'restore']) {
			await ask('POST', `/api/${kind}/${action}`, { passphrase: PASSPHRASE, archive: archives[kind] }, owner('backup'));
		}
	}
	const backups = done.slice(before);

	const [last] = (await settled()).slice(-1);
	await ask('DELETE', '/api/wallets/' + last.id);
	await ask('DELETE', '/api/wallets/' + last.id, {}, owner('remove-wallet'));
	await ask('DELETE', '/api/wallets/' + last.id, {}, owner('remove-wallet'));
	if (archives.backup) {
		await ask('POST', '/api/backup/restore', { passphrase: PASSPHRASE, archive: archives.backup }, owner('backup'));
	}
	await app.stop();

	const file = JSON.parse(fs.readFileSync(path.join(data, 'registry.json'), 'utf8'));
	const own = file.filter((record) => record.assets !== true);
	const left = tree(data).filter((line) => !line.startsWith('wallets/' + ASSET));
	const result = {
		steps: done,
		registry: own,
		files: left,
		daemons: own.map((record) => ({
			id: record.id,
			environment: machineless(standIn.environment(record.id)),
			changed: [...new Set(standIn.asked(record.id).filter((line) => !line.startsWith('GET ')))]
		}))
	};
	const named = plain(result, { root, electrumPort: endpoint.port, port });
	named.files.sort();
	return { backups, restored: done.at(-1), others: file.filter((record) => record.assets === true), output: app.output(), result: named };
}

function readable(payload) {
	const text = (bytes) => Buffer.from(bytes, 'base64').toString();
	if (!payload.wallets) {
		return { ...payload, files: Object.fromEntries(Object.entries(payload.files).map(([name, entry]) =>
			[name, name.endsWith('.json') ? JSON.parse(text(entry.data ?? entry)) : text(entry.data ?? entry)])) };
	}
	return { ...payload, wallets: payload.wallets.map((wallet) => ({ ...wallet,
		databases: wallet.databases.map(({ name, encoding }) => ({ name, encoding })),
		history: Object.keys(wallet.history) })) };
}

function machineless(environment) {
	if (!environment) return null;
	const { PATH, __CF_USER_TEXT_ENCODING, ...rest } = environment;
	return Object.fromEntries(Object.entries(rest).sort());
}

/** The same value on every machine and in every run: ports, ids, times and secrets get names. */
function plain(value, { root, electrumPort, port }) {
	const seen = new Map();
	const named = (kind, found) => {
		if (!seen.has(found)) seen.set(found, `<${kind} ${[...seen.values()].filter((n) => n.startsWith('<' + kind)).length + 1}>`);
		return seen.get(found);
	};
	const number = (n) => {
		if (n === electrumPort) return '<electrum>';
		if (n >= port && n < port + 60) return `<port ${n - port}>`;
		if (n >= port + 6000 && n < port + 6060) return `<listen ${n - port - 6000}>`;
		return n > 1.7e12 ? '<ms>' : n;
	};
	const text = (s) => s.replaceAll(root, '<root>')
		.replace(/\b(?!2026-0[56]-01T10:00:00)\d{4}-\d\d-\d\dT\d\d[:-]\d\d[:-]\d\d[.-]\d{3}Z/g, '<time>')
		.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g, (uuid) => named('wallet', uuid))
		.replace(/^Wallet [0-9a-f]{4}\b/, 'Wallet <id>')
		.replace(/\b(?!(.)\1{63}|0211)[0-9a-f]{64,66}\b/g, (hex) => named('hex', hex))
		.replace(/^([a-z]{3,8} ){11}[a-z]{3,8}$/, (words) => (Object.values(WORDS).includes(words) ? words : named('words', words)))
		.replace(/\b\d{5}\b/g, (digits) => number(Number(digits)));
	const walk = (v) => {
		if (typeof v === 'string') return text(v);
		if (typeof v === 'number') return number(v);
		if (Array.isArray(v)) return v.map(walk);
		if (!v || typeof v !== 'object') return v;
		return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]));
	};
	return walk(still(value));
}

test('An ordinary wallet stays as it was', { concurrency: true }, async (t) => {
	const cases = [['no wallet', 0], ['one wallet', 1], ['several wallets', 3]].map(([name, count]) =>
		t.test(`in an app with ${name}`, async (t) => {
			const { result, others } = await record(t, count);
			if (process.env.RECORD) {
				recorded[name] = result;
				return;
			}
			compare(result, recorded[name]);
			assert.deepEqual(others, []);
		}));
	cases.push(t.test('beside an asset wallet, but for what a backup says of it', async (t) => {
		if (process.env.RECORD) return;
		const { result, backups, restored, others, output } = await record(t, 3, { asset: true });
		assert.equal(backups.length, 6);
		for (const { step, status, answer } of [...backups, restored]) {
			if (status === 200) assert.deepEqual((answer.result ?? answer).leftOut, [{ name: 'Dollars', network: 'regtest' }], step);
		}
		compare(JSON.parse(JSON.stringify(result, (key, value) => (key === 'leftOut' ? undefined : value))), recorded['several wallets']);
		assert.equal(others.length, 1);
		assert.equal(output.includes(WORDS.f), false);
	}));
	await Promise.all(cases);
	if (process.env.RECORD) {
		const rows = (list) => '[\n' + list.map((row) => JSON.stringify(row)).join(',\n') + '\n]';
		fs.writeFileSync(FIXTURE, '{\n' + Object.entries(recorded).sort().map(([name, { steps, ...rest }]) =>
			`${JSON.stringify(name)}: {"steps": ${rows(steps)},\n${Object.entries(rest).map(([key, list]) =>
				`${JSON.stringify(key)}: ${rows(list)}`).join(',\n')}}`).join(',\n') + '\n}\n');
	}
});

function compare(result, before) {
	for (const [i, { step, status, answer }] of before.steps.entries()) {
		assert.deepEqual(result.steps[i], { step, status, answer }, `step ${i}: ${step}`);
	}
	assert.equal(result.steps.length, before.steps.length);
	for (const key of ['registry', 'files', 'daemons']) assert.deepEqual(result[key], before[key], key);
}
