'use strict';

/**
 * What the tests put in place of a wallet's engine and its Electrum server.
 *
 * engine() lays out a folder the way /opt/beignet is in the image. `start`
 * answers HTTP like a daemon, `init` makes the files of a wallet with asset
 * conversion. Beside it, in notes/<wallet id>/, the stand-in leaves what it was
 * given and asked, and reads says.json at every turn, so that a test can change
 * its answers while it runs. box() puts an app over them.
 *
 * An answer is a result, a refusal ({ status, error }), 'silence' or 'exit'.
 * As { then: ... } it comes after what was asked is done, so that only the
 * answer is lost, or not true.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const markers = require('../engine');

const SAYS = 'says.json';
const REGTEST = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
const MAINNET = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
const ASSET = 'a5'.repeat(32);
const STARTED = Date.now();

function json(file, otherwise) {
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return otherwise;
	}
}

function lines(file) {
	try {
		return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
	} catch {
		return [];
	}
}

/** The folder of the engine, with the module unless `module` is false. */
function engine(root, { module = true, refusesAlone = false, real } = {}) {
	const write = (file, text) => {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(path.join(root, file), text);
	};
	const literals = (...lists) => lists.flat().join('\n');
	const beignet = 'node_modules/beignet/';
	write(beignet + 'package.json', JSON.stringify({ name: 'beignet', version: '0.47.11' }));
	write(beignet + 'dist/cli/cli.js',
		`// --asset-conversion BEIGNET_EXTENSIONS\nrequire(${JSON.stringify(__filename)}).cli(${JSON.stringify({ root, real })});\n`);
	write(beignet + 'dist/cli/openapi.js', literals(markers.LFBW_ROUTE_MARKERS, markers.JIT_QUOTE_MARKERS,
		markers.GUARDIAN_HOSTING_MARKERS, markers.GUARDIAN_ROTATION_MARKERS, markers.FFOR_ROUTE_MARKERS));
	write(beignet + 'dist/cli/daemon.js', literals(markers.DRAIN_ROUTE_MARKERS, markers.PRIMARIES_ROUTE_MARKERS,
		markers.CHANNEL_SEND_ROUTE_MARKERS));
	write(beignet + 'dist/cli/config.js', literals(markers.RECOVERY_AUTO_APPLY_MARKERS, markers.TOR_PROXY_SCOPE_MARKERS));
	write(beignet + 'dist/cli/daemon-options.js', literals(markers.FFOR_ROLE_MARKERS));
	write(beignet + 'dist/lightning/channel/auxiliary-api.js', refusesAlone ? "'finalProviderRequired:v1'" : '');
	if (module) {
		write('assets/loader.js', '');
		write('node_modules/ts-tap/package.json', '{}');
		write('node_modules/@ts-tap/beignet/package.json', '{}');
	}
	const notes = (id) => path.join(root, 'notes', id);
	return {
		root,
		bin: path.join(root, beignet, 'dist/cli/cli.js'),
		loader: path.join(root, 'assets/loader.js'),
		/** The answers of one wallet's daemon, or of every one without its own. */
		says(answers, id = '') {
			fs.mkdirSync(notes(id), { recursive: true });
			const file = path.join(notes(id), SAYS);
			fs.writeFileSync(file + '.new', JSON.stringify(answers));
			fs.renameSync(file + '.new', file);
		},
		environment: (id) => json(path.join(notes(id), 'environment.json')),
		asked: (id) => lines(path.join(notes(id), 'asked')),
		/** The transactions that reached the network, one line for each time. */
		sent: (id) => lines(path.join(notes(id), 'sent')),
		starts: (id) => lines(path.join(notes(id), 'starts')).length,
		inits: () => lines(path.join(notes(''), 'inits')).map((line) => JSON.parse(line))
	};
}

