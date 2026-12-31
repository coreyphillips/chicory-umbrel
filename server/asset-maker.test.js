'use strict';

/**
 * Run with: npm test (from server/).
 *
 * An asset wallet is made in steps, and the app can end at any of them. Whatever
 * it left, the next try ends in one wallet, with the words that its owner was
 * shown if any were shown. Nothing is written for good before the disk has shown
 * that files on it stay what the engine takes them for.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bip39 = require('bip39');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-asset-maker-'));
const data = path.join(root, 'data');
process.env.DATA_DIR = data;
const { ORDINARY, electrum, engine, layOut, watchWrites } = require('./fixtures/stand-in');
const standIn = engine(path.join(root, 'engine'));
process.env.BEIGNET_BIN = standIn.bin;
const { config } = require('./config');
const { AssetWallets } = require('./asset-wallets');
const { WalletManager } = require('./wallet-manager');

const marker = path.join(data, 'asset-making.json');
const wallets = path.join(data, 'wallets');
const others = () => fs.readdirSync(wallets).filter((name) => name !== ORDINARY.id);
const records = () => JSON.parse(fs.readFileSync(path.join(data, 'registry.json'))).filter((rec) => rec.assets);
const refused = (code) => (err) => {
	assert.equal(err.code, code, err.message);
	return true;
};
const input = { network: 'regtest', name: 'Dollars' };
let said = '';

test.before(async (t) => {
	input.electrum = await electrum(t);
	const { write } = process.stdout;
	process.stdout.write = (chunk, ...rest) => {
		if (!/^wallet /.test(chunk)) return write.call(process.stdout, chunk, ...rest);
		said += chunk;
		return true;
	};
	t.after(() => { process.stdout.write = write; });
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
test.beforeEach(() => {
	fs.rmSync(data, { recursive: true, force: true });
	layOut(data);
	standIn.says({});
	said = '';
});

/** The app after a start, which runs no daemon. */
function app() {
	const manager = new WalletManager();
	manager.settings.load();
	manager.registry.load();
	const assets = new AssetWallets(manager);
	assets._start = () => {};
	return assets;
}

const words = (id) => fs.readFileSync(path.join(wallets, id, 'secrets/mnemonic'), 'utf8');

/** One wallet, on the list and in its folder, with words that are nowhere else. */
function oneWallet(assets, id) {
	assert.deepEqual(records().map((rec) => rec.id), [id]);
	assert.deepEqual(fs.readdirSync(wallets).filter((name) => name.startsWith('.')), []);
	const { mnemonic } = assets.recoveryPhrase(id);
	assert.ok(bip39.validateMnemonic(mnemonic));
	assert.equal(mnemonic, JSON.parse(fs.readFileSync(path.join(wallets, id, 'engine/.beignet/config.json'))).mnemonic);
	assert.equal(said.includes(mnemonic), false, 'the words are in the log');
	return mnemonic;
}

test('a wallet is a record without secrets, a folder for its owner only, and words that are shown on request', async () => {
	const assets = app();
	const answer = await assets.make({ ...input, primary: '02' + '11'.repeat(32) + '@127.0.0.1:9735' });
	const { id } = answer.wallet;
	assert.equal(answer.made, true);
	assert.equal(answer.wallet.phrasePending, true);
	const mnemonic = oneWallet(assets, id);
	assert.equal(JSON.stringify(answer).includes(mnemonic), false);
	const [record] = records();
	const { files, port, createdAt, electrum: server, ...rest } = record;
	assert.deepEqual(rest, { id, name: 'Dollars', network: 'regtest', primary: '02' + '11'.repeat(32) + '@127.0.0.1:9735',
		assets: true, wanted: true, phrasePending: true, running: false, restoreHold: true });
	assert.equal(JSON.stringify(record).includes(mnemonic.split(' ').slice(0, 2).join(' ')), false);
	const base = path.join(wallets, id);
	for (const dir of ['', 'home', 'engine', 'data', 'secrets']) assert.equal(fs.statSync(path.join(base, dir)).mode & 0o777, 0o700, dir);
	for (const file of ['mnemonic', 'api_token']) assert.equal(fs.statSync(path.join(base, 'secrets', file)).mode & 0o777, 0o600, file);
	assert.deepEqual(fs.readdirSync(path.join(base, 'home')), [], 'an older app finds no settings there');
	const [{ args, env }] = standIn.inits();
	assert.deepEqual(args, ['--network', 'regtest', '--asset-conversion']);
	delete env.__CF_USER_TEXT_ENCODING;
	assert.deepEqual(Object.keys(env).sort(), ['BEIGNET_API_TOKEN', 'BEIGNET_DATA_DIR', 'HOME', 'PATH']);
	assert.deepEqual(await app().make(input), { wallet: app().state(id), made: false }, 'one wallet a network');
	assert.equal((await app().phraseSaved(id)).phrasePending, false);
	assert.equal(records()[0].phrasePending, false);
});

