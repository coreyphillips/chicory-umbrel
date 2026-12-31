'use strict';

/**
 * Run with: npm test (from server/).
 *
 * An asset wallet over its whole life, through the routes of the app's real
 * server: it is ready only while its module says so, says why when it is not,
 * tries again what can pass and not what cannot, and leaves the list only when
 * it holds nothing or can never start here again.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ORDINARY, box, electrum, freePorts, until } = require('./fixtures/stand-in');
const { locked, transaction } = require('./fixtures/stand-in-node');

const PEER = '02' + '11'.repeat(32);
const PRIMARY = PEER + '@127.0.0.1:9735';
const MODULE = 'GET /x/assets/info';
const NOT_LOADED = { status: 503, error: { code: 'EXTENSION_UNAVAILABLE', message: 'Extension "assets" failed: no room' } };
const OTHER_DEVICE = 'New opening signatures require the original wallet device';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const code = (answer) => [answer.status, answer.body.error?.code];

/** An app with one asset wallet that is ready. */
async function ready(t, options, more) {
	const own = await (await box(t, options)).run();
	const { body } = await own.make(more);
	assert.equal(body.ok, true, JSON.stringify(body));
	const { id } = body.result.wallet;
	await own.reaches(id, 'ready');
	return { ...own, own, id, says: (answers) => own.standIn.says(answers), restart: async () => {
		await own.app.stop();
		await own.run();
	} };
}