function cli({ root, real }) {
	const command = process.argv[2];
	const wallet = path.basename(path.dirname(process.env.BEIGNET_DATA_DIR));
	const all = path.join(root, 'notes');
	const own = path.join(all, wallet);
	const says = () => ({ ...json(path.join(all, SAYS), {}), ...json(path.join(own, SAYS), {}) });
	const print = (packet) => process.stdout.write(JSON.stringify(packet).slice(0, says().cut) + '\n');
	const refuse = (code, message) => {
		print({ ok: false, error: { code, message } });
		process.exitCode = 1;
	};
	fs.mkdirSync(own, { recursive: true });
	if (command === 'init') {
		fs.appendFileSync(path.join(all, 'inits'), JSON.stringify({ args: process.argv.slice(3), env: process.env }) + '\n');
		const { init, stopInit } = says();
		if (stopInit) stopAtWrite(stopInit);
		if (real) return require(real);
		return init === undefined ? makeWallet(print, refuse) : refuse('FATAL', init);
	}
	fs.appendFileSync(path.join(own, 'starts'), 'start\n');
	fs.writeFileSync(path.join(own, 'environment.json'), JSON.stringify(process.env));
	const { start, stays } = says();
	const refusal = Array.isArray(start) ? start[lines(path.join(own, 'starts')).length - 1] : start;
	if (refusal && stays) setInterval(() => {}, 1000);
	if (refusal) return refuse('START_FAILED', refusal);
	process.on('SIGTERM', () => setTimeout(() => process.exit(0), says().ending ?? 0));
	http.createServer(async (req, res) => {
		const { pathname, searchParams } = new URL(req.url, 'http://stand-in');
		const route = req.method + ' ' + pathname;
		fs.appendFileSync(path.join(own, 'asked'), req.method + ' ' + req.url + '\n');
		let body = '';
		for await (const chunk of req) body += chunk;
		const said = says()[route];
		const does = () => coins(own, says())[route]?.(body ? JSON.parse(body) : Object.fromEntries(searchParams)) ??
			usual()[route] ?? (req.method === 'GET' ? [] : {});
		if (said?.then) does();
		const answer = said?.then ?? said ?? does();
		if (answer === 'silence') return;
		if (answer === 'exit') process.exit(1);
		// A sweep that nobody took has an `error` too, and is a result.
		const refusal = answer.error?.code && answer;
		res.writeHead(refusal ? refusal.status ?? 200 : 200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify(refusal ? { ok: false, error: refusal.error } : { ok: true, result: answer }));
	}).listen(Number(process.env.BEIGNET_DAEMON_PORT), process.env.BEIGNET_DAEMON_HOST, () =>
		print({ ok: true, result: { message: 'Node started' } }));
}

/** What the daemon and its asset module answer when a test says nothing, in the shapes of the module's own types. */
function usual() {
	const nodeId = '02' + crypto.createHash('sha256').update(process.env.BEIGNET_ALIAS).digest('hex');
	const peer = process.env.CHICORY_ASSET_PRIMARY ?? null;
	const info = { role: 'wallet', ready: true, reason: null, network: process.env.BEIGNET_NETWORK, converts: true,
		primary: { peer, connected: false, converts: null, reason: peer ? 'PEER_UNREACHABLE' : 'NO_PRIMARY' },
		backup: { state: 'unknown' }, failing: [], now: STARTED };
	return {
		'GET /health': { status: 'ready', uptime: 1, blockHeight: 101, electrumConnected: true, peerCount: 0,
			channelCount: 0, readyChannelCount: 0 },
		'GET /info': { nodeId, alias: process.env.BEIGNET_ALIAS, network: process.env.BEIGNET_NETWORK, listening: true },
		'GET /balance': { onchain: 0, lightning: 0, total: 0, unsettledSats: 0, splicingSats: 0 },
		'GET /x/assets/info': process.env.BEIGNET_EXTENSIONS ? info
			: { status: 404, error: { code: 'NOT_FOUND', message: 'No route: GET /x/assets/info' } },
		'GET /x/assets/state': { unit: null, channel: null, assetBalance: null, onChain: { assets: [], reason: null },
			send: { maxUnits: '0', reason: 'NO_CHANNEL' }, receive: { maxUnits: '0', reason: 'NO_CHANNEL' }, othersClosing: 0, conversion: null },
		'GET /x/assets/assets': peer ? [{ assetId: ASSET, shortId: ASSET.slice(0, 6) + '\u{2026}' + ASSET.slice(-6), name: 'Regtest dollars',
			ticker: 'TUSD', decimals: 2, source: 'issuer', bid: null, ask: null, priceAt: null, now: STARTED }]
			: { status: 409, error: { code: 'NO_PRIMARY', message: 'This wallet has no primary, so there is nobody to ask.' } }
	};
}

/**
 * The coins that a test puts in says.json as `coins: [{ sats, height }]`, and the
 * engine's sweeps of them. A sweep is one signed transaction: `prepare` keeps
 * it, `submit` sends that one, however often it is asked, and another request is
 * another one. With `network: false` nothing that is sent arrives, and `mined`
 * is what a block has taken in.
 */