test('stopped at any write, the next try ends in one wallet', async () => {
	let stops = 0;
	for (let at = 1; ; at++) {
		fs.rmSync(data, { recursive: true, force: true });
		layOut(data);
		said = '';
		let writes = 0;
		// Nothing after the stop reaches the disk, as if the app had been killed there.
		const undo = watchWrites((n) => {
			writes = n;
			if (n >= at) throw new Error('killed');
		});
		const first = await app().make(input).then(({ wallet }) => wallet.id, (err) => err).finally(undo);
		if (writes < at) break;
		stops++;
		const listed = records().map((rec) => rec.id);
		const [left] = others().filter((name) => !name.startsWith('.'));
		const shown = listed.length ? app().recoveryPhrase(listed[0]).mnemonic : null;
		const assets = app();
		const { wallet, made } = await assets.make(input);
		assert.equal(made, !shown, `write ${at}`);
		const mnemonic = oneWallet(assets, wallet.id);
		if (typeof first === 'string') assert.equal(wallet.id, first);
		if (shown) assert.equal(mnemonic, shown);
		if (left) assert.equal(wallet.id, left);
		assert.deepEqual(others(), [wallet.id], `write ${at} left a second folder`);
		if (!shown) assert.equal(fs.existsSync(marker), false, `write ${at}`);
	}
	assert.ok(stops > 30, `only ${stops} writes were watched`);
});

test('a folder that was once remembered is forgotten with its wallet, so that the next one is another', async () => {
	const assets = app();
	const { wallet: { id } } = await assets.make(input);
	fs.writeFileSync(marker, JSON.stringify({ regtest: id }));
	assets._live(id).asset.reason = { code: 'CANNOT_START_HERE' };
	await assets.remove(id, { name: 'Dollars' });
	const next = await assets.make(input);
	assert.equal(next.made, true);
	assert.notEqual(next.wallet.id, id);
	assert.notEqual(words(next.wallet.id), words(id));
});

test('two requests at once are one making', async () => {
	const assets = app();
	const [a, b] = await Promise.all([assets.make(input), assets.make({ ...input, name: 'Another tab' })]);
	assert.deepEqual(b, a);
	assert.equal(others().length, 1);
	assert.deepEqual(assets.overview().making, []);
});

test('an engine that says no leaves a wallet to go on with, once', async () => {
	standIn.says({ init: 'disk full' });
	await assert.rejects(app().make(input), (err) => refused('MAKING_FAILED')(err) && /disk full/.test(err.message));
	const { regtest: id } = JSON.parse(fs.readFileSync(marker));
	standIn.says({});
	assert.equal((await app().make(input)).wallet.id, id);

	fs.rmSync(data, { recursive: true });
	layOut(data);
	standIn.says({ init: 'no' });
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	const [first] = others();
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	standIn.says({});
	const { wallet } = await app().make(input);
	assert.notEqual(wallet.id, first, 'nobody saw the words of the first one');
	assert.ok(fs.existsSync(path.join(wallets, first)), 'and no program removes its folder');
	assert.equal(records().length, 1);
});

test('a refusal that is cut short is one too', async () => {
	standIn.says({ init: 'disk full', cut: 40 });
	await assert.rejects(app().make(input), (err) => refused('MAKING_FAILED')(err) && /the engine refused/.test(err.message));
	const [id] = others();
	standIn.says({});
	assert.equal((await app().make(input)).wallet.id, id);
});