test('asset wallets', { concurrency: 8 }, async (t) => {
	t.test('made, started, stopped, started again and removed', async (t) => {
		const { own, id, standIn, ask, state, reaches, remove, folder } = await ready(t, {}, { primary: PRIMARY });
		const { app } = own;
		const running = await state(id);
		assert.deepEqual(Object.keys(running), ['id', 'name', 'network', 'electrum', 'primary', 'phrasePending', 'createdAt',
			'wanted', 'running', 'ready', 'reason', 'module']);
		assert.equal(running.running, true);
		assert.equal(running.reason, null);
		assert.equal(running.module.primary.peer, PEER);
		assert.deepEqual((await ask('GET')).body.result, { networks: ['regtest'], making: [], wallets: [running] });
		assert.deepEqual((await app.call('GET', '/api/wallets')).body.result.map((w) => w.id), [ORDINARY.id]);

		const { mnemonic } = (await ask('POST', `/${id}/recovery-phrase`)).body.result;
		assert.equal(mnemonic, fs.readFileSync(path.join(folder(id), 'secrets/mnemonic'), 'utf8'));
		assert.equal((await ask('POST', `/${id}/phrase-saved`)).body.result.phrasePending, false);
		assert.ok(standIn.asked(id).includes('POST /peer/connect'), 'its primary was not connected');

		assert.deepEqual((({ wanted, running, ready, reason }) => ({ wanted, running, ready, code: reason.code, retrying: reason.retrying }))(
			(await ask('POST', `/${id}/stop`)).body.result), { wanted: false, running: false, ready: false, code: 'STOPPED', retrying: false });
		await sleep(300);
		assert.equal(standIn.starts(id), 1);
		await Promise.all([ask('POST', `/${id}/start`), ask('POST', `/${id}/start`)]);
		await reaches(id, 'ready');
		assert.equal(standIn.starts(id), 2);

		assert.deepEqual(code(await remove(id, {})), [400, 'NAME_MISMATCH']);
		assert.deepEqual((await remove(id)).body, { ok: true, result: { deleted: true } });
		assert.deepEqual(code(await ask('GET', '/' + id)), [404, 'NOT_FOUND']);
		assert.deepEqual(own.records().map((rec) => rec.id), [ORDINARY.id]);
		assert.equal(fs.readFileSync(path.join(folder(id), 'secrets/mnemonic'), 'utf8'), mnemonic, 'its folder stays');
		const again = (await own.make()).body.result;
		assert.equal(again.made, true);
		assert.notEqual(again.wallet.id, id);
		await reaches(again.wallet.id, 'ready');
		await app.stop();
		assert.equal(app.output().includes(mnemonic), false);
		assert.equal(spawnSync('pgrep', ['-f', own.standIn.root]).status, 1, 'the end of the app ends its daemons');
	});

	t.test('its daemon is told what is on one list, whatever else is set in the app or on the record', async (t) => {
		const own = await ready(t, { env: { TOR_PROXY_IP: '10.21.21.11', TOR_PROXY_PORT: '9050', BEIGNET_MNEMONIC: 'no',
			BEIGNET_ROUTING_FEE_PPM: '5', BEIGNET_ANNOUNCE_ADDRESSES: 'x', BEIGNET_RECOVERY_MODE: 'quorum' } }, { primary: PRIMARY });
		const { id, standIn, data, endpoint } = own;
		const listed = () => {
			const { PATH, __CF_USER_TEXT_ENCODING, BEIGNET_DAEMON_PORT, ...environment } = standIn.environment(id);
			return environment;
		};
		const base = own.folder(id);
		const expected = {
			HOME: path.join(base, 'engine'), BEIGNET_DATA_DIR: path.join(base, 'data'),
			BEIGNET_API_TOKEN: fs.readFileSync(path.join(base, 'secrets/api_token'), 'utf8'),
			BEIGNET_NETWORK: 'regtest', BEIGNET_ALIAS: 'Dollars', BEIGNET_DAEMON_HOST: '127.0.0.1',
			BEIGNET_ELECTRUM_HOST: endpoint.host, BEIGNET_ELECTRUM_PORT: String(endpoint.port), BEIGNET_ELECTRUM_TLS: 'false',
			BEIGNET_LOG_LEVEL: 'info', BEIGNET_TOR_PROXY: '10.21.21.11:9050', BEIGNET_TOR_PROXY_ONION_ONLY: 'true',
			BEIGNET_EXTENSIONS: standIn.loader, CHICORY_ASSET_PRIMARY: PEER
		};
		assert.deepEqual(listed(), expected);
		await own.own.app.stop();
		const file = path.join(data, 'registry.json');
		const records = JSON.parse(fs.readFileSync(file));
		Object.assign(records.find((rec) => rec.id === id), { networkMode: 'tor', announce: true, publicHost: 'example.org', onchainOnly: true,
			iroh: { enabled: true }, recovery: { mode: 'quorum', guardians: ['x@y'], autoApply: true }, guardianServe: true,
			liquidityProvider: true, jit: { enabled: true }, swaps: { reverse: true }, ffor: { settle: true },
			lfbw: { enabled: true, mode: 'external', primaryUri: PRIMARY, trusted: true } });
		fs.writeFileSync(file, JSON.stringify(records));
		await own.own.run();
		await own.reaches(id, 'ready');
		assert.deepEqual(listed(), expected);
	});

	t.test('until the module says that it runs, the wallet is not ready and is asked nothing else', async (t) => {
		const { own, id, standIn, says, state, reaches } = await ready(t, {}, { primary: PRIMARY });
		await own.app.stop();
		says({ [MODULE]: { role: 'wallet', ready: false, reason: 'ASSETS_STARTING' } });
		const before = standIn.asked(id).length;
		await own.run();
		await reaches(id, 'STARTING');
		await until(async () => (await state(id)).module, 'the first word of the module');
		await sleep(1000);
		const waiting = await state(id);
		assert.deepEqual([waiting.running, waiting.ready, waiting.reason.code, waiting.module.reason], [true, false, 'STARTING', 'ASSETS_STARTING']);
		for (const change of [own.remove(id), own.ask('POST', `/${id}/stop`), own.ask('PATCH', '/' + id, { primary: null })])
			assert.deepEqual(code(await change), [409, 'CHANNELS_UNKNOWN']);
		assert.deepEqual([...new Set(standIn.asked(id).slice(before))], [MODULE]);
		assert.deepEqual(code(await own.app.call('GET', `/wallets/${id}/api/balance`)), [503, 'NOT_READY']);
		says({ [MODULE]: { role: 'primary', ready: true } });
		await sleep(600);
		assert.equal((await state(id)).ready, false, 'a module of another role is not this one');
		says({});
		await reaches(id, 'ready');
		assert.equal((await own.app.call('GET', `/wallets/${id}/api/balance`)).status, 200);
	});

	for (const refusesAlone of [false, true]) {
		const engine = refusesAlone ? 'an engine that refuses by itself' : 'engine 0.47.11';

		t.test(`a module that does not attach, on ${engine}`, async (t) => {
			const { id, standIn, says, state, reaches, reasons, restart } = await ready(t, { refusesAlone });
			says({ [MODULE]: NOT_LOADED });
			await restart();
			const failed = await reaches(id, 'MODULE_FAILED');
			assert.equal(failed.running, refusesAlone, 'only an engine that would have refused may run on without it');
			assert.deepEqual([failed.ready, failed.reason.retrying, failed.module], [false, true, null]);
			assert.match(failed.reason.message, /no room/);
			assert.deepEqual(await reasons(id, reaches(id, 'UPDATE_NEEDED')), ['MODULE_FAILED', 'UPDATE_NEEDED'], 'not that it is starting');
			const lasting = await state(id);
			assert.deepEqual([lasting.running, lasting.reason.retrying, standIn.starts(id)], [refusesAlone, true, 4]);
			await sleep(1000);
			assert.equal((await state(id)).reason.code, 'UPDATE_NEEDED');
			says({});
			await restart();
			await reaches(id, 'ready');
		});

		t.test(`a module whose files are gone, on ${engine}`, async (t) => {
			const { own, id, standIn, says, reaches, reasons, ask } = await ready(t, { refusesAlone });
			await own.app.stop();
			fs.rmSync(standIn.loader);
			await own.run();
			const without = await reaches(id, 'UPDATE_NEEDED');
			assert.deepEqual([without.running, without.ready, without.reason.retrying, standIn.starts(id)], [refusesAlone, false, false, refusesAlone ? 2 : 1]);
			assert.match(without.reason.message, /needs an update of the app/);
			assert.deepEqual((await ask('GET')).body.result.networks, []);
			assert.equal((await ask('POST', `/${id}/recovery-phrase`)).status, 200);
			if (!refusesAlone) return;
			await own.app.stop();
			assert.equal(standIn.environment(id).BEIGNET_EXTENSIONS, undefined);
			const sentence = 'This wallet has 1 asset channel(s) and no extension attached to it can run them, so it was not started';
			says({ start: sentence });
			await own.run();
			const refused = await reaches(id, 'UPDATE_NEEDED');
			assert.deepEqual([refused.running, refused.reason.message, refused.reason.retrying], [false, sentence, false]);
			await ask('POST', `/${id}/start`);
			assert.deepEqual(await reasons(id, reaches(id, 'UPDATE_NEEDED')), ['STARTING', 'UPDATE_NEEDED'], 'the owner sees that a start was tried');
		});
	}

	t.test('a module that does not load is tried again, and heals', async (t) => {
		const { id, says, reaches, restart } = await ready(t);
		// The engine may refuse a start and not end (coreyphillips/beignet#2408).
		says({ start: 'Extension /opt/beignet/assets/loader.js: could not be loaded: broken', stays: true });
		await restart();
		const failed = await reaches(id, 'MODULE_FAILED');
		assert.deepEqual([failed.running, failed.reason.retrying], [false, true]);
		assert.match(failed.reason.message, /could not be loaded/);
		says({});
		await reaches(id, 'ready');
	});

	t.test('a module whose own start keeps failing says so, and its daemon is left alone', async (t) => {
		const { id, says, standIn, reaches } = await ready(t);
		const info = { role: 'wallet', ready: false, reason: 'ASSETS_STARTING', failing: [{ step: 'start', code: 'WALLET_ERROR', since: 1 }] };
		says({ [MODULE]: info });
		const failed = await reaches(id, 'MODULE_FAILED');
		assert.deepEqual([failed.running, failed.reason.retrying, failed.module.failing], [true, true, info.failing]);
		says({ [MODULE]: { ...info, failing: [{ ...info.failing[0], step: 'another' }] } });
		await reaches(id, 'STARTING');
		says({});
		await reaches(id, 'ready');
		assert.equal(standIn.starts(id), 1);
	});

	t.test('a module that stops, a daemon that hangs and one that ends are not ready at once', async (t) => {
		const { own, id, says, reaches } = await ready(t);
		const shut = async () => assert.deepEqual(code(await own.app.call('GET', `/wallets/${id}/api/channels`)), [503, 'NOT_READY']);
		says({ [MODULE]: 'silence' });
		assert.equal((await reaches(id, 'NOT_ANSWERING')).running, false);
		await shut();
		says({});
		await reaches(id, 'ready');
		says({ [MODULE]: 'exit' });
		assert.equal((await reaches(id, 'START_FAILED')).running, false);
		await shut();
		says({});
		await reaches(id, 'ready');
		says({ [MODULE]: NOT_LOADED });
		assert.equal((await reaches(id, 'MODULE_FAILED')).running, false);
		await shut();
	});

	t.test('it waits for an Electrum server that is away', async (t) => {
		const { own, id, endpoint, close, open, reaches, reasons, standIn, remove, ask } = await ready(t);
		await own.app.stop();
		await close();
		await own.run();
		const waiting = await reaches(id, 'ELECTRUM_UNREACHABLE');
		assert.deepEqual([waiting.running, waiting.reason.retrying, standIn.starts(id)], [false, true, 1]);
		assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN']);
		assert.deepEqual(code(await ask('POST', `/${id}/stop`)), [409, 'CHANNELS_UNKNOWN'], 'nobody can say that it has no channel');
		assert.deepEqual(await reasons(id, sleep(6000)), ['ELECTRUM_UNREACHABLE'], 'also while it asks again');
		await open(endpoint.port);
		await reaches(id, 'ready');
	});

	t.test('name, server and primary can be changed, the primary only without a channel', async (t) => {
		const { own, id, standIn, says, ask, reaches } = await ready(t);
		const { close, open, ...other } = await electrum(t);
		const edit = (body) => ask('PATCH', '/' + id, body);
		assert.equal((await edit({ name: 'Euros', electrum: other })).body.result.name, 'Euros');
		await reaches(id, 'ready');
		const { BEIGNET_ALIAS, BEIGNET_ELECTRUM_PORT } = standIn.environment(id);
		assert.deepEqual([BEIGNET_ALIAS, BEIGNET_ELECTRUM_PORT], ['Euros', String(other.port)]);
		const wrong = await electrum(t, { chain: 'mainnet' });
		assert.deepEqual(code(await edit({ electrum: { host: wrong.host, port: wrong.port } })), [400, 'ELECTRUM_WRONG_CHAIN']);
		for (const body of [{ network: 'mainnet' }, { lfbw: {} }, { wanted: false }, { name: 'x', assets: false }])
			assert.deepEqual(code(await edit(body)), [400, 'BAD_EDIT'], JSON.stringify(body));
		says({ 'GET /channels': [{ state: 'NORMAL' }] });
		assert.deepEqual(code(await edit({ primary: PRIMARY })), [409, 'WALLET_HAS_CHANNELS']);
		assert.deepEqual(code(await ask('POST', `/${id}/stop`)), [409, 'WALLET_HAS_CHANNELS']);
		assert.equal((await edit({ name: 'Francs', primary: null })).status, 200, 'the same primary is no change');
		await reaches(id, 'ready');
		says({});
		assert.equal((await edit({ primary: PRIMARY })).body.result.primary, PRIMARY);
		await reaches(id, 'ready');
		assert.equal(standIn.environment(id).CHICORY_ASSET_PRIMARY, PEER);
		assert.equal(own.records()[1].name, 'Francs');
	});

	t.test('while its daemon ends, it is not ready and says why', async (t) => {
		const { own, id, says, ask, reaches, reasons } = await ready(t);
		says({ ending: 700 });
		const during = async (change) => {
			const balance = async () => {
				await sleep(300);
				return code(await own.app.call('GET', `/wallets/${id}/api/balance`));
			};
			const [seen, shut] = await Promise.all([reasons(id, change), balance()]);
			assert.deepEqual(shut, [503, 'NOT_READY']);
			assert.equal((await change).status, 200);
			return seen.filter((reason) => reason !== 'ready');
		};
		assert.deepEqual(await during(ask('PATCH', '/' + id, { name: 'Dollars' })), ['STARTING']);
		await reaches(id, 'ready');
		assert.deepEqual(await during(ask('POST', `/${id}/stop`)), ['STOPPED']);
	});

	t.test('while the app ends, it is ready no longer than its own daemon runs', async (t) => {
		const own = await box(t);
		const [ordinary] = own.records();
		const running = { ...ordinary, port: await freePorts(t), electrum: own.endpoint, running: true };
		fs.writeFileSync(path.join(own.data, 'registry.json'), JSON.stringify([running]));
		for (const dir of ['home', 'data']) fs.mkdirSync(path.join(own.folder(ORDINARY.id), dir));
		own.standIn.says({ ending: 4000 }, ORDINARY.id);
		await own.run();
		const { id } = (await own.make()).body.result.wallet;
		await own.reaches(id, 'ready');
		await until(() => own.standIn.asked(ORDINARY.id).length, 'the daemon that ends late');
		const ended = own.app.stop();
		assert.equal((await own.reaches(id, 'STARTING')).running, false);
		await ended;
	});

	t.test('removal waits until every channel is over and nothing is left', async (t) => {
		const { own, id, says, remove, state, restart, reaches, standIn } = await ready(t);
		const { chain } = own;
		const deposit = chain.deposit(100000);
		const funding = transaction([{ txid: deposit, vout: 0 }], [[locked('channel'), 90000]]);
		const over = { channelId: 'c1', state: 'CLOSED', fundingTxid: funding.getId(), fundingOutputIndex: 0, localBalanceSats: 500 };
		chain.send(funding);
		chain.mine();
		const refused = async (answers) => {
			says(answers);
			return code(await remove(id));
		};
		assert.deepEqual(await refused({ 'GET /channels': [over] }), [409, 'CHANNEL_CLOSING'], 'its engine says so, and the chain does not');
		chain.send(transaction([{ txid: funding.getId(), vout: 0 }], [[locked('primary'), 80000]]));
		chain.mine(5);
		assert.deepEqual(await refused({ 'GET /channels': [over] }), [409, 'CHANNEL_CLOSING']);
		chain.mine();
		const held = { unit: null, channel: null, onChain: { assets: [], reason: null }, othersClosing: 0 };
		const no = { status: 500, error: { code: 'X', message: 'x' } };
		for (const [expected, answers] of [
			['WALLET_HAS_CHANNELS', { 'GET /channels': [over, { state: 'NORMAL' }] }],
			...['ERRORED', 'AWAITING_REESTABLISH', 'SHUTTING_DOWN', 'x'].map((state) => ['WALLET_HAS_CHANNELS', { 'GET /channels': [{ state }] }]),
			['CHANNELS_UNKNOWN', { 'GET /channels': [{ ...over, fundingTxid: 'ff'.repeat(32) }] }],
			['CHANNELS_UNKNOWN', { 'GET /channels': no }],
			['CHANNELS_UNKNOWN', { 'GET /channels': {} }],
			['COINS_UNKNOWN', { 'POST /wallet/refresh': no }],
			['COINS_UNKNOWN', { 'GET /balance': no }],
			['COINS_UNKNOWN', { 'GET /balance': {} }],
			['COINS_UNKNOWN', { 'GET /x/assets/state': no }],
			['COINS_UNKNOWN', { 'GET /x/assets/state': { ...held, onChain: { assets: null, reason: 'x' } } }],
			['WALLET_HAS_COINS', { 'GET /balance': { onchain: 1000 } }],
			['WALLET_HAS_COINS', { 'GET /balance': { onchain: 0, unsettledSats: 1000 } }],
			['WALLET_HAS_COINS', { 'GET /balance': { onchain: 0, splicingSats: 1000 } }],
			['WALLET_HAS_ASSETS', { 'GET /x/assets/state': { ...held, onChain: { assets: [{ assetId: 'aa', units: '1' }], reason: null } } }],
			['WALLET_HAS_COINS', { 'GET /x/assets/state': { ...held, othersClosing: 1 } }],
			['WALLET_HAS_COINS', { 'GET /x/assets/state': { ...held, unit: 'aa', channel: { state: 'closing', held: false, closing: true } } }],
			['WALLET_HAS_COINS', { 'GET /x/assets/state': { ...held, send: { maxUnits: null, reason: 'SEVERAL_CHANNELS' } } }]
		]) {
			assert.deepEqual(await refused(answers), [409, expected], JSON.stringify(answers));
		}
		const { ready: still } = await state(id);
		assert.equal(still, true);
		says({ [MODULE]: NOT_LOADED });
		await restart();
		await reaches(id, 'MODULE_FAILED');
		assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN']);
		// The module may go on waiting for a channel of which the chain says that it is over.
		// How many channels the engine does not know is no figure in sats.
		says({ 'GET /channels': [over], 'GET /balance': { onchain: 999, unknownBalanceChannels: 1 }, 'GET /x/assets/state': { ...held, othersClosing: 1 } });
		await reaches(id, 'ready');
		assert.equal((await remove(id)).status, 200);
		const last = standIn.asked(id).filter((line) => line !== MODULE).slice(-5);
		assert.deepEqual(last, ['GET /channels', 'GET /transactions', 'POST /wallet/refresh', 'GET /balance', 'GET /x/assets/state'],
			'the chain is read before the coins');
		assert.deepEqual(own.records().map((rec) => rec.id), [ORDINARY.id]);
	});

	t.test('a change that does not reach the disk is none', async (t) => {
		const { own, id, data, ask, state, remove, standIn } = await ready(t);
		const inTheWay = path.join(data, 'registry.json.tmp');
		fs.mkdirSync(inTheWay);
		const before = await state(id);
		for (const change of [() => ask('PATCH', '/' + id, { name: 'Euros' }), () => ask('POST', `/${id}/phrase-saved`),
			() => ask('POST', `/${id}/stop`), () => remove(id)]) {
			assert.equal((await change()).status, 500);
			assert.deepEqual(await state(id), before);
		}
		assert.equal(standIn.starts(id), 1);
		fs.rmdirSync(inTheWay);
		assert.equal((await remove(id)).status, 200);
		assert.deepEqual(own.records().map((rec) => rec.id), [ORDINARY.id]);
	});

	t.test('a wallet whose files are copies is not tried again, and can be removed', async (t) => {
		const { own, id, says, standIn, state, reaches, ask, remove, folder } = await ready(t);
		await own.app.stop();
		const files = path.join(folder(id), 'data');
		fs.cpSync(files, files + '-copy', { recursive: true });
		fs.rmSync(files, { recursive: true });
		fs.renameSync(files + '-copy', files);
		says({ start: OTHER_DEVICE, 'GET /channels': [{ state: 'NORMAL' }] });
		await own.run();
		const lost = await reaches(id, 'CANNOT_START_HERE');
		assert.deepEqual([lost.wanted, lost.running, lost.reason.retrying], [true, false, false]);
		await sleep(2500);
		assert.equal(standIn.starts(id), 2);
		assert.equal((await ask('POST', `/${id}/recovery-phrase`)).status, 200, 'its words can still be read');
		await ask('POST', `/${id}/start`);
		await reaches(id, 'CANNOT_START_HERE');
		assert.equal(standIn.starts(id), 3, 'the owner can ask once more');
		assert.equal((await ask('POST', `/${id}/stop`)).status, 200);
		assert.equal((await state(id)).reason.code, 'CANNOT_START_HERE');
		assert.deepEqual(code(await remove(id, { name: 'Dollar' })), [400, 'NAME_MISMATCH']);
		assert.equal((await remove(id)).status, 200);
		assert.ok(fs.existsSync(files), 'its folder stays');
	});

	t.test('a wallet that only another version can run is not tried again, and stays on the list', async (t) => {
		const { own, id, says, standIn, reaches, restart, ask, remove } = await ready(t);
		says({ start: 'Final wallet binding does not match' });
		await restart();
		const refused = await reaches(id, 'UPDATE_NEEDED');
		assert.deepEqual([refused.wanted, refused.running, refused.reason.retrying], [true, false, false]);
		await sleep(2500);
		assert.equal(standIn.starts(id), 2);
		assert.deepEqual(code(await ask('POST', `/${id}/stop`)), [409, 'CHANNELS_UNKNOWN']);
		assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN']);
		assert.equal(own.records()[1].wanted, true);
		says({});
		await restart();
		await reaches(id, 'ready');
	});

	t.test('on mainnet it is made for who understands what can be lost, and a version without mainnet leaves it as it is', async (t) => {
		const own = await (await box(t, { onMainnet: true, refusesAlone: true, server: { chain: 'mainnet' } })).run();
		const { ask, standIn, reaches, remove, folder, says = standIn.says } = own;
		const listed = async () => (await ask('GET')).body.result;
		assert.deepEqual((await listed()).networks, ['regtest', 'mainnet']);
		const more = { network: 'mainnet' };
		assert.deepEqual(code(await own.make(more)), [409, 'NOT_UNDERSTOOD']);
		assert.deepEqual([own.records().length, standIn.inits().length, (await listed()).making], [1, 0, []]);
		const { made, wallet: { id } } = (await own.make({ ...more, understood: true })).body.result;
		assert.equal(made, true);
		const { network, module } = await reaches(id, 'ready');
		assert.deepEqual([network, module.network, standIn.environment(id).BEIGNET_NETWORK], ['mainnet', 'mainnet', 'mainnet']);
		assert.deepEqual(code(await own.make(more)), [200, undefined], 'one that is there is only answered');

		await own.app.stop();
		const files = () => fs.readdirSync(folder(id), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
			.map(({ parentPath, name }) => [name, fs.statSync(path.join(parentPath, name)).mtimeMs]).sort();
		const before = [files(), own.records()];
		fs.writeFileSync(path.join(path.dirname(standIn.bin), '../lightning/channel/auxiliary-api.js'),
			"exports.AUXILIARY_CHANNELS_API = { version: 1, surfaces: ['finalProviderRequired:v1'], declared: [] };");
		says({ start: 'Final wallet requires regtest, encrypted local SQLite and full database backup' });
		await own.run();
		const shut = await reaches(id, 'UPDATE_NEEDED');
		assert.deepEqual([shut.wanted, shut.running, shut.reason.retrying, (await listed()).networks], [true, false, false, ['regtest']]);
		await sleep(2500);
		assert.equal(standIn.starts(id), 2, 'it is not asked again and again');
		assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN'], 'nobody can say that it holds nothing');
		assert.deepEqual([files(), own.records()], before);
	});

	t.test('the same sentence about its own files, a lock and a full disk are tried again', async (t) => {
		const { id, says, standIn, state, reaches, restart, remove } = await ready(t);
		says({ start: [undefined, OTHER_DEVICE, 'Another beignet instance (pid 7 on x) is already using this wallet', 'ENOSPC: no space left on device'] });
		await restart();
		for (const starts of [2, 3, 4]) {
			const failed = await reaches(id, 'START_FAILED');
			assert.equal(failed.reason.retrying, true);
			assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN'], 'it may still have a channel');
			if (starts === 4) break;
			while (standIn.starts(id) <= starts) await sleep(50);
		}
		await reaches(id, 'ready');
		assert.equal(standIn.starts(id), 5);
		assert.equal((await state(id)).reason, null);
	});

	t.test('what an app from before asset wallets changed is put back', async (t) => {
		const { own, id, reaches, records, data, standIn } = await ready(t);
		await own.app.stop();
		const [, before] = records();
		assert.deepEqual([before.running, before.restoreHold], [false, true], 'such an app leaves a held wallet alone');
		const { restoreHold, ...changed } = before;
		fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify([records()[0], { ...changed, running: true }]));
		await own.run();
		await reaches(id, 'ready');
		assert.deepEqual(records()[1], before);
		assert.equal(standIn.starts(id), 2, 'and it runs once');
	});
});