function coins(own, { coins: all = [], network = true, mined = false, age = 0 }) {
	const file = path.join(own, 'sweeps.json');
	const kept = () => json(file, {});
	const refuse = (code, status = 400) => ({ status, error: { code, message: 'The engine says ' + code } });
	const shown = ({ inputs, ...sweep }) => ({ ...sweep, status: sweep.status === 'submitted' && mined ? 'confirmed' : sweep.status });
	const keep = (sweep) => {
		fs.writeFileSync(file, JSON.stringify({ ...kept(), [sweep.requestId]: sweep }));
		return shown(sweep);
	};
	const holds = (sweep, { txid }) => sweep.inputs.includes(txid);
	const listed = () => all.map(({ sats, height = 100 }, i) => ({ txid: String(i).padStart(64, 'c'), vout: 0, valueSats: sats, height }))
		.filter((coin) => !Object.values(kept()).some((sweep) => sweep.broadcastAccepted && holds(sweep, coin)))
		.map((coin) => ({ ...coin, address: 'bcrt1qcoin', frozen: Object.values(kept()).some((sweep) => sweep.status !== 'cancelled' && holds(sweep, coin)) }));
	return {
		'GET /utxos': listed,
		'POST /address/new': () => ({ address: 'bcrt1qdeposit' + all.length }),
		'POST /address/validate': ({ address }) => ({ address, valid: address.startsWith('bcrt1') }),
		'GET /fees/estimates': () => ({ fast: 4, normal: 2, slow: 1, minimum: 1, timestamp: 1 }),
		'POST /onchain/sweep/prepare'({ requestId, address, satsPerVbyte, inputOutpoints, debitSats, maxFeeSats }) {
			if (kept()[requestId]) return shown(kept()[requestId]);
			const inputs = inputOutpoints.map(({ txid }) => txid);
			const spent = listed().filter(({ txid, frozen }) => inputs.includes(txid) && !frozen);
			if (spent.length !== inputs.length) return refuse('SWEEP_INPUT_UNAVAILABLE');
			if (spent.reduce((sum, { valueSats }) => sum + valueSats, 0) !== debitSats) return refuse('SWEEP_QUOTE_EXPIRED');
			const sweep = { requestId, address, status: 'preparing', debitSats, createdAt: Date.now() - age, inputs };
			keep(sweep);
			const feeSats = 110 * satsPerVbyte;
			if (feeSats > maxFeeSats || debitSats - feeSats < 294) return refuse('SEND_FAILED');
			const txid = crypto.createHash('sha256').update(requestId).digest('hex');
			return keep({ ...sweep, status: 'prepared', txid, feeSats, amountSats: debitSats - feeSats });
		},
		'POST /onchain/sweep/submit'({ requestId }) {
			const { error, ...sweep } = kept()[requestId] ?? {};
			if (!sweep.txid || sweep.status === 'cancelled') return refuse('SWEEP_NOT_PREPARED', 409);
			if (!network) return keep({ ...sweep, status: 'submitted', error: 'no answer' });
			fs.appendFileSync(path.join(own, 'sent'), sweep.txid + '\n');
			return keep({ ...sweep, status: 'submitted', broadcastAccepted: true });
		},
		'POST /onchain/sweep/cancel'({ requestId }) {
			const sweep = kept()[requestId];
			if (!sweep) return refuse('NOT_FOUND', 404);
			return sweep.status === 'submitted' ? refuse('SWEEP_ALREADY_SUBMITTED', 409) : keep({ ...sweep, status: 'cancelled' });
		},
		'GET /onchain/sweep': ({ requestId }) => kept()[requestId] ? shown(kept()[requestId]) : refuse('NOT_FOUND', 404)
	};
}