test('what the engine leaves is read back: another kind, and words that are in use, are no wallet', async () => {
	const settings = (id) => path.join(wallets, id, 'engine/.beignet/config.json');
	standIn.says({ init: 'later' });
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	const [id] = others();
	const good = { mnemonic: bip39.generateMnemonic(), dataDir: path.join(wallets, id, 'data'), network: 'regtest',
		finalTaprootWallet: true, assetConversion: true };
	standIn.says({});
	for (const [what, wrong] of Object.entries({
		'cut short': JSON.stringify(good).slice(0, 60),
		'no object': 'null',
		'no words': JSON.stringify({ ...good, mnemonic: undefined }),
		'words of another wallet': JSON.stringify({ ...good, mnemonic: ORDINARY.words }),
		'another network': JSON.stringify({ ...good, network: 'mainnet' }),
		'another folder': JSON.stringify({ ...good, dataDir: data }),
		'no conversion': JSON.stringify({ ...good, assetConversion: false })
	})) {
		fs.mkdirSync(path.dirname(settings(id)), { recursive: true });
		fs.writeFileSync(settings(id), wrong);
		fs.writeFileSync(marker, JSON.stringify({ regtest: id }));
		await assert.rejects(app().make(input), (err) => {
			for (const word of ['legal winner', good.mnemonic.slice(0, 12)]) assert.equal(err.message.includes(word), false, what);
			return refused('MAKING_FAILED')(err);
		}, what);
		assert.deepEqual(records(), [], what);
	}
	assert.equal(said.includes(good.mnemonic.slice(0, 12)), false);
});

test('a lock that the engine would respect for ever does not end the making', async () => {
	standIn.says({ init: 'later' });
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	const [id] = others();
	const lock = path.join(wallets, id, 'engine/.beignet/config.json.init-lock');
	const leave = (holder) => {
		fs.mkdirSync(path.dirname(lock), { recursive: true });
		fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: os.hostname(), createdAt: Date.now(), ...holder }));
	};
	standIn.says({});
	leave({});
	await assert.rejects(app().make(input), refused('MAKING_BUSY'));
	assert.deepEqual(JSON.parse(fs.readFileSync(marker)), { regtest: id }, 'and it is not given up');
	for (const stale of [{ hostname: 'another-container' }, { createdAt: Date.now() - 3600000 }]) {
		leave(stale);
		assert.equal((await app().make(input)).wallet.id, id);
		assert.equal(fs.existsSync(lock), false);
		fs.rmSync(path.join(data, 'registry.json'));
		layOut(data);
		fs.writeFileSync(marker, JSON.stringify({ regtest: id }));
	}
});