test('what lasts is told from what passes', async (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-asset-verdict-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const { AssetWallets } = require('./asset-wallets');
	const { filesDigest } = require('./asset-maker');
	const p = { base: root, data: path.join(root, 'data') };
	fs.mkdirSync(p.data);
	for (const end of ['', '.opening-signer']) fs.writeFileSync(path.join(p.data, 'regtest.db' + end), '');
	const rec = { id: 'w', network: 'regtest', assets: true, files: filesDigest(p, 'regtest') };
	const make = () => {
		const runtime = {};
		const assets = new AssetWallets({ registry: { asset: () => rec, assetList: () => [rec] }, paths: () => p, runtimeState: () => runtime });
		assets._again = (id, rt, ms) => { assets.waits = ms; };
		const rt = assets._live('w');
		return { assets, fails: async (said) => {
			assets.waits = null;
			await assets._failed(rec, rt, said);
			return [rt.asset.reason.code, assets.waits];
		} };
	};

	await t.test('a wallet of a later version is not tried again, on whichever network it is', async () => {
		for (const said of ['Final wallet requires regtest, encrypted local SQLite and full database backup',
			'Final wallet requires regtest, or mainnet with assetConversion, encrypted local SQLite and full database backup',
			'Expected the enrolled signet final wallet identity', 'This final wallet generation requires mainnet', 'Final wallet binding does not match'])
			assert.deepEqual(await make().fails(said), ['UPDATE_NEEDED', null], said);
	});

	await t.test('the refusal of its own files is for good only when it stays and the disk works', async (t) => {
		const { assets, fails } = make();
		for (const ms of [2000, 4000, 8000, 16000]) assert.deepEqual(await fails(OTHER_DEVICE), ['START_FAILED', ms]);
		const link = t.mock.method(fs, 'linkSync', () => { throw new Error('no space left on device'); });
		assert.deepEqual(await fails(OTHER_DEVICE), ['START_FAILED', 30000]);
		link.mock.restore();
		assert.deepEqual((await fails(OTHER_DEVICE))[0], 'CANNOT_START_HERE');
		assert.deepEqual(fs.readdirSync(p.data).sort(), ['regtest.db', 'regtest.db.opening-signer']);
		assert.equal(assets.state('w').reason.retrying, false);
		const other = make();
		for (let i = 0; i < 4; i++) await other.fails(OTHER_DEVICE);
		assert.deepEqual(await other.fails('something else'), ['START_FAILED', 30000]);
	});

	await t.test('a signer that is gone is for good, one that cannot be looked at is not', async (t) => {
		const { statSync } = fs;
		const stat = t.mock.method(fs, 'statSync', (file, ...rest) => {
			if (String(file).endsWith('.opening-signer')) throw Object.assign(new Error('io'), { code: 'EIO' });
			return statSync(file, ...rest);
		});
		assert.deepEqual(await make().fails(OTHER_DEVICE), ['START_FAILED', 2000]);
		stat.mock.restore();
		fs.rmSync(path.join(p.data, 'regtest.db.opening-signer'));
		assert.deepEqual((await make().fails(OTHER_DEVICE))[0], 'CANNOT_START_HERE');
	});
});
