'use strict';

/**
 * Run with: npm test (from server/).
 *
 * An asset wallet from a paired phone: what the phone may ask and what that asks
 * of the wallet, how an older phone is kept out, and that whatever is lost or
 * stops, one press makes one switch and one payment.
 */
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAssetPhones } = require('./asset-phone');
const { scopedFetch } = require('./controller-wallet');
const { PEER, bench } = require('./fixtures/bench');
const { wherever } = require('./fixtures/lives');
const { DEVICE, HOST, SCOPE, phoneOf, scans } = require('./fixtures/phone');
const { ORDINARY, box, until } = require('./fixtures/stand-in');
const { transaction } = require('./fixtures/stand-in-node');
const { invoiceOf } = require('./fixtures/stand-in-payments');
const { ASSET, BITCOIN, UNIT } = require('./fixtures/stand-in-switch');
const { PhonePairing } = require('./phone-pairing');
const engineRoutes = require('./fixtures/asset-fence-routes.json');
const { ReceiptObserver } = require('./receipt-observer.ts');

const READ = 'read';
const SPEND = 'spend';
const HASH = 'ab'.repeat(32);
const ID = 'cd'.repeat(32);
const DEPOSIT = 300000;
const MINUTE = 60000;
const QUOTE = 'POST /x/assets/switch/quote';
const START = 'POST /x/assets/switch/start';
const PAYS = ['POST /invoice/pay-safe', 'POST /invoice/pay-all', 'POST /x/assets/send'];

/** What a phone may ask, with the right it takes: of a wallet as there are today, and of an asset wallet. */
const ACTIONS = [
	['snapshot', [], READ, READ],
	['quoteReceive', [{}], READ, READ],
	['receive', [{ id: ID }], READ, READ],
	['getReceiveStatus', [{ paymentHash: HASH }], READ, READ],
	['quoteMax', [{ request: 'x' }], SPEND, SPEND],
	['prepareSend', [{ request: 'x' }], SPEND, SPEND],
	['send', [{ id: ID }], SPEND, SPEND],
	['importReceiveRequest', ['bitcoin:x'], READ, null],
	['listAssets', [], null, READ],
	['canConvert', [null], null, READ],
	['getConversion', [ID], null, READ],
	['quoteConversion', [{ to: null }], null, SPEND],
	['convert', [{ id: ID }], null, SPEND]
];

const invoice = invoiceOf({ sats: 1000 });
/** Every route behind these for an asset wallet, with the right it takes and what it is asked with. */
const ROUTES = [
	...['info', 'balance', 'liquidity', 'channels', 'utxos', 'peers', 'payments', 'invoices', 'transactions', 'receive/requests',
		'x/assets/state', 'x/assets/assets'].map((route) => ['GET /' + route, READ]),
	...['payment', 'x/assets/receive', 'x/assets/send'].map((route) => ['GET /' + route, READ, { paymentHash: HASH }]),
	['GET /x/assets/history', READ, { before: '1000000000000.1', limit: '100' }],
	['GET /x/assets/switch', READ, { to: ASSET }],
	['GET /x/assets/switch/status', READ, { id: ID }],
	['POST /invoice/decode', READ, { bolt11: invoice }],
	['POST /invoice/create', READ, { amountSats: 1000, description: 'Coffee', expirySecs: 600 }],
	['POST /receive/requests', READ, { request: {} }],
	['POST /x/assets/receive/quote', READ, { assetId: ASSET, amountUnits: '500' }],
	['POST /x/assets/receive', READ, { quoteId: ID, description: '' }],
	['POST /payment/estimate', SPEND, { bolt11: invoice, amountSats: 1000 }],
	['POST /invoice/pay-all/quote', SPEND, { bolt11: invoice, maxFeeMsat: '50000' }],
	['POST /invoice/pay-safe', SPEND, { bolt11: invoice, amountSats: 1000, maxFeeSats: 5 }],
	['POST /invoice/pay-all', SPEND, { bolt11: invoice, debitMsat: '9000000', maxFeeMsat: '50000' }],
	['POST /x/assets/send/quote', SPEND, { request: invoice, amountUnits: '100' }],
	['POST /x/assets/send', SPEND, { quoteId: ID, maxUnits: '102' }],
	['POST /x/assets/switch/quote', SPEND, { to: ASSET }],
	['POST /x/assets/switch/start', SPEND, { quoteId: ID }]
];

/** What a phone may reach of a wallet as there are today. */
const TODAY = {
	[READ]: [
		...['info', 'balance', 'liquidity', 'channels', 'utxos', 'peers', 'payments', 'payment', 'invoices', 'transactions', 'receive/requests',
			'receive/offline', 'direct-funding/received', 'channel-send/list', 'fees/estimates', 'primaries', 'receive/quote', 'jit/quote',
			'receive/onchain', 'drain'].map((route) => 'GET /' + route),
		...['address/new', 'invoice/decode', 'invoice/create', 'jit/invoice', 'receive/requests', 'direct-funding/request'].map((route) => 'POST /' + route)
	],
	[SPEND]: ['invoice/pay-all/quote', 'payment/estimate', 'channel/splice-quote', 'channel-send/quote', 'invoice/pay-all', 'invoice/pay-safe',
		'channel/splice-out', 'channel-send/execute', 'direct-funding/send'].map((route) => 'POST /' + route)
};
/** Every route of the engine, its module and this app, and each of them by another method. */
const EVERY = [...new Set([...engineRoutes['let through'], ...engineRoutes.refused, ...TODAY[READ], ...TODAY[SPEND], ...ROUTES.map(([route]) => route)]
	.flatMap((route) => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => method + ' ' + route.split(' ')[1])))];

/** The time that the tests move, for wallet-core's steady clock too. */
const clock = (t, ...more) => {
	mock.timers.enable({ apis: ['Date', ...more], now: 1e12 });
	t.after(() => mock.timers.reset());
	t.mock.method(performance, 'now', () => Date.now());
};

/** A wallet whose channel is open and has bitcoin in it, with a phone. */
async function opened(own, sats = DEPOSIT) {
	await own.step();
	own.chain.deposit(sats);
	await own.block();
	await own.block(3);
	await own.until(({ channel }) => channel?.step === 'open' && channel.theirsSats > 0);
}
/** The same, and enough of it spent that there is room to be paid. */
async function spent(own) {
	await opened(own);
	own.pays(own.disk().openings[0].id, 50000);
}
/** The same with the asset in it, switched on the page. */
async function dollars(own) {
	await opened(own);
	const { switching } = await own.offer();
	await own.turn(switching.id);
	await own.block(3);
	await own.until(({ channel }) => channel.asset && channel.step === 'open');
}
async function paired(t, { says = { primary: true }, holds = opened, spend = true } = {}) {
	const own = bench(says);
	await holds(own);
	return { own, phone: await phoneOf(t, own).pair(spend) };
}

const allowed = () => {};
/** One request of the client's to the wallet, as `door` answers it, and what the daemon was asked for it. */
async function through(own, authorize, route, given = {}, at = '/wallets/w/api') {
	const door = createAssetPhones(own.assets).door({ walletId: 'w', authorize });
	const [method, name] = route.split(' ');
	const query = method === 'GET' && Object.keys(given).length ? '?' + new URLSearchParams(given) : '';
	const before = own.events.length;
	const response = await door(at + name + query, { method, ...(method !== 'GET' && { body: JSON.stringify(given) }) });
	await own.assets.turns.get('w')?.catch(() => {});
	const { ok, result, error } = await response.json();
	assert.equal(response.ok, ok);
	return { result, error: error && (error.extension?.code ?? error.code), message: error?.message, asked: own.events.slice(before) };
}
const names = (events) => events.map(({ what }) => what);

test('a phone may ask what is on the list, and nothing else', async (t) => {
	const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-phones-')), 'pairing.json');
	t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
	const wallets = { o: { id: 'o', name: 'Spending', network: 'regtest', nodeId: 'node' }, w: { id: 'w', name: 'Dollars', network: 'regtest', assets: true, files: 'files' } };
	const registry = { get: (id) => (wallets[id]?.assets ? undefined : wallets[id]), asset: (id) => (wallets[id]?.assets ? wallets[id] : undefined) };
	const { createHostWalletClient } = await import('../web/platform/walletClient.ts');
	const client = createHostWalletClient({ walletId: 'w', fetch: () => assert.fail() });
	const others = new Set(['getMnemonic', '__proto__', 'then']);
	for (let of = client; of !== null; of = Object.getPrototypeOf(of)) Object.getOwnPropertyNames(of).forEach((name) => others.add(name));
	for (const [action] of ACTIONS) assert.ok(others.delete(action), action);
	const list = [...ACTIONS, ...[...others].map((name) => [name, [], null, null])];

	for (const [walletId, column] of [['o', 2], ['w', 3]]) for (const spend of [false, true]) {
		const answers = new Proxy({}, { get: (_, action) => (action === 'then' ? undefined : () => ({ action })) });
		const pairing = new PhonePairing({ manager: { registry }, file, createClient: () => answers });
		pairing.key();
		pairing.delivery = { revoke: async () => {} };
		const ask = (payload) => pairing.dispatch(DEVICE, { walletId, network: 'regtest', units: 1, ...payload });
		const invite = new URL(pairing.invite(walletId, HOST).uri).searchParams.get('invite');
		const { code } = await ask({ op: 'claim', invite, label: 'Phone' });
		pairing.approve(walletId, { deviceId: DEVICE, code, spend });
		for (const [action, args, ...rights] of list) {
			const right = rights[column - 2];
			const expected = !right ? 'UNSUPPORTED_ACTION' : right === SPEND && !spend ? 'SPEND_DISABLED' : action;
			const said = await ask({ op: 'wallet', action, args }).then((answer) => answer.action, ({ code: refusal }) => refusal);
			assert.equal(said, expected, `${action} of ${walletId}, spend ${spend}`);
		}
		await pairing.revoke(walletId, DEVICE);
	}
});

test('the routes behind a wallet of today are what they were', () => {
	const rights = [];
	const door = scopedFetch({ walletId: 'o', origin: () => 'http://127.0.0.1:1', authorize: (spend) => rights.push(spend ? SPEND : READ), fetch: () => 'asked' });
	for (const route of EVERY) {
		const [method, at] = route.split(' ');
		const right = [READ, SPEND].find((one) => TODAY[one].includes(route));
		const ask = () => door('/wallets/o/api' + at, { method });
		if (!right) assert.throws(ask, { code: 'UNSUPPORTED_ACTION' }, route);
		else assert.deepEqual([ask(), rights.pop()], ['asked', right], route);
	}
});