/** What `init` leaves, in its order. Stopped, it goes on with the words of a database that is there, or takes new ones. */
function makeWallet(print, refuse) {
	const network = process.argv[process.argv.indexOf('--network') + 1];
	const dir = path.join(process.env.HOME, '.beignet');
	const data = process.env.BEIGNET_DATA_DIR;
	const file = path.join(dir, 'config.json');
	const pending = path.join(dir, 'final-wallet-init.pending');
	const databases = [network + '.db', network + '.db.opening-signer'].map((name) => path.join(data, name));
	if (!process.argv.includes('--asset-conversion')) return refuse('FATAL', 'not a wallet with asset conversion');
	if (fs.existsSync(file)) return print({ ok: true, result: { message: 'Config already exists', network } });
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const write = (to, text) => {
		fs.writeFileSync(to + '.tmp', text, { mode: 0o600 });
		fs.renameSync(to + '.tmp', to);
	};
	const mnemonic = (fs.existsSync(databases[0]) && json(pending)?.mnemonic) || require('bip39').generateMnemonic();
	const config = JSON.stringify({ mnemonic, dataDir: data, network, finalTaprootWallet: true, assetConversion: true });
	write(pending, config);
	for (const database of databases) if (!fs.existsSync(database)) write(database, 'stand-in');
	write(file, config);
	fs.rmSync(pending);
	print({ ok: true, result: { message: 'Initialized', network, mnemonic } });
}