test('a disk whose files do not stay the same is refused, and nothing is left on it', async (t) => {
	const { linkSync, statSync } = fs;
	t.after(() => Object.assign(fs, { linkSync, statSync }));
	const looks = (change) => {
		fs.statSync = (file, options) => {
			const stat = statSync(file, options);
			return String(file).includes('.disk-check') ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, change(stat, file)) : stat;
		};
	};
	const disks = {
		'no birth time': () => looks(() => ({ birthtimeNs: 0n })),
		'a birth time that is the last change': () => looks((stat) => ({ birthtimeNs: stat.ctimeNs })),
		'no date of a change': () => looks(() => ({ ctimeNs: 1n })),
		'no inode': () => looks(() => ({ ino: 0n })),
		'a link that is another file': () => looks((stat, file) => (file.endsWith('-link') ? { ino: stat.ino + 1n } : {})),
		'no links': () => { fs.linkSync = () => { throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' }); }; }
	};
	for (const [what, breaks] of Object.entries(disks)) {
		Object.assign(fs, { linkSync, statSync });
		const before = standIn.inits().length;
		breaks();
		await assert.rejects(app().make(input), refused('DISK_UNSUPPORTED'), what);
		assert.deepEqual(fs.readdirSync(wallets), [ORDINARY.id], what);
		assert.equal(fs.existsSync(marker), false, what);
		assert.equal(standIn.inits().length, before, what);
	}
	Object.assign(fs, { linkSync, statSync });
	fs.writeFileSync(path.join(wallets, '.disk-check-regtest'), 'left by an app that was killed');
	const { wallet } = await app().make(input);
	oneWallet(app(), wallet.id);
});

test('what stands in the way is said before anything is written', async (t) => {
	const wrongChain = await electrum(t, { chain: 'mainnet' });
	const gone = await electrum(t);
	await gone.close();
	const loader = fs.readFileSync(standIn.loader);
	const cases = [
		['ORDINARY_WALLET_FIRST', {}, () => fs.writeFileSync(path.join(data, 'registry.json'), '[]')],
		['REGISTRY_UNREADABLE', {}, () => fs.writeFileSync(path.join(data, 'registry.json'), '[')],
		['ASSETS_UNAVAILABLE', {}, () => fs.rmSync(standIn.loader)],
		['ASSETS_UNAVAILABLE', { network: 'mainnet' }],
		['ASSETS_UNAVAILABLE', { network: 'mainnet', understood: true }],
		['ASSETS_UNAVAILABLE', { network: 'toString' }],
		['ASSETS_UNAVAILABLE', { network: undefined }],
		['NO_ELECTRUM', { electrum: undefined }],
		['ELECTRUM_WRONG_CHAIN', { electrum: wrongChain }],
		['ELECTRUM_UNREACHABLE', { electrum: gone }],
		['BAD_PRIMARY', { primary: 'nobody' }],
		['IROH_UNSUPPORTED', { primary: '02' + '11'.repeat(32) + '@iroh:' + '22'.repeat(32) }],
		['PORCH_UNSUPPORTED', { primary: '02' + '11'.repeat(32) + '@wss://relay.example/v1/p/' + 'a'.repeat(32) }],
		['BAD_NAME', { name: ' \n ' }],
		['NO_PORT', {}, () => { config.childPortMax = config.childPortBase; }]
	];
	const { childPortMax } = config;
	for (const [code, change, prepare = () => {}] of cases) {
		fs.rmSync(data, { recursive: true });
		layOut(data);
		prepare();
		t.mock.method(console, 'error', () => {});
		const before = fs.readdirSync(data).sort();
		const assets = app();
		await assert.rejects(assets.make({ ...input, ...change }), refused(code), code);
		if (code === 'REGISTRY_UNREADABLE') {
			assert.throws(() => assets.overview(), refused(code), 'a list that was not read is not an empty one');
			assert.throws(() => assets.recoveryPhrase('x'), refused(code), 'and nobody knows what is not on it');
		}
		assert.deepEqual(fs.readdirSync(data).filter((name) => !name.includes('.corrupt-')).sort(), before, code);
		assert.deepEqual(others(), [], code);
		fs.writeFileSync(standIn.loader, loader);
		config.childPortMax = childPortMax;
	}
});

test('on mainnet one is made where the engine says that it can, for who says that it is understood', async (t) => {
	const open = engine(path.join(root, 'open'), { onMainnet: true });
	process.env.BEIGNET_BIN = open.bin;
	t.after(() => { process.env.BEIGNET_BIN = standIn.bin; });
	const onMainnet = { ...input, network: 'mainnet', electrum: await electrum(t, { chain: 'mainnet' }) };
	const assets = app();
	assert.deepEqual(assets.networks(), ['regtest', 'mainnet']);
	const nothing = () => {
		assert.deepEqual([fs.existsSync(marker), others(), open.inits(), records()], [false, [], [], []]);
		assert.deepEqual(assets.overview().making, []);
	};
	for (const understood of [undefined, false, null, 'true', 1, {}]) {
		await assert.rejects(assets.make({ ...onMainnet, understood }), refused('NOT_UNDERSTOOD'), String(understood));
		nothing();
	}
	fs.rmSync(open.loader);
	await assert.rejects(assets.make({ ...onMainnet, understood: true }), refused('ASSETS_UNAVAILABLE'), 'nor without the module');
	fs.writeFileSync(open.loader, '');
	nothing();

	// Each who asks is asked, also while it is made, and one that was left half made is finished for nobody else.
	open.says({ init: 'disk full' });
	const understood = assets.make({ ...onMainnet, understood: true });
	assert.deepEqual(assets.overview().making, ['mainnet']);
	await assert.rejects(assets.make(onMainnet), refused('NOT_UNDERSTOOD'));
	await assert.rejects(understood, refused('MAKING_FAILED'));
	const [half] = others();
	open.says({});
	await assert.rejects(app().make(onMainnet), refused('NOT_UNDERSTOOD'));
	assert.deepEqual([others(), open.inits().length], [[half], 1]);
	const { wallet, made } = await app().make({ ...onMainnet, understood: true });
	assert.deepEqual([wallet.id, wallet.network, made], [half, 'mainnet', true]);
	oneWallet(app(), half);
	assert.deepEqual(open.inits()[1].args, ['--network', 'mainnet', '--asset-conversion', '--accept-device-bound']);
	assert.deepEqual(await app().make(onMainnet), { wallet: app().state(half), made: false }, 'one that is there is only answered');
	const again = app();
	assert.equal(again.environment(again.registry.asset(half), '/loader.js').BEIGNET_NETWORK, 'mainnet');
	assert.equal('understood' in records()[0], false);

	assert.equal((await again.make(input)).made, true, 'and one on another network is another wallet, which nobody is asked about');
	assert.deepEqual(open.inits()[2].args, ['--network', 'regtest', '--asset-conversion']);
});