test('the routes behind an asset wallet', async (t) => {
	clock(t);
	const inBitcoin = bench({ primary: true });
	await opened(inBitcoin);
	const readOnly = (spend) => { if (spend) throw Object.assign(new Error('No.'), { code: 'SPEND_DISABLED', status: 403, public: true }); };

	await t.test('each on the list reaches the daemon with the right it takes', async () => {
		for (const [route, right, given] of ROUTES) {
			const { asked, error } = await through(inBitcoin, allowed, route, given);
			const known = { 'GET /receive/requests': [], 'POST /receive/requests': [], [START]: ['GET /x/assets/switch/status'] }[route] ?? [route];
			for (const one of known) assert.ok(names(asked).includes(one), `${route} asks ${names(asked)}`);
			assert.notEqual(error, 'UNSUPPORTED_ACTION', route);
			await inBitcoin.ask(({ switches, registry }) => (registry.asset('w').switching ? switches.forget('w', registry.asset('w').switching) : Promise.resolve()));
			const without = await through(inBitcoin, readOnly, route, given);
			if (right === READ) assert.notEqual(without.error, 'SPEND_DISABLED', route);
			else assert.deepEqual([without.error, without.asked], ['SPEND_DISABLED', []], route);
		}
	});
	await t.test('nobody waits for a turn to hear that it lacks the right', async () => {
		let ends;
		const other = inBitcoin.assets._turn('w', () => new Promise((end) => { ends = end; }));
		const door = createAssetPhones(inBitcoin.assets).door({ walletId: 'w', authorize: readOnly });
		try {
			for (const [route, right, given] of ROUTES) if (right === SPEND) {
				const [method, at] = route.split(' ');
				const response = await Promise.race([door('/wallets/w/api' + at, { method, body: JSON.stringify(given) }), new Promise(setImmediate)]);
				assert.ok(response, `${route} waited`);
				const { error } = await response.json();
				assert.equal(error.extension?.code ?? error.code, 'SPEND_DISABLED', route);
			}
		} finally {
			ends();
			await other;
		}
	});
	await t.test('every other one is refused, and nothing is asked', async () => {
		for (const route of EVERY) {
			if (ROUTES.some(([one]) => one === route)) continue;
			const { asked, error } = await through(inBitcoin, allowed, route);
			assert.deepEqual([error, asked], ['UNSUPPORTED_ACTION', []], route);
		}
	});
	await t.test('and so is what only resembles one', async () => {
		for (const at of ['/%62alance', '//balance', '/balance/', '/./balance', '/x/../balance', '/BALANCE', '/v1/balance', '/balance;x', '/balance%00', '/x%2Fassets%2Fstate', '',
			'/x/assets/switch/../state', '/x/assets/primary', '/constructor', '/__proto__'])
			for (const method of ['GET', 'POST']) {
				const { asked, error } = await through(inBitcoin, allowed, `${method} ${at}`);
				assert.deepEqual([error, asked], ['UNSUPPORTED_ACTION', []], `${method} ${at}`);
			}
		for (const at of ['/wallets/o/api', '/wallets/w/API', '/wallets//w/api', '/wallets/%77/api', '/api/wallets/w', '/api/asset-wallets/w', 'http://127.0.0.1:1/wallets/w/api', '']) {
			const { asked, error } = await through(inBitcoin, allowed, 'GET /balance', {}, at);
			assert.deepEqual([error, asked], ['UNSUPPORTED_ACTION', []], at);
		}
		for (const [at, method] of [['/api/wallets/w', 'DELETE'], ['/api/wallets/w', 'PATCH'], ['/api/wallets', 'GET'], ['/api/wallets/o', 'GET'], ['/api/config', 'POST'],
			['/api/wallets/w/recovery-phrase', 'POST'], ['/api/wallets/w/activity', 'POST']]) {
			const { asked, error } = await through(inBitcoin, allowed, method + ' ', {}, at);
			assert.deepEqual([error, asked], ['UNSUPPORTED_ACTION', []], `${method} ${at}`);
		}
	});
	await t.test('a field that is not named, is missing or has another form stops it', async () => {
		const wrong = {
			paymentHash: ['', HASH.slice(1), HASH.toUpperCase(), '../' + HASH, HASH + '&id=x', 5, null],
			id: ['', 'short', 'x'.repeat(129), '../../../info', 'a b c d e f'], quoteId: ['', 'short', 'x'.repeat(129), 5, null, ['x'.repeat(20)]],
			to: ['', 'Bitcoin', ASSET.slice(1), ASSET.toUpperCase(), '../state', null], assetId: ['', ASSET.slice(1), BITCOIN, null],
			before: ['', 'x'.repeat(257), 'a&limit=5000', 'a b', '\u{e9}'], limit: ['0', '101', '-1', '5.5', '1e2', 'x', ''],
			amountUnits: ['', '01', '-1', '1.5', '1e3', 5, '18446744073709551616', '9'.repeat(21)], maxUnits: ['', '01', 5, '18446744073709551616', null],
			amountSats: ['1000', -1, 1.5, 2100000000000001, 1e300, true], maxFeeSats: ['5', -1, 1.5, null], expirySecs: ['600', 0, 1.5, 1e9],
			maxFeeMsat: [50000, '-1', '01', '1.5', '9'.repeat(20), null], debitMsat: [5, '-1', '1.5', '9'.repeat(20), null],
			bolt11: ['', 'x', 'lnbcrt1 x', 'ln' + 'x'.repeat(12000), '../' + invoice, 5, null], request: ['', 'x', 'bitcoin:' + invoice, 5, null],
			description: [5, 'x'.repeat(257), null, {}]
		};
		const optional = { 'GET /x/assets/history': ['before', 'limit'], 'POST /invoice/create': ['amountSats', 'description', 'expirySecs'], 'POST /x/assets/receive': ['description'],
			'POST /payment/estimate': ['amountSats'], 'POST /invoice/pay-safe': ['amountSats'], 'POST /x/assets/send/quote': ['amountUnits'] };
		for (const [route, , given = {}] of ROUTES) {
			if (route.endsWith('/receive/requests')) continue;
			const refuses = async (body, why) => {
				const { asked, error } = await through(inBitcoin, allowed, route, body);
				assert.deepEqual([error, asked], ['INVALID_PARAMS', []], `${route} with ${why}`);
			};
			for (const more of ['walletId', 'peer', 'timeoutMs', 'satPerVbyte', '__proto__x']) await refuses({ ...given, [more]: '1' }, more);
			for (const [name, value] of Object.entries(given)) {
				const { [name]: left, ...others } = given;
				if (!optional[route]?.includes(name)) await refuses(others, 'no ' + name);
				assert.ok(left !== undefined);
				for (const one of wrong[name]) {
					if (route.startsWith('GET') && typeof one !== 'string') continue;
					await refuses({ ...given, [name]: one }, `${name} ${JSON.stringify(one)}`);
				}
				assert.notEqual(value, undefined);
			}
		}
		const twice = createAssetPhones(inBitcoin.assets).door({ walletId: 'w', authorize: allowed });
		const answer = await (await twice(`/wallets/w/api/payment?paymentHash=${HASH}&paymentHash=${HASH}`, { method: 'GET' })).json();
		assert.equal(answer.error.code, 'INVALID_PARAMS');
	});
	await t.test('what the daemon is asked with is what was checked', async () => {
		for (const [route, , given = {}] of ROUTES) {
			const { asked } = await through(inBitcoin, allowed, route, given);
			const own = asked.find(({ what }) => what === route);
			if (own && route !== QUOTE) assert.deepEqual(own.given, given, route);
		}
	});
});

test('the arguments of an action are checked before anything is asked', async (t) => {
	clock(t);
	const { own, phone } = await paired(t);
	const before = own.events.length;
	for (const [action, ...args] of [
		['snapshot', {}], ['listAssets', null], ['canConvert'], ['canConvert', null, null], ['canConvert', BITCOIN], ['canConvert', ASSET.toUpperCase()], ['canConvert', '../state'], ['canConvert', {}],
		['getConversion'], ['getConversion', null], ['getConversion', 'short'], ['getConversion', ID + '?x=1'], ['getConversion', '../../../../info'], ['getConversion', 'x'.repeat(129)],
		['quoteConversion'], ['quoteConversion', null], ['quoteConversion', {}], ['quoteConversion', { to: BITCOIN }], ['quoteConversion', { to: '../x' }],
		['quoteConversion', { to: null, satPerVbyte: 0.9 }], ['quoteConversion', { to: null, satPerVbyte: 251 }], ['quoteConversion', { to: null, satPerVbyte: '5' }],
		['quoteConversion', { to: null, walletId: 'o' }], ['quoteConversion', [null]],
		['convert'], ['convert', null], ['convert', {}], ['convert', { id: 5 }], ['convert', { id: 'a/../../info' }], ['convert', [ID]],
		['send', {}], ['send', { id: '' }], ['send', ID], ['receive', {}], ['receive', { id: 'a b c d e f g' }],
		['getReceiveStatus', {}], ['getReceiveStatus', { paymentHash: 'x' }], ['getReceiveStatus', { paymentHash: HASH + '/' }],
		...['prepareSend', 'quoteMax'].flatMap((action) => [{}, { request: 5 }, { request: 'x'.repeat(12001) }, { request: 'x', peer: PEER }, { request: 'x', walletId: 'o' },
			{ request: 'x', feeRate: '1' }, { request: 'x', feeRate: 0 }, { request: 'x', feeRate: 401 }].map((input) => [action, input])),
		...[{ amountSats: '5' }, { amountSats: 1.5 }, { amountSats: -1 }, { amountUnits: 5 }, { amountUnits: '01' }, { amountUnits: '1e3' }, { amountUnits: '18446744073709551616' }, { max: 'yes' }]
			.map((input) => ['prepareSend', { request: 'x', ...input }]),
		['quoteMax', { request: 'x', amountSats: 5 }],
		...[{ mode: 'offline' }, { peer: PEER }, { requestId: 'x'.repeat(20) }, { description: 5 }, { description: 'x'.repeat(12001) }, { amountSats: '5' }, { amountUnits: 5 }]
			.map((input) => ['quoteReceive', input])
	]) {
		const { error } = await phone.ask(action, ...args);
		assert.equal(error, 'INVALID_PARAMS', `${action} ${JSON.stringify(args).slice(0, 80)}`);
	}
	for (const args of [undefined, null, 'x', {}]) assert.equal((await phone.say('wallet', { action: 'snapshot', args })).error, 'INVALID_PARAMS');
	assert.deepEqual(own.events.slice(before), []);
});