const WRITES = ['appendFileSync', 'chmodSync', 'closeSync', 'fsyncSync', 'linkSync', 'mkdirSync', 'mkdtempSync',
	'openSync', 'renameSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'writeFileSync', 'writeSync'];

/** Calls `at(n)` before the nth call that writes. Gives back the way to undo it. */
function watchWrites(at) {
	let n = 0;
	let inside = false;
	const before = WRITES.map((name) => [name, fs[name]]);
	for (const [name, write] of before) {
		fs[name] = (...args) => {
			if (inside || (name === 'openSync' && (args[1] ?? 'r') === 'r')) return write.apply(fs, args);
			at(++n);
			inside = true;
			try {
				return write.apply(fs, args);
			} finally {
				inside = false;
			}
		};
	}
	return () => before.forEach(([name, write]) => { fs[name] = write; });
}

/** Kills this process before its nth write. `count` is a file that gets the number of writes instead. */
function stopAtWrite({ at, count }) {
	let n = 0;
	watchWrites((write) => {
		n = write;
		if (write === at) process.kill(process.pid, 'SIGKILL');
	});
	if (count) process.on('exit', () => fs.writeFileSync(count, String(n)));
}

/** An Electrum server that knows which chain it is on and how high it is. */
async function electrum(t, { chain = 'regtest', height = 101 } = {}) {
	const results = {
		'server.version': ['Stand-in 1.0', '1.4'],
		'blockchain.headers.subscribe': { height, hex: '' },
		'server.features': { genesis_hash: { regtest: REGTEST, mainnet: MAINNET }[chain] }
	};
	const sockets = new Set();
	const server = net.createServer((socket) => {
		sockets.add(socket);
		let rest = '';
		socket.on('error', () => {});
		socket.on('close', () => sockets.delete(socket));
		socket.on('data', (bytes) => {
			const asked = (rest + bytes).split('\n');
			rest = asked.pop();
			for (const { id, method } of asked.map((line) => JSON.parse(line))) {
				socket.write(JSON.stringify({ id, result: results[method] ?? null }) + '\n');
			}
		});
	});
	const listen = (port) => new Promise((resolve) => server.listen(port, '0.0.0.0', resolve));
	await listen(0);
	const { port } = server.address();
	const close = () => new Promise((resolve) => {
		for (const socket of sockets) socket.destroy();
		server.close(resolve);
	});
	t.after(close);
	return { host: '127.0.0.1', port, tls: false, close, open: () => listen(port) };
}

/** The first of 60 ports in a row that are free. The one before them is held until the test ends, so that no other test gets this row. */
async function freePorts(t) {
	const listen = (port) => new Promise((resolve) => {
		const server = net.createServer();
		server.once('error', () => resolve(null));
		server.listen(port, '0.0.0.0', () => resolve(server));
	});
	const close = (server) => new Promise((resolve) => server.close(resolve));
	for (;;) {
		const first = 20000 + 61 * crypto.randomInt(400);
		const held = await listen(first);
		if (!held) continue;
		const row = await Promise.all(Array.from({ length: 60 }, (_, i) => listen(first + 1 + i)));
		await Promise.all(row.filter(Boolean).map(close));
		if (row.every(Boolean)) {
			t.after(() => close(held));
			return first + 1;
		}
		await close(held);
	}
}

/** Waits for an answer that is not false, null or undefined. */
async function until(ask, what, ms = 30000) {
	const end = Date.now() + ms;
	for (;;) {
		const answer = await ask();
		if (answer) return answer;
		if (Date.now() > end) throw new Error('Waited in vain for ' + what);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Runs the app's real server over a data folder, in an environment built from nothing. */
async function serve(t, { data, bin = '', env = {} }) {
	const child = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
		env: { PATH: process.env.PATH, PORT: '0', DATA_DIR: data, PUBLIC_DIR: path.join(data, 'no-page'),
			BEIGNET_TRUST_ALL: '1', BEIGNET_BIN: bin, ...env },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let output = '';
	for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
	const gone = once(child, 'exit');
	const stop = async () => {
		child.kill('SIGTERM');
		const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
		await gone;
		clearTimeout(timer);
	};
	t.after(stop);
	const port = await until(() => {
		if (child.exitCode !== null) throw new Error('The server ended: ' + output);
		return /listening on :(\d+)/.exec(output)?.[1];
	}, 'the server');
	const origin = 'http://127.0.0.1:' + port;
	return {
		origin,
		port: Number(port),
		stop,
		output: () => output,
		async call(method, route, body, headers = {}) {
			const response = await fetch(origin + route, {
				method,
				headers: { ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...headers },
				body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
			});
			const bytes = Buffer.from(await response.arrayBuffer());
			const isJson = /json/.test(response.headers.get('content-type'));
			return { status: response.status, body: isJson ? JSON.parse(bytes) : bytes, headers: response.headers };
		}
	};
}

const ORDINARY = {
	id: 'aaaaaaaa-0000-0000-0000-000000000000',
	words: 'legal winner thank year wave sausage worth useful legal winner thank yellow'
};

/** A data folder with one ordinary wallet, which is stopped. */
function layOut(data) {
	const secrets = path.join(data, 'wallets', ORDINARY.id, 'secrets');
	fs.mkdirSync(secrets, { recursive: true });
	fs.writeFileSync(path.join(secrets, 'mnemonic'), ORDINARY.words);
	fs.writeFileSync(path.join(secrets, 'api_token'), 'a'.repeat(64));
	fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify([{ id: ORDINARY.id, name: 'Spending', network: 'regtest',
		electrum: { host: '127.0.0.1', port: 9, tls: false }, onchainOnly: true, port: 3101, running: false }]));
}

/** The app over such a folder, with an engine and an Electrum server beside it. */
async function box(t, { ordinary = true, server = {}, env = {}, ...engineOptions } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-asset-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const data = path.join(root, 'data');
	fs.mkdirSync(data);
	if (ordinary) layOut(data);
	const standIn = engine(path.join(root, 'engine'), engineOptions);
	const { close, open, ...endpoint } = await electrum(t, server);
	const port = await freePorts(t);
	const own = {
		root, data, standIn, endpoint, close, open,
		records: () => json(path.join(data, 'registry.json'), []),
		folder: (id) => path.join(data, 'wallets', id),
		async run() {
			own.app = await serve(t, { data, bin: standIn.bin, env: { CHILD_PORT_BASE: String(port), CHILD_PORT_MAX: String(port + 3), ...env } });
			return own;
		},
		/** One request of the owner's page. */
		ask: (method, route = '', body = undefined) => own.app.call(method, '/api/asset-wallets' + route, body, { 'x-chicory-asset-wallet': '1' }),
		make: (more) => own.ask('POST', '', { network: 'regtest', name: 'Dollars', electrum: endpoint, ...more }),
		remove: (id, body = { name: 'Dollars' }) => own.app.call('DELETE', '/api/wallets/' + id, body, { 'x-chicory-remove-wallet': '1' }),
		async state(id) {
			const { result } = (await own.ask('GET', '/' + id)).body;
			assert.equal(!result.reason, result.ready, 'it says why it is not ready, and nothing else: ' + JSON.stringify(result));
			assert.ok(result.running || !result.ready, 'ready, and nobody answers');
			return result;
		},
		/** Waits until the wallet says this reason, or until it is ready. */
		reaches: (id, code, ms) => until(async () => {
			const state = await own.state(id);
			return (code === 'ready' ? state.ready : state.reason?.code === code) && state;
		}, `the wallet to say ${code}`, ms),
		/** Every reason that the wallet gives until `done` resolves. */
		async reasons(id, done) {
			const seen = new Set();
			let ended = false;
			const wait = done.finally(() => { ended = true; });
			while (!ended) seen.add((await own.state(id)).reason?.code ?? 'ready');
			await wait;
			return [...seen];
		}
	};
	return own;
}

module.exports = { ORDINARY, box, cli, electrum, engine, freePorts, layOut, serve, until, watchWrites };