test('what each action asks of the wallet', async (t) => {
	clock(t);
	const SNAPSHOT = ['info', 'balance', 'liquidity', 'channels', 'utxos', 'peers', 'payments', 'invoices', 'transactions', 'x/assets/state', 'x/assets/history',
		'x/assets/switch/status', 'x/assets/send'].map((route) => 'GET /' + route);
	const REVIEW = ['GET /x/assets/state', 'POST /invoice/decode', 'GET /payment', 'GET /liquidity', 'GET /peers', 'GET /channels', 'POST /payment/estimate',
		'POST /invoice/pay-all/quote', 'POST /x/assets/send/quote'];
	const may = {
		snapshot: [...SNAPSHOT, 'chain'],
		listAssets: ['GET /x/assets/assets'],
		canConvert: ['GET /x/assets/switch'],
		getConversion: ['GET /x/assets/switch/status'],
		quoteReceive: ['GET /x/assets/state', 'GET /channels', 'GET /peers', 'POST /x/assets/receive/quote'],
		receive: ['GET /x/assets/state', 'POST /invoice/create', 'POST /invoice/decode', 'GET /invoice', 'POST /x/assets/receive'],
		getReceiveStatus: ['GET /payments', 'GET /invoices', 'GET /x/assets/receive'],
		quoteMax: REVIEW,
		prepareSend: REVIEW,
		send: ['GET /x/assets/state', 'GET /payment', ...PAYS, 'GET /x/assets/send']
	};
	for (const holds of [spent, dollars]) {
		const { own, phone } = await paired(t, { holds });
		const asks = async (action, ...args) => {
			const before = own.events.length;
			const answer = await phone.ask(action, ...args);
			for (const { what } of own.events.slice(before)) assert.ok(may[action].includes(what), `${action} asks ${what}`);
			assert.equal(answer.error, undefined, `${action}: ${answer.message}`);
			return answer;
		};
		await asks('snapshot');
		await asks('listAssets');
		assert.equal((await asks('canConvert', holds === spent ? ASSET : null)).can, true);
		const request = await asks('receive', await asks('quoteReceive', holds === spent ? { amountSats: 5000 } : { amountUnits: '500' }));
		assert.equal((await asks('getReceiveStatus', request)).phase, 'waiting');
		assert.equal((await asks('send', await asks('prepareSend', { request: invoiceOf({ sats: 1000 }) }))).status, 'completed');
		if (holds === dollars) continue;
		const all = { request: invoiceOf() };
		assert.ok((await asks('quoteMax', all)).amountSats > 0);
		assert.equal((await asks('send', await asks('prepareSend', { ...all, max: true }))).status, 'completed');
	}
});

test('the wallet as a phone reads it', async (t) => {
	clock(t);
	const { own, phone } = await paired(t, { holds: dollars });
	own.writes({ electrum: { host: 'electrum.invalid', port: 50001, tls: false }, port: 3104, createdAt: '2030-01-01', opening: { inputs: ['private'] }, wanted: true });
	await own.step();
	const stored = own.record();
	const snapshot = await phone.ask('snapshot');
	const { lfbw, ...wallet } = snapshot.wallet;
	assert.deepEqual(wallet, { id: 'w', name: 'Dollars', network: 'regtest', status: 'running', assets: true });
	assert.deepEqual(lfbw, { enabled: true, setup: 'ready', primaryPubkey: PEER });
	assert.deepEqual([snapshot.unit, snapshot.assetBalance.totalUnits, snapshot.primary.connected], [UNIT, String(own.disk().openings[0].units), true]);
	// As whole words: a random ID can hold the digits of the port.
	for (const words of ['127.0.0.1', 'electrum.invalid', '3104', 'private', '2030', stored.files]) assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(`\\b${words}\\b`), words);
	assert.deepEqual(own.record(), stored);
});

test('a channel of which nobody knows what is in it is no 0 on the phone', async (t) => {
	clock(t);
	for (const holds of [opened, dollars]) {
		const { own, phone } = await paired(t, { holds });
		const before = own.disk().openings[0];
		const refused = async (why) => {
			const { error, message } = await phone.ask('snapshot');
			assert.deepEqual([error, message], ['CHANNEL_TROUBLE',
				'The data of this wallet is older than its channel, so what is in the channel is not known now. Open this wallet in Chicory on Umbrel to see what to do.'], why);
		};
		own.says.lost = true;
		await own.step();
		await refused('while it stands');
		own.says.ends = 'force';
		await own.step();
		await refused('and while what comes back of it is not here');
		await own.until(({ channel }) => { own.chain.mine(); return !channel; }, { steps: 10 });
		// Nothing comes back of one that held an asset. The coins beside it are there.
		const { balance } = await phone.ask('snapshot');
		assert.ok(holds === opened ? balance.totalSats > before.sats : balance.totalSats === 25000, JSON.stringify(balance));
	}
});

test('an older phone', async (t) => {
	clock(t);
	const { parseControllerInvitation } = await import('./fixtures/released-phone/controllerInvitation.ts');
	const { controllerStatus, controllerWallet } = await import('./fixtures/released-phone/controllerWallet.ts');
	/** The released app on this phone. Its transport answers with the wire's packet or throws its error. */
	const released = (phone, more = {}) => {
		const transport = { request: async (payload) => {
			const answer = await phone.request({ ...payload, ...more });
			if (answer?.error) throw Object.assign(new Error(answer.message), { code: answer.error });
			return answer;
		} };
		const profile = { host: HOST.host, relay: '', ...SCOPE };
		return { transport, status: () => controllerStatus(profile, transport), wallet: controllerWallet(profile, transport, () => true) };
	};

	await t.test('refuses the code of an asset wallet, and reads that of any other', async () => {
		const own = bench({ primary: true });
		await own.step();
		const code = phoneOf(t, own).code();
		assert.equal(new URL(code).searchParams.get('v'), '2');
		assert.throws(() => parseControllerInvitation(code), { code: 'INVALID_INVITATION', message: 'Scan the pairing QR shown in Chicory on Umbrel.' });
		const read = parseControllerInvitation(code.replace('v=2', 'v=1'));
		assert.deepEqual([read.walletId, read.network, read.host, read.addresses], ['w', 'regtest', HOST.host, HOST.addresses]);
	});

	await t.test('is told to update whatever it asks, before anything is looked at', async () => {
		const { own, phone } = await paired(t);
		const { status, transport, wallet } = released(phone);
		const update = { code: 'UPDATE_REQUIRED', message: 'Update Chicory on this phone to use this wallet.' };
		const code = new URL(phone.code().replace('v=2', 'v=1'));
		const before = own.events.length;
		const scope = { walletId: 'w', network: 'regtest' };
		await assert.rejects(transport.request({ op: 'claim', ...scope, invite: code.searchParams.get('invite'), label: 'Chicory on Android' }), update);
		await assert.rejects(status(), update);
		for (const op of ['notifications', 'forget']) await assert.rejects(transport.request({ op, ...scope, subscription: null }), update);
		await assert.rejects(wallet.snapshot(), update);
		await assert.rejects(wallet.prepareSend({ request: invoice }), update);
		await assert.rejects(wallet.quoteMax({ request: invoice }), update);
		await assert.rejects(wallet.quoteReceive({ amountSats: 1000 }), update);
		await assert.rejects(wallet.quoteConversion({ to: null }), update);
		const [review, quote] = [await phone.ask('prepareSend', { request: invoice }), await phone.ask('quoteConversion', { to: ASSET })];
		await assert.rejects(wallet.send(review), update);
		await assert.rejects(wallet.convert(quote), update);
		for (const units of [undefined, null, 0, '1', true, 2]) assert.equal((await phone.request({ op: 'status', ...scope, units })).error, 'UPDATE_REQUIRED');
		assert.deepEqual(own.events.slice(before).filter(({ what }) => [...PAYS, START, 'write'].includes(what)).map(({ what }) => what), ['write'], 'the offer alone');
		assert.equal((await phone.say('status')).state, 'approved');
	});

	await t.test('sends no bitcoin while the wallet holds an asset, is switching, or does not say', async () => {
		const own = bench({ primary: true });
		await opened(own);
		const phone = await phoneOf(t, own).pair();
		const { wallet } = released(phone, { units: 1 });
		const review = await wallet.prepareSend({ request: invoice });
		const most = await wallet.prepareSend({ request: invoiceOf(), max: true });
		const paying = () => own.events.filter(({ what }) => PAYS.includes(what)).length;
		const refuses = async (why, code = 'NOT_IN_BITCOIN') => {
			for (const [route, , given] of ROUTES.filter(([route]) => route.startsWith('POST /invoice/pay-') && !route.endsWith('quote'))) {
				const { error, message } = await through(own, allowed, route, given);
				assert.equal(error, code, `${why}: ${route}`);
				if (code === 'NOT_IN_BITCOIN') assert.equal(message, 'This wallet cannot pay in bitcoin now. Nothing was sent.');
			}
			assert.equal(paying(), 0, why);
		};
		const { call } = own.assets;
		const says = (answer) => { own.assets.call = (rec, method, route, ...rest) => (route === '/x/assets/state' ? answer() : call(rec, method, route, ...rest)); };
		const state = (await call(own.assets.registry.asset('w'), 'GET', '/x/assets/state')).result;
		for (const unit of [null, undefined, {}, '', 'Bitcoin', [BITCOIN], UNIT]) {
			says(async () => ({ ok: true, result: { ...state, unit } }));
			await refuses(JSON.stringify(unit) ?? 'no unit');
		}
		says(async () => ({ ok: true, result: { ...state, conversion: { phase: 'agreeing' } } }));
		await refuses('a switch that the module knows', 'SWITCH_IN_PROGRESS');
		for (const answer of [async () => ({ ok: true, result: null }), async () => ({ ok: false, status: 503, error: { code: 'X', message: 'x' } }), async () => { throw new Error('no answer'); }]) {
			says(answer);
			await refuses('no state');
		}
		own.assets.call = call;
		const { switching } = await own.offer();
		await own.turn(switching.id);
		await refuses('a switch that was agreed to', 'SWITCH_IN_PROGRESS');
		await own.block(3);
		await own.until(({ channel }) => channel.asset && channel.step === 'open');
		await refuses('an asset');
		for (const one of [review, most]) await assert.rejects(wallet.send(one));
		assert.equal(paying(), 0);
	});
});

test('the right to spend', async (t) => {
	clock(t);
	const later = async (own, at, does) => {
		const from = own.events.length;
		own.before = () => {
			if (own.events.length !== from + at) return;
			own.before = undefined;
			does();
		};
		return from;
	};
	const ways = {
		'is taken away': (phone) => phone.mayNotSpend(),
		'goes with the phone': (phone) => phone.remove(),
		'does not come back with another pairing': async (phone) => {
			await phone.remove();
			const pairing = phone.pairing();
			const scope = { ...SCOPE, units: 1 };
			const invite = new URL(phone.code()).searchParams.get('invite');
			const { code } = await pairing.dispatch(DEVICE, { ...scope, op: 'claim', invite, label: 'Phone' });
			pairing.approve('w', { deviceId: DEVICE, code, spend: false });
		}
	};
	for (const [name, takes] of Object.entries(ways)) await t.test(`${name} while a review is on its way: it cannot be used`, async () => {
		for (const [quotes, uses, input, holds] of [['prepareSend', 'send', () => ({ request: invoiceOf({ sats: 1000 }) }), opened],
			['prepareSend', 'send', () => ({ request: invoiceOf({ sats: 1000 }) }), dollars], ['quoteConversion', 'convert', () => ({ to: ASSET }), opened]]) {
			for (let at = 1, more = true; more; at++) {
				const { own, phone } = await paired(t, { holds });
				await later(own, at, () => takes(phone));
				const review = await phone.ask(quotes, input());
				more = !own.before;
				await own.step();
				const before = own.events.length;
				const { id } = review.error ? own.record().switching ?? { id: ID } : review;
				const used = await phone.ask(uses, review.error ? { id } : review);
				if (!more) break;
				assert.ok(['SPEND_DISABLED', 'DEVICE_NOT_PAIRED'].includes(used.error), `${uses}, taken at ${at}: ${JSON.stringify(used)}`);
				assert.deepEqual(own.events.slice(before), []);
				assert.notEqual(own.record().switching?.status, 'agreed');
			}
		}
	});
	for (const [name, takes] of Object.entries(ways)) await t.test(`${name} while the review is used: nothing starts from then on`, async () => {
		let [began, not] = [0, 0];
		for (const [quotes, uses, input, holds] of [['prepareSend', 'send', () => ({ request: invoiceOf({ sats: 1000 }) }), opened],
			['prepareSend', 'send', () => ({ request: invoiceOf({ sats: 1000 }) }), dollars], ['quoteConversion', 'convert', () => ({ to: ASSET }), opened]]) {
			for (let at = 1, more = true; more; at++) {
				const { own, phone } = await paired(t, { holds });
				const review = await phone.ask(quotes, input());
				assert.equal(review.error, undefined);
				let taken = null;
				await later(own, at, () => {
					taken = own.events.length;
					takes(phone);
				});
				const used = await phone.ask(uses, review);
				more = taken !== null;
				const starts = own.events.findIndex(({ what, given }) => PAYS.includes(what) || (what === 'write' && given.switching?.status === 'agreed'));
				if (starts < 0) assert.ok(['SPEND_DISABLED', 'DEVICE_NOT_PAIRED'].includes(used.error), `${uses}, taken at ${at}: ${JSON.stringify(used)}`);
				else if (more) assert.ok(starts < taken, `${uses}, taken at ${at} and started later`);
				if (more) starts < 0 ? not++ : began++;
			}
		}
		assert.ok(began && not, `${began} began and ${not} did not`);
	});
	for (const [name, takes] of Object.entries(ways)) await t.test(`${name} once it has begun: the phone does not hear that nothing was done`, async () => {
		for (const [quotes, uses, input, holds] of [['prepareSend', 'send', () => ({ request: invoiceOf({ sats: 1000 }) }), opened],
			['prepareSend', 'send', () => ({ request: invoiceOf({ sats: 1000 }) }), dollars], ['quoteConversion', 'convert', () => ({ to: ASSET }), opened]])
			for (const lost of [false, true]) {
				const { own, phone } = await paired(t, { holds });
				const review = await phone.ask(quotes, input());
				const { write } = own;
				let began = 0;
				const begins = () => { if (!began++) takes(phone); };
				own.before = (what) => { if (lost && PAYS.includes(what)) own.faults.set(own.events.length, 'no answer'); };
				own.after = (what) => { if (PAYS.includes(what)) begins(); };
				own.write = (rec) => {
					write(rec);
					if (rec.switching?.status === 'agreed') begins();
				};
				const { error, status, phase } = await phone.ask(uses, review);
				assert.ok(began, uses);
				assert.ok(error === 'RESULT_UNCERTAIN' || ['completed', 'pending', 'uncertain'].includes(status) || phase === 'starting', `${uses}, lost ${lost}: ${JSON.stringify({ error, status, phase })}`);
			}
	});
	await t.test('is asked for again when a press had to wait', async () => {
		for (const action of ['quoteConversion', 'convert']) {
			const { own, phone } = await paired(t);
			const review = await phone.ask('quoteConversion', { to: ASSET });
			const from = own.events.length;
			let ends;
			const other = own.assets._turn('w', () => new Promise((end) => { ends = end; }));
			const pressed = phone.pairing().dispatch(DEVICE, { ...SCOPE, units: 1, op: 'wallet', action, args: [action === 'convert' ? review : { to: ASSET }] });
			await new Promise(setImmediate);
			await phone.remove();
			ends();
			await assert.rejects(pressed, { code: 'DEVICE_NOT_PAIRED' }, action);
			await other;
			assert.deepEqual(names(own.events.slice(from)).filter((what) => what.startsWith('POST')), [], action);
			assert.equal(own.record().switching.status, 'offer', action);
		}
	});
});

test('while the money is being taken out, the phone hears why it can do nothing', async (t) => {
	clock(t);
	for (const holds of [opened, dollars]) {
		const { own, phone } = await paired(t, { holds });
		const [payment, asked] = [await phone.ask('prepareSend', { request: invoiceOf({ sats: 1000 }) }), await phone.ask('quoteReceive', holds === opened ? { amountSats: 1000 } : { amountUnits: '100' })];
		own.says.primary = false;
		const leaving = await own.leave();
		assert.equal(leaving.error, undefined);
		assert.equal(own.record().leaving.agreed, true);
		const before = own.events.length;
		const refused = async (action, ...args) => {
			const answer = await phone.ask(action, ...args);
			assert.deepEqual([answer.error ?? answer.status, answer.message], [action === 'send' && holds === opened ? 'failed' : 'ALREADY_LEAVING',
				'The money of this wallet is being taken out on Umbrel. Until that ends, it cannot pay, be paid or switch from here.'], action);
		};
		const to = holds === opened ? ASSET : null;
		await refused('canConvert', to);
		await refused('quoteConversion', { to });
		await refused('quoteReceive', { amountSats: 1000 });
		await refused('prepareSend', { request: invoiceOf({ sats: 1000 }) });
		await refused('quoteMax', { request: invoiceOf() });
		await refused('receive', asked);
		await refused('send', payment);
		assert.deepEqual(names(own.events.slice(before)).filter((what) => [...PAYS, QUOTE, START, 'write', 'POST /invoice/create', 'POST /x/assets/receive'].includes(what)), []);
		assert.equal((await phone.ask('snapshot')).wallet.id, 'w');
	}
});

test('a switch from the phone', async (t) => {
	clock(t);

	await t.test('is the one that the page shows and follows, there and back', async () => {
		const { own, phone } = await paired(t);
		const review = await phone.ask('quoteConversion', { to: ASSET });
		const { switching } = await own.page();
		assert.deepEqual([review.id, review.gives.sats, review.getsAbout.units, review.feeSats, review.keepsSats, review.receiveUnits],
			[switching.id, switching.gives.sats, switching.gets.units, switching.feeSats, switching.keepsSats, switching.receiveUnits]);
		assert.deepEqual([review.to, review.getsAbout.unit, review.feeFromBalanceSats, review.warnings], [ASSET, UNIT, 0, []]);
		assert.equal(review.expiresAt, Date.now() + switching.leftMs);
		assert.equal(own.disk().turns.length, 0, 'a quote starts nothing');
		const started = await phone.ask('convert', review);
		assert.deepEqual([started.id, started.phase, started.gives.sats, started.gets.units], [review.id, 'starting', review.gives.sats, review.getsAbout.units]);
		assert.equal((await own.page()).switching.status, 'agreed');
		assert.equal(own.disk().turns.length, 1);
		const { conversion, activity } = await phone.ask('snapshot');
		assert.equal(conversion.id, review.id);
		assert.equal(activity.filter((row) => row.conversion?.id === review.id).length, 1);
		await own.block(1);
		assert.deepEqual([(await phone.ask('getConversion', review.id)).phase, (await phone.ask('getConversion', review.id)).confirmations], ['confirming', 1]);
		assert.equal((await phone.ask('prepareSend', { request: invoice })).error, 'SWITCH_IN_PROGRESS');
		assert.equal((await phone.ask('quoteReceive', { amountSats: 5 })).error, 'SWITCH_IN_PROGRESS');
		assert.equal((await phone.ask('canConvert', null)).can ?? false, false);
		assert.equal((await phone.ask('quoteConversion', { to: null })).error, 'SWITCH_IN_PROGRESS');
		await own.block(2);
		await own.until(({ channel }) => channel.asset && channel.step === 'open');
		assert.equal((await phone.ask('getConversion', review.id)).phase, 'done');
		assert.deepEqual((await phone.ask('snapshot')).unit, UNIT);
		const back = await phone.ask('quoteConversion', { to: null });
		assert.deepEqual([back.to, back.gives.unit, back.getsAbout.unit], [null, UNIT, null]);
		await phone.ask('convert', back);
		await own.block(3);
		await own.until(({ channel }) => !channel.asset && channel.step === 'open');
		assert.deepEqual([(await phone.ask('snapshot')).unit, (await phone.ask('getConversion', back.id)).phase], [null, 'done']);
	});

	await t.test('is under way on the phone from the press on, whoever pressed', async () => {
		const { own, phone } = await paired(t);
		const { switching } = await own.offer();
		const { call } = own.assets;
		own.assets.call = (rec, method, route, ...rest) => (route === '/x/assets/switch/start' ? Promise.reject(new Error('no answer')) : call(rec, method, route, ...rest));
		await own.turn(switching.id);
		assert.equal(own.disk().turns.length, 0);
		const { conversion } = await phone.ask('snapshot');
		assert.deepEqual([conversion.id, conversion.phase, conversion.gives.sats, conversion.gets.unit], [switching.id, 'starting', switching.gives.sats, UNIT]);
		assert.equal((await phone.ask('getConversion', switching.id)).phase, 'starting');
		assert.equal((await phone.ask('prepareSend', { request: invoice })).error, 'SWITCH_IN_PROGRESS');
	});

	await t.test('is looked for only after somebody agreed to it, so that a silent daemon leaves no doubt about an offer', async () => {
		const { own, phone } = await paired(t);
		const { id } = await phone.ask('quoteConversion', { to: ASSET });
		const from = own.events.length;
		assert.equal((await phone.ask('getConversion', id)).error, 'NOT_FOUND');
		assert.deepEqual(own.events.slice(from), []);
	});

	await t.test('is done on the phone as soon as the module says so', async () => {
		for (const fresh of [false, true]) {
			const { own, phone } = await paired(t);
			const review = await phone.ask('quoteConversion', { to: ASSET });
			await phone.ask('convert', review);
			assert.equal((await phone.ask('getConversion', review.id)).phase, 'confirming');
			own.chain.mine(3);
			if (fresh) own.boot();
			assert.equal(own.record().switching.status, 'agreed', 'the app has not looked since');
			const { unit, conversion } = await phone.ask('snapshot');
			assert.deepEqual([unit, conversion], [UNIT, null]);
			// An app that has just started has not read its coins yet.
			if (fresh) await own.step();
			const { error, units } = await phone.ask('prepareSend', { request: invoice });
			assert.deepEqual([error, Number(units) > 0], [undefined, true]);
		}
	});

	await t.test('says what of its fee the bitcoin in the channel pays, before it is agreed to and as long as it runs', async () => {
		for (const agrees of [(own, phone, review) => phone.ask('convert', review), (own, phone, { id }) => own.turn(id)]) {
			const { own, phone } = await paired(t, { holds: dollars });
			own.spends(100);
			const review = await phone.ask('quoteConversion', { to: null });
			const { ownFeeSats } = (await own.page()).switching;
			assert.ok(ownFeeSats > 0 && ownFeeSats < review.feeSats);
			assert.deepEqual([review.getsAbout.sats, review.feeFromBalanceSats], [0, ownFeeSats]);
			await agrees(own, phone, review);
			for (const blocks of [0, 1]) {
				await own.block(blocks);
				assert.equal((await phone.ask('snapshot')).conversion.feeFromBalanceSats, ownFeeSats);
				assert.equal((await phone.ask('getConversion', review.id)).feeFromBalanceSats, ownFeeSats);
			}
		}
	});

	await t.test('is refused in words that say why', async () => {
		const { own, phone } = await paired(t);
		const asks = async (to, says) => {
			const { error, message } = await phone.ask('quoteConversion', { to });
			assert.ok(message.length > 20 && !message.startsWith('The wallet could not do this'), message);
			if (says) assert.match(message, says);
			return error;
		};
		assert.equal(await asks(null), 'SWITCH_NOTHING');
		assert.equal(await asks('b6'.repeat(32)), 'SWITCH_NOT_OFFERED');
		await phone.ask('quoteConversion', { to: ASSET });
		await phone.ask('send', await phone.ask('prepareSend', { request: invoiceOf({ sats: 1000 }) }));
		assert.equal(await asks(ASSET, /one price at a time/), 'OFFER_RUNS', 'as long as there is an offer for other amounts');
		own.says.quotes = 'PRIMARY_DAILY_LIMIT';
		mock.timers.tick(3 * MINUTE);
		const hours = Math.ceil(24 - (Date.now() / 3600000) % 24);
		assert.equal(await asks(ASSET, new RegExp(`Try again in ${hours} hours`)), 'PRIMARY_DAILY_LIMIT');
		for (const [quotes, lacks] of [['PRIMARY_SHORT'], ['SWITCH_BELOW_RESERVE', { side: 'wallet', sats: 500 }], ['PEER_GAVE_NO_PRICE']]) {
			Object.assign(own.says, { quotes, lacks });
			assert.equal(await asks(ASSET, lacks && /^Your side/), quotes);
		}
		assert.match((await phone.ask('quoteConversion', { to: ASSET })).message, /no price/);
		Object.assign(own.says, { quotes: undefined, lacks: undefined, pays: 'PENDING' });
		await phone.ask('send', await phone.ask('prepareSend', { request: invoiceOf({ sats: 1000 }) }));
		assert.equal(await asks(ASSET), 'SWITCH_BUSY', 'as long as a payment is on its way');
		const none = bench({ primary: true });
		await none.step();
		assert.equal((await (await phoneOf(t, none).pair()).ask('quoteConversion', { to: ASSET })).error, 'NO_CHANNEL');
	});

	await t.test('under mainnet\'s rules says how much one may move, and the fee where somebody has to name it', async () => {
		const limits = { leastSats: 100000, mostSats: 1000000 };
		const { own, phone } = await paired(t, { says: { primary: true, limits }, holds: (one) => opened(one, 200000) });
		const asks = (more) => phone.ask('quoteConversion', { to: ASSET, ...more });
		const { gives, limits: said } = await asks();
		assert.deepEqual(said, limits);
		own.pays(own.disk().openings[0].id, 80000);
		mock.timers.tick(3 * MINUTE);
		const few = await asks();
		const about = (gives.sats - 80000).toLocaleString('en-US');
		assert.deepEqual([few.error, few.message], ['SWITCH_BELOW_LIMIT',
			`A switch to an asset takes at least 100,000 sats, and this one would give about ${about} sats. A payment to this wallet can change that.`]);
		const check = await phone.ask('canConvert', ASSET);
		assert.deepEqual([check.can, check.message, check.limits], [false, few.message, limits]);

		Object.assign(own.says, { limits: { leastSats: 1000, mostSats: 200000 }, fee: 30000 });
		const dear = await asks();
		assert.deepEqual(dear, { error: 'SWITCH_FEE_HIGH', feeSats: 30000, satPerVbyte: 6,
			message: 'The network fee of this switch is 30,000 sats now. That is more than a tenth of what it moves. Try again when fees are lower.' });
		assert.equal((await asks({ satPerVbyte: null })).error, 'SWITCH_FEE_HIGH');
		const named = await asks({ satPerVbyte: dear.satPerVbyte });
		assert.equal(named.feeSats, 30000);
		assert.equal((await phone.ask('convert', named)).phase, 'starting');
		await own.block(3);
		await own.until(({ channel }) => channel.asset);
		const back = await phone.ask('quoteConversion', { to: null });
		assert.equal(back.error, 'SWITCH_FEE_HIGH');
		const { limits: none, feeSats } = await phone.ask('quoteConversion', { to: null, satPerVbyte: back.satPerVbyte });
		assert.deepEqual([none, feeSats], [undefined, 30000], 'nothing limits the way back');
	});

	await t.test('comes to nothing once its price has run out, and the phone hears that', async () => {
		const { own, phone } = await paired(t);
		const review = await phone.ask('quoteConversion', { to: ASSET });
		mock.timers.tick(3 * MINUTE);
		assert.equal((await phone.ask('convert', review)).error, 'QUOTE_EXPIRED');
		own.boot();
		assert.equal((await phone.ask('convert', review)).error, 'INVALID_REVIEW');
		assert.equal((await phone.ask('quoteConversion', { to: ASSET })).error, 'CHANNEL_SETTLING', 'what is in it is not known yet');
		await own.until(({ channel }) => channel.step === 'open');
		const again = await phone.ask('quoteConversion', { to: ASSET });
		assert.notEqual(again.id, review.id);
		const { call } = own.assets;
		own.assets.call = (rec, method, route, ...rest) => (route === '/x/assets/switch/start' ? Promise.reject(new Error('no answer')) : call(rec, method, route, ...rest));
		assert.equal((await phone.ask('convert', again)).phase, 'starting');
		await own.step(3 * MINUTE);
		await own.step();
		assert.deepEqual([(await phone.ask('getConversion', again.id)).phase, (await phone.ask('getConversion', again.id)).reason], ['returned', 'QUOTE_EXPIRED']);
		assert.equal((await phone.ask('getConversion', 'f'.repeat(64))).error, 'NOT_FOUND');
		assert.equal(own.disk().turns.length, 0);
	});

	await t.test('is one switch when it is pressed twice at once, as a payment is one', async () => {
		const { own, phone } = await paired(t);
		const twice = async (action, review) => (await Promise.all([1, 2].map(() => phone.ask(action, review)))).map(({ error, phase, status }) => error ?? phase ?? status);
		assert.deepEqual(await twice('send', await phone.ask('prepareSend', { request: invoice })), ['completed', 'ALREADY_SUBMITTED']);
		assert.deepEqual(await twice('convert', await phone.ask('quoteConversion', { to: ASSET })), ['starting', 'SWITCH_IN_PROGRESS']);
		await own.step();
		assert.deepEqual([own.calls(PAYS[0]).length, own.calls(START).length, own.disk().turns.length], [1, 1, 1]);
	});

	await t.test('puts away the look at the way out that somebody has open on the page, and never what was agreed to there', async () => {
		for (const holds of [opened, dollars]) {
			const { own, phone } = await paired(t, { holds });
			const { leaving } = await own.review();
			const price = await phone.ask('quoteConversion', { to: holds === opened ? ASSET : null });
			assert.equal(price.error, undefined);
			const from = own.events.length;
			assert.equal((await own.agree(leaving)).error, 'REVIEW_GONE');
			assert.deepEqual(names(own.events.slice(from)).filter((what) => !what.startsWith('GET')), []);
			assert.equal((await own.leave()).leaving.status, 'agreed');
			await own.step();
			const turns = own.disk().turns.length;
			await phone.ask('convert', price);
			assert.equal((await phone.ask('quoteConversion', { to: ASSET })).error, 'ALREADY_LEAVING');
			assert.deepEqual([own.disk().turns.length, own.record().leaving.agreed], [turns, true], holds.name);
		}
	});

	await t.test('goes on when the server stops right after the answer', async () => {
		const { own, phone } = await paired(t);
		const review = await phone.ask('quoteConversion', { to: ASSET });
		own.before = (what) => { if (what === START) own.faults.set(own.events.length, 'stops before'); };
		assert.ok(['starting', undefined].includes((await phone.ask('convert', review)).phase));
		own.before = undefined;
		assert.equal(own.disk().turns.length, 0);
		own.boot();
		own.rt.asset.ready = false;
		assert.equal((await phone.ask('convert', review)).phase, 'starting', 'by its own record, while the daemon starts');
		assert.equal((await phone.ask('convert', { ...review, id: 'f'.repeat(64) })).error, 'RESULT_UNCERTAIN');
		own.rt.asset.ready = true;
		for (let i = 0; i < 3; i++) await own.step();
		assert.equal(own.disk().turns.length, 1);
		const { id, phase } = await phone.ask('convert', review);
		assert.deepEqual([id, phase !== 'returned'], [review.id, true]);
		await own.block(3);
		await own.until(({ channel }) => channel.asset && channel.step === 'open');
		assert.equal((await phone.ask('convert', review)).phase, 'done');
		assert.equal(own.disk().turns.length, 1);
	});
});

test('around the end of a price the phone gets the next one, and waits for it once', async (t) => {
	clock(t, 'setTimeout');
	const idle = async () => { for (let i = 0; i < 50; i++) await new Promise(setImmediate); };
	/** Asks, and moves the time only while the server lets it wait. `meanwhile` happens in the first second of that. */
	const asks = async (own, phone, meanwhile) => {
		const [since, asked] = [Date.now(), own.calls(QUOTE).length];
		let said;
		phone.ask('quoteConversion', { to: ASSET }).then((answer) => { said = answer; });
		for (await idle(); !said; await idle()) {
			assert.ok(Date.now() - since < 20000, 'waited twice');
			await meanwhile?.();
			meanwhile = undefined;
			mock.timers.tick(1000);
		}
		return { ...said, waited: (Date.now() - since) / 1000, asks: own.calls(QUOTE).length - asked };
	};
	const last = async (seconds) => {
		const { own, phone } = await paired(t);
		const { id, expiresAt } = await phone.ask('quoteConversion', { to: ASSET });
		// What it tells the phone is five seconds less.
		mock.timers.tick(expiresAt + 5000 - Date.now() - seconds * 1000);
		return { own, phone, id };
	};

	for (const [seconds, waited] of [[16, null], [15, 16], [5, 6], [1, 2], [0, 0], [-1, 0]]) {
		const { own, phone, id } = await last(seconds);
		const next = await asks(own, phone);
		assert.deepEqual([next.error, next.id === id, next.waited, next.asks], [undefined, waited === null, waited ?? 0, waited ? 2 : 1], `${seconds} seconds before the end`);
		// The client takes off what an answer took, and the wait is a part of that.
		if (waited !== null) assert.equal(next.expiresAt - Date.now(), 115000 - waited * 1000);
	}

	await t.test('also where that one was for something else, and hears why when there is still none', async () => {
		const { own, phone } = await last(10);
		own.pays(own.disk().openings[0].id, 5000);
		const next = await asks(own, phone);
		assert.deepEqual([next.error, next.waited, next.asks], [undefined, 11, 2]);
		mock.timers.tick(3 * MINUTE);
		Object.assign(own.says, { quotes: 'SWITCH_BUSY', againMs: 3000 });
		const { error, message, ...none } = await asks(own, phone);
		assert.deepEqual([error, none.waited, none.asks], ['OFFER_RUNS', 4, 2]);
		assert.match(message, /one price at a time/);
	});
	await t.test('and holds nobody else up: what is agreed to on the page meanwhile counts', async () => {
		const { own, phone } = await last(5);
		const { error, asks: asked } = await asks(own, phone, async () => {
			const left = await Promise.race([own.leave(), idle()]);
			assert.equal(left?.leaving.status, 'agreed', 'the page waited for the phone');
		});
		assert.deepEqual([error, asked], ['ALREADY_LEAVING', 1]);
	});
	await t.test('and asks for nothing once the phone is gone', async () => {
		const { own, phone } = await last(5);
		let from;
		const { error, asks: asked } = await asks(own, phone, async () => {
			await phone.remove();
			from = own.events.length;
		});
		assert.deepEqual([error, asked, own.events.length], ['DEVICE_NOT_PAIRED', 1, from]);
	});
});

/** Answers after which the phone cannot know whether anything began. */
const UNSURE = new Set(['STOPPED', 'RESULT_UNCERTAIN', 'UNAVAILABLE']);

/** Somebody who wants this in the channel presses on the phone, which sends the same again until it knows how it ended. */
async function switches(own, phone, to = ASSET) {
	const pressed = new Set();
	const refused = new Set();
	let review = null;
	for (let i = 1; i <= 200; i++) {
		await own.step(20000);
		const { turns = [] } = own.disk();
		for (const { id } of turns) assert.ok(pressed.has(id) && !refused.has(id), 'a switch that the phone was told did not begin');
		if (i % 3 === 0) own.chain.mine();
		if (!review) {
			const asked = await phone.ask('quoteConversion', { to });
			if (!asked.error) review = asked;
			else if (asked.error === 'SWITCH_NOTHING') return assert.equal(turns.filter(({ phase }) => phase === 'done').length, 1);
			continue;
		}
		pressed.add(review.id);
		refused.delete(review.id);
		const said = await phone.ask('convert', review);
		if (said.error && !UNSURE.has(said.error)) refused.add(review.id);
		if (refused.has(review.id) || said.phase === 'returned') review = null;
		else if (said.phase === 'done') return assert.equal(own.disk().turns.filter(({ phase }) => phase === 'done').length, 1);
	}
	throw await own.vain();
}

/** The same with an invoice. */
async function pays(own, phone, request, paid) {
	const refused = new Set();
	let review = null;
	let last;
	for (let i = 1; i <= 60; i++) {
		await own.step(5000);
		const went = paid().filter(({ status }) => status !== 'FAILED');
		assert.ok(went.length <= 1, 'paid twice');
		for (const { quoteId } of went) assert.ok(!refused.has(quoteId), 'a payment that the phone was told was not sent');
		if (!review) {
			last = await phone.ask('prepareSend', { request });
			if (!last.error) review = last;
			else if (['ALREADY_PAID', 'ALREADY_SUBMITTED'].includes(last.error)) return { went, last };
			continue;
		}
		last = await phone.ask('send', review);
		if (last.status === 'completed') return { went: paid().filter(({ status }) => status !== 'FAILED'), last };
		if (last.status !== 'failed' && (!last.error || UNSURE.has(last.error))) continue;
		refused.add(review.id);
		review = null;
	}
	throw await own.vain();
}

test('whatever is lost or stops', async (t) => {
	clock(t);
	await t.test('one press makes one switch', (t) => wherever(t, { primary: true }, async (own) => switches(own, own.phone), async (own) => {
		await opened(own);
		own.phone = await phoneOf(t, own).pair();
	}));
	await t.test('an invoice is paid once in units', (t) => wherever(t, { primary: true }, async (own) => {
		const { went, last } = await pays(own, own.phone, own.invoice, () => own.disk().sent);
		assert.equal(went.length, 1, JSON.stringify(last));
		assert.deepEqual(names(own.events).filter((what) => what.startsWith('POST /invoice/pay')), []);
	}, async (own) => {
		await dollars(own);
		own.phone = await phoneOf(t, own).pair();
		own.invoice = invoiceOf({ sats: 1000 });
	}));
	await t.test('and in bitcoin', (t) => wherever(t, { primary: true }, async (own) => {
		const { went, last } = await pays(own, own.phone, own.invoice, () => own.disk().payments.filter(({ feeSats }) => feeSats));
		if (last.status === 'completed') assert.equal(went.length, 1);
		assert.deepEqual(own.disk().sent, []);
	}, async (own) => {
		await opened(own);
		own.phone = await phoneOf(t, own).pair();
		own.invoice = invoiceOf({ sats: 1000 });
	}));
});

test('a payment in bitcoin and a switch at the same time', async (t) => {
	clock(t);
	for (const max of [false, true]) for (const pays of [undefined, 'PENDING']) await t.test(`${max ? 'of everything' : 'of an amount'}${pays ? ', and it stays on its way' : ''}`, async () => {
		const seen = new Set();
		for (let at = 1, more = true; more; at++) {
			const { own, phone } = await paired(t);
			own.says.pays = pays;
			const review = await phone.ask('prepareSend', { request: invoiceOf(max ? {} : { sats: 1000 }), ...(max && { max }) });
			assert.equal(review.error, undefined);
			const { switching } = await own.offer();
			const from = own.events.length;
			let pressed = null;
			own.before = () => {
				if (own.events.length !== from + at) return;
				own.before = undefined;
				pressed = own.assets.switches.agree('w', { id: switching.id }).catch(() => {});
			};
			const said = await phone.ask('send', review);
			more = !!pressed;
			await pressed;
			await own.step();
			await own.block(3);
			await own.block(3);
			const { sent, turns } = own.disk();
			const went = own.disk().payments.filter(({ feeSats, status }) => feeSats && status !== 'FAILED');
			assert.ok(went.length <= 1, 'paid twice');
			assert.deepEqual(sent, [], 'paid in units');
			assert.ok(!went.length || !turns.some(({ phase }) => phase === 'done'), 'a switch at a price for more than was left');
			assert.equal(!!went.length, ['completed', 'pending'].includes(said.status), `the switch agreed to at ${at}: ${JSON.stringify(said)}`);
			seen.add(went.length ? 'paid' : 'switched');
		}
		assert.deepEqual([...seen].sort(), ['paid', 'switched']);
	});
});

test('the phone is at something, and at any event of that the owner agrees to something else on the page', async (t) => {
	clock(t);
	const pays = ['a payment', 'prepareSend', 'send', () => ({ request: invoiceOf({ sats: 1000 }) })];
	const paysAll = ['a payment of everything', 'prepareSend', 'send', () => ({ request: invoiceOf(), max: true })];
	const asksFor = (what) => ['a request', 'quoteReceive', 'receive', () => what];
	const inUnits = [[dollars, ...pays], [dollars, ...asksFor({ amountUnits: '100' })]];
	const cases = {
		'a switch': inUnits,
		'the way out': [...inUnits, [dollars, 'the same switch back', 'quoteConversion', 'convert', () => ({ to: null })], [opened, ...pays], [opened, ...paysAll], [spent, ...asksFor({ amountSats: 100 })]]
	};
	for (const [on, list] of Object.entries(cases)) for (const [holds, what, asks, uses, input] of list) await t.test(`${on} during ${what} in ${holds === dollars ? 'units' : 'bitcoin'}`, async () => {
		const seen = new Set();
		for (let at = 1, more = true; more; at++) {
			const { own, phone } = await paired(t, { holds });
			const review = await phone.ask(asks, input());
			assert.equal(review.error, undefined);
			const { switching, leaving } = await (on === 'a switch' ? own.offer(BITCOIN) : own.review());
			const agree = () => (on === 'a switch' ? own.assets.switches.agree('w', { id: switching.id }) : own.assets.channel.agree('w', leaving));
			const from = own.events.length;
			const late = [];
			let pressed = null;
			own.before = (event) => {
				const { switching: turn, leaving: out } = own.record();
				if ((out?.agreed || turn?.status === 'agreed') && [...PAYS, 'POST /invoice/create', 'POST /x/assets/receive'].includes(event)) late.push(event);
				if (own.events.length === from + at) pressed = agree().then(() => true, () => false);
			};
			const said = await phone.ask(uses, review);
			more = !!pressed;
			await pressed;
			own.before = undefined;
			assert.deepEqual(late, [], `agreed to at ${at}`);
			await own.step();
			await own.block(3);
			const { sent, payments, turns = [] } = own.disk();
			const went = [...payments.filter(({ feeSats }) => feeSats), ...sent].filter(({ status }) => status !== 'FAILED').length;
			const begun = turns.filter(({ id }) => id === review.id).length;
			assert.deepEqual([went, begun], [uses === 'send' && said.status === 'completed' ? 1 : 0, uses === 'convert' ? 1 : 0], `agreed to at ${at}: ${JSON.stringify(said)}`);
			seen.add(said.error || said.status === 'failed' ? 'the page' : 'the phone');
		}
		assert.deepEqual([...seen].sort(), uses === 'convert' ? ['the phone'] : ['the page', 'the phone']);
	});
});

test('to be paid on the phone', async (t) => {
	clock(t);
	for (const holds of [spent, dollars]) await t.test(holds === spent ? 'in bitcoin' : 'in units', async () => {
		const { own, phone } = await paired(t, { holds, spend: false });
		const quote = await phone.ask('quoteReceive', holds === spent ? { amountSats: 5000, description: 'Lunch' } : { amountUnits: '500', description: 'Lunch' });
		const request = await phone.ask('receive', quote);
		assert.match(request.uri, /^lnbcrt/);
		assert.equal(request.address, undefined);
		assert.equal((await phone.ask('getReceiveStatus', request)).phase, 'waiting');
		own.boot();
		const known = (await phone.ask('snapshot')).activity.find(({ paymentHash }) => paymentHash === request.paymentHash);
		assert.equal(known.receiveRequest.uri, request.uri, 'the request is known after a new start');
		own.paid(request.paymentHash);
		assert.equal((await phone.ask('getReceiveStatus', request)).phase, 'completed');
		const row = (await phone.ask('snapshot')).activity.find(({ paymentHash }) => paymentHash === request.paymentHash);
		assert.deepEqual([row.kind, row.status, row.asset?.units], ['received', 'completed', holds === spent ? undefined : '500']);
	});
});

test('what comes home from the wallet\'s own channel is told as no payment that came', async (t) => {
	clock(t);
	for (const holds of [opened, dollars]) {
		const { own, phone } = await paired(t, { holds, spend: false });
		const observer = new ReceiptObserver();
		const news = async () => observer.observe(await phone.ask('snapshot'));
		await news();
		assert.equal((await own.leave()).error, undefined);
		for (let i = 0; i < 12; i++) {
			own.chain.mine();
			await own.step(60000);
			assert.deepEqual(await news(), [], holds.name);
		}
		const came = ({ activity }) => activity.filter(({ kind }) => kind === 'received').map(({ amountSats }) => amountSats);
		const seen = await phone.ask('snapshot');
		assert.deepEqual([seen.balance.totalSats, came(seen)], [0, [DEPOSIT]], holds.name);
		// Nor is it one when a part of the first look after a start is lost, other than what the chain says, nor in the next look.
		for (let at = 1; ; at++) {
			own.boot();
			const from = own.events.length;
			own.faults.set(from + at, 'lost');
			const said = await phone.ask('snapshot');
			if (own.events.length < from + at) break;
			const { what } = own.events[from + at - 1];
			if (!said.error && what !== 'chain') assert.deepEqual(came(said), [DEPOSIT], what);
			assert.deepEqual(came(await phone.ask('snapshot')), [DEPOSIT], 'after a lost ' + what);
		}
	}
});

test('nor what comes home after an end by one side alone, which the newer engine names', async (t) => {
	clock(t);
	for (const tells of [true, false]) {
		const { own, phone } = await paired(t, { spend: false });
		const observer = new ReceiptObserver();
		const seen = async () => {
			const { activity, ...said } = await phone.ask('snapshot');
			return { news: observer.observe({ activity, ...said }), came: activity.filter(({ kind }) => kind === 'received').map(({ amountSats }) => amountSats) };
		};
		await seen();
		Object.assign(own.says, { tells, ends: 'force' });
		await own.step();
		assert.deepEqual(await seen(), { news: [], came: [DEPOSIT] });
		for (let i = 0; i < 2; i++) await own.block();
		const [{ txid }] = (await own.other('GET /transactions')).filter(({ type, valueSats }) => type === 'received' && valueSats !== DEPOSIT);
		const { news, came } = await seen();
		assert.deepEqual([news, came.length], tells ? [[], 1] : [['bitcoin:' + txid], 2]);
		own.chain.deposit(8000);
		assert.equal((await seen()).came.length, tells ? 2 : 3, 'a payment is one');
	}
});

/** The way out until the wallet's own closing is sent, and the one that the primary signed for itself. */
async function closing(own) {
	assert.equal((await own.leave()).error, undefined);
	const sent = () => own.chain.get(own.disk().openings.at(-1).end);
	for (let i = 0; i < 30 && !sent(); i++) {
		own.chain.mine();
		await own.step(MINUTE);
	}
	const ours = sent().tx;
	const theirs = ours.clone();
	theirs.outs[0].value += 100;
	return { ours, theirs };
}

test('nor is it a payment whichever side\'s closing gets in', async (t) => {
	clock(t);
	const orders = {
		'the wallet\'s is seen, and the primary\'s comes in a block': ['ours', 'theirs block'],
		'only the primary\'s is ever seen': ['theirs', 'block'],
		'the app starts anew between them': ['ours', 'start theirs block', 'start'],
		'a block is taken back, and the wallet\'s gets in after all': ['theirs block', 'ours block'],
		'a block is taken back, and the primary\'s gets in after all': ['ours block', 'theirs block']
	};
	for (const holds of [opened, dollars]) for (const [order, looks] of Object.entries(orders)) {
		const { own, phone } = await paired(t, { holds, spend: false });
		const observer = new ReceiptObserver();
		const news = async () => {
			const seen = await phone.ask('snapshot');
			return [observer.observe(seen), seen.activity.filter(({ kind }) => kind === 'received').map(({ amountSats }) => amountSats)];
		};
		await news();
		const { ours, theirs } = await closing(own);
		const gets = (version) => () => {
			for (const tx of [ours, theirs]) if (own.chain.get(tx.getId())) own.chain.drop(tx.getId());
			own.chain.send(version);
		};
		const acts = { ours: gets(ours), theirs: gets(theirs), block: () => own.chain.mine(), start: () => own.boot() };
		// The phone looks before the app does, whose own look at the end of a channel is seconds old.
		for (const look of looks) {
			for (const act of look.split(' ')) acts[act]();
			assert.deepEqual(await news(), [[], [DEPOSIT]], `${holds.name}, ${order}: ${look}`);
		}
		// To the same address, as much, and even from the other output of the transaction that the channel was in.
		const { script, value } = theirs.outs[0];
		const [{ fundingTxid }] = (await own.other('GET /channels')).slice(-1);
		for (const from of [{ txid: HASH, vout: 0 }, { txid: fundingTxid, vout: 5 }]) {
			const paid = transaction([from], [[script, value]]);
			own.chain.send(paid);
			own.chain.mine();
			assert.deepEqual((await news())[0], ['bitcoin:' + paid.getId()], `${holds.name}, ${order}: a payment`);
		}
	}
});

test('the chain is asked once for each coin that came, and again where it did not answer', async (t) => {
	clock(t);
	const { own, phone } = await paired(t, { spend: false });
	/** What reads as a payment that came, and of how many coins each request to the server was. */
	const came = async () => {
		const from = own.events.length;
		const { activity } = await phone.ask('snapshot');
		return [activity.filter(({ kind }) => kind === 'received').map(({ amountSats }) => amountSats), own.events.slice(from).filter(({ what }) => what === 'chain').map(({ given }) => given.length)];
	};
	assert.deepEqual(await came(), [[DEPOSIT], [1]]);
	assert.deepEqual(await came(), [[DEPOSIT], []]);
	await closing(own);
	own.chain.deposit(8000);
	own.says.server = false;
	for (let i = 0; i < 2; i++) {
		const [sats, asked] = await came();
		assert.deepEqual([sats.includes(8000), asked], [true, [2]], 'a payment is told all the same, after one request');
	}
	own.says.server = true;
	assert.deepEqual(await came(), [[8000, DEPOSIT], [2]], 'an answer that is lost is none');
	assert.deepEqual(await came(), [[8000, DEPOSIT], []]);
	own.boot();
	assert.deepEqual(await came(), [[8000, DEPOSIT], [3]], 'all of it was there before this start');
	assert.deepEqual(await came(), [[8000, DEPOSIT], []]);
	// What no server knows any more stands in the way of no other.
	const { call } = own.assets;
	const dead = { txid: ID, type: 'received', valueSats: 7000, confirmed: false, dropped: true };
	own.assets.call = async (...asked) => {
		const said = await call(...asked);
		return asked[2] === '/transactions' ? { ...said, result: [dead, ...said.result] } : said;
	};
	own.chain.deposit(9000);
	for (const requests of [[1], []]) {
		const [sats, asked] = await came();
		assert.deepEqual([sats.filter((one) => one !== dead.valueSats).sort(), asked], [[DEPOSIT, 8000, 9000].sort(), requests]);
	}
});

test('what goes wrong reaches the phone as a code and a sentence that are known', async (t) => {
	clock(t);
	const PRIVATE = 'ENOENT /data/wallets/w/data/regtest.db at 10.21.21.9:3104, 77777 sats to bcrt1qsomebody';
	const secrets = ['/data', '10.21', '3104', '77777', 'bcrt1q', 'ENOENT', 'ODD_CODE'];
	const answers = {
		'the engine': async () => ({ ok: false, status: 400, error: { code: 'ODD_CODE', message: PRIVATE } }),
		'the engine, with a code that is known': async () => ({ ok: false, status: 400, error: { code: 'INSUFFICIENT_FUNDS', message: PRIVATE } }),
		'the module': async () => ({ ok: false, status: 502, error: { code: 'EXTENSION_ERROR', message: PRIVATE, extension: { id: 'assets', code: 'ODD_CODE', details: { path: PRIVATE, retryAt: PRIVATE, phase: PRIVATE, needs: { side: PRIVATE } } } } }),
		'the module, with a code that is known': async () => ({ ok: false, status: 409, error: { code: 'EXTENSION_ERROR', message: PRIVATE, extension: { id: 'assets', code: 'NO_CHANNEL', details: { path: PRIVATE } } } }),
		'nobody': async () => { throw new Error(PRIVATE); },
		'no packet': async () => ({ ok: false, error: PRIVATE })
	};
	const wrong = [];
	for (const holds of [opened, dollars]) {
		const { own, phone } = await paired(t, { holds });
		const fresh = { quoteMax: () => [{ request: invoiceOf() }], prepareSend: () => [{ request: invoiceOf({ sats: 1000 }) }], snapshot: () => [], listAssets: () => [], canConvert: () => [null],
			getConversion: () => [ID], getReceiveStatus: () => [{ paymentHash: HASH, uri: invoice, bitcoinTracking: 'lightning-only', ...(holds === dollars && { unit: UNIT }) }],
			quoteReceive: () => [holds === opened ? { amountSats: 1000 } : { amountUnits: '100' }], quoteConversion: () => [{ to: holds === opened ? ASSET : null }],
			receive: async () => [await phone.ask('quoteReceive', holds === opened ? { amountSats: 1000 } : { amountUnits: '100' })],
			send: async () => [await phone.ask('prepareSend', { request: invoiceOf({ sats: 1000 }) })],
			convert: async () => [await phone.ask('quoteConversion', { to: holds === opened ? ASSET : null })] };
		for (const [action, input] of Object.entries(fresh)) for (const [who, answer] of Object.entries(answers)) {
			const args = await input();
			assert.equal(args[0]?.error, undefined, `${action}, ${who}`);
			const { call } = own.assets;
			own.assets.call = answer;
			const { error, message, ...said } = await phone.ask(action, ...args);
			const words = JSON.stringify({ error, message, said });
			if (secrets.some((secret) => words.includes(secret))) wrong.push(`${action}, ${who}: ${words.slice(0, 300)}`);
			if (error && !(message?.length > 15)) wrong.push(`${action}, ${who}: no sentence`);
			own.assets.call = call;
			if (!own.record().switching) continue;
			own.writes({ switching: null });
			await own.until(({ channel }) => channel.step === 'open');
		}
		own.says.pays = 'FAILED';
		if (holds === opened) {
			const said = await phone.ask('send', await phone.ask('prepareSend', { request: invoiceOf({ sats: 1000 }) }));
			assert.deepEqual([said.status, said.message], ['failed', 'No way to the recipient was found at a fair fee, and nothing was sent. Another try later may work.']);
		}
	}
	assert.deepEqual(wrong, []);

	await t.test('and one that does not run says so in its own words', async () => {
		const { own, phone } = await paired(t);
		own.rt.asset.ready = false;
		const before = own.events.length;
		for (const [retrying, says] of [[true, 'This wallet does not run right now. Chicory on Umbrel is starting it again.'],
			[false, 'This wallet did not start. Open it in Chicory on Umbrel to see why.']]) for (const [action, , , right] of ACTIONS) {
			own.rt.asset.reason = { code: 'START_FAILED', message: PRIVATE, retrying };
			if (!right || ['getConversion', 'convert', 'send', 'receive'].includes(action)) continue;
			const args = { getReceiveStatus: [{ paymentHash: HASH, uri: invoice, bitcoinTracking: 'lightning-only' }], prepareSend: [{ request: invoice }], quoteMax: [{ request: invoiceOf() }] }[action]
				?? ACTIONS.find(([one]) => one === action)[1];
			const { error, message } = await phone.ask(action, ...args);
			assert.deepEqual([error, message], ['NOT_READY', says], action);
		}
		own.rt.asset.reason = { code: 'ELECTRUM_UNREACHABLE', message: 'x', retrying: true };
		assert.equal((await phone.ask('snapshot')).message, 'Its Electrum server does not answer. The wallet starts when the server does.');
		assert.deepEqual(own.events.slice(before), []);
	});
});

test('a pairing holds for the wallet it was made with', async (t) => {
	clock(t);
	const { own, phone } = await paired(t);
	assert.equal((await phone.say('status')).name, 'Dollars');
	const [device] = phone.pairing().data().devices;
	assert.equal(device.nodeId, own.record().files);
	assert.equal('nodeId' in own.record(), false);
	own.boot();
	assert.equal((await phone.say('status')).state, 'approved', 'after a new start of the app');

	await t.test('and not for another one under its ID', async () => {
		own.writes({ files: 'f2'.repeat(32) });
		await own.step();
		const before = own.events.length;
		for (const [action, args, , right] of ACTIONS) if (right) assert.equal((await phone.ask(action, ...args)).error, 'DEVICE_NOT_PAIRED', action);
		assert.equal((await phone.say('status')).error, 'DEVICE_NOT_PAIRED');
		assert.deepEqual(phone.pairing().list('w').devices, []);
		assert.deepEqual(own.events.slice(before), []);
		own.writes({ files: undefined });
		assert.equal((await phone.say('status')).error, 'DEVICE_NOT_PAIRED');
		assert.throws(() => phone.code(), { code: 'WALLET_UNAVAILABLE' });
	});
	await t.test('and is made once its words are written down', () => {
		const fresh = bench({ primary: true });
		fresh.writes({ phrasePending: true });
		assert.throws(() => phoneOf(t, fresh).code(), { code: 'WALLET_UNAVAILABLE', message: 'Write down the recovery phrase of this wallet before you pair a phone.' });
	});
});

test('paired on the page of the wallet, and asked over the wire', { timeout: 120000 }, async (t) => {
	const own = await (await box(t, { env: { CHICORY_CONTROL_LOCAL_ONLY: '1', BIND_HOST: '0.0.0.0' } })).run();
	const { id } = (await own.make({ primary: PEER + '@127.0.0.1:9735' })).body.result.wallet;
	own.standIn.says({ chain: true, primary: true }, id);
	await own.reaches(id, 'ready');
	const at = `/api/asset-wallets/${id}/phones`;
	const page = { 'x-chicory-pairing': '1' };
	const ask = async (method, route, body) => {
		const { result, error } = (await own.app.call(method, at + route, body, page)).body;
		return result ?? error;
	};

	await t.test("by the owner's page alone, and for asset wallets alone", async () => {
		const lan = Object.values(os.networkInterfaces()).flat().find(({ family, internal }) => family === 'IPv4' && !internal)?.address;
		for (const [method, route] of [['GET', ''], ['POST', '/invite'], ['POST', '/approve'], ['DELETE', '/' + DEVICE]]) {
			for (const headers of [{}, { 'x-chicory-asset-wallet': '1' }, { ...page, Origin: 'https://other.invalid' }, { ...page, 'Sec-Fetch-Site': 'cross-site' }]) {
				const { status, body } = await own.app.call(method, at + route, {}, headers);
				assert.deepEqual([status, body.error.code], [403, 'FORBIDDEN'], `${method} ${route}`);
			}
			if (lan) {
				const { status } = await fetch(`http://${lan}:${own.app.port}${at}${route}`, { method, headers: { ...page, 'Content-Type': 'application/json' }, ...(method !== 'GET' && { body: '{}' }) });
				assert.equal(status, 403, `another app on the network: ${method} ${route}`);
			}
			const others = await own.app.call(method, `/api/asset-wallets/${ORDINARY.id}/phones${route}`, {}, page);
			assert.deepEqual([others.status, others.body.ok], [404, false], `${method} ${route} of another wallet`);
			assert.equal((await own.app.call(method, `/api/wallets/${id}/phones${route}`, {}, page)).status, 404);
		}
	});

	assert.equal((await ask('POST', '/invite')).code, 'WALLET_UNAVAILABLE', 'its words come first');
	await own.ask('POST', `/${id}/phrase-saved`);
	const phone = await scans(t, (await ask('POST', '/invite')).uri);
	assert.equal((await phone.request({ op: 'status', units: undefined })).error.code, 'UPDATE_REQUIRED');
	const { code } = (await phone.request({ op: 'claim', label: 'Phone', invite: phone.invite })).result;
	const [{ deviceId, code: shown }] = (await ask('GET', '')).pending;
	assert.deepEqual([deviceId, shown], [phone.deviceId, code]);
	assert.deepEqual(await ask('POST', '/approve', { deviceId, code, spend: true }), { approved: true });
	assert.deepEqual((await phone.request({ op: 'status' })).result.permissions, { spend: true });

	const { result } = await phone.request({ op: 'wallet', action: 'snapshot', args: [] });
	assert.deepEqual([result.wallet.id, result.wallet.assets, result.wallet.lfbw.primaryPubkey, result.balance.totalSats], [id, true, PEER, 0]);
	const why = await until(async () => {
		const { error } = await phone.request({ op: 'wallet', action: 'quoteConversion', args: [{ to: ASSET }] });
		return error.code !== 'CHANNEL_SETTLING' && error;
	}, 'the app to know what is in the wallet');
	assert.deepEqual(why, { code: 'NO_CHANNEL', message: 'This wallet has no channel yet.' });

	assert.deepEqual(await ask('DELETE', '/' + deviceId), { revoked: true });
	assert.equal((await phone.request({ op: 'wallet', action: 'snapshot', args: [] })).error.code, 'DEVICE_NOT_PAIRED');
});
