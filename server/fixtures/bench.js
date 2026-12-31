'use strict';

/**
 * One asset wallet of the app with its daemon and a chain, all in this process,
 * under a clock that the test moves. Everything that the app writes, asks and
 * does passes `own.event`, so that a test can stop it at any one of them.
 */
const { mock } = require('node:test');
const { AssetWallets } = require('../asset-wallets');
const { chainOf, inMemory, node } = require('./stand-in-node');
const { paid } = require('./stand-in-payments');
const { ASSET } = require('./stand-in-switch');

const PEER = '02' + '11'.repeat(32);
const TO = 'bcrt1qowner';
const LOOKS = /^(GET |POST \/(wallet\/refresh|channel\/funding-quote|address\/validate)|chain)/;

class Stopped extends Error {}

function bench(says = {}) {
	const own = {
		says: { primary: true, ...says },
		chain: chainOf(inMemory()),
		log: [],
		/** Every event, as `what` with what it was given, and with how things stood before it. */
		events: [],
		faults: new Map(),
		/** The daemon's answers and the app's view of it, both gone with a stop. */
		id: 'w',
		calls: (route) => own.events.filter(({ what, done }) => what === route && done),
		asked: 0
	};
	const disk = inMemory();
	let kept = JSON.stringify({ id: 'w', name: 'Dollars', network: 'regtest', assets: true, electrum: {}, primary: PEER + '@127.0.0.1:9735', phrasePending: false,
		files: 'f1'.repeat(32) });
	let memory;
	let life;
	let late = [];

	const daemon = (route, body, name) => node({ disk, memory, chain: own.chain, says: own.says, peer: PEER })(route, body, name);
	const daemonStarts = () => {
		memory = {};
		late = [];
		own.rt.proc = {};
		own.rt.startedAt = Date.now();
	};

	/** The app starts on what is on the disk, and its daemon with it. */
	own.boot = () => {
		life = {};
		const record = JSON.parse(kept);
		const runtime = {};
		const registry = {
			get: () => undefined,
			asset: (id = 'w') => (id === 'w' ? record : undefined),
			assetList: () => [record],
			upsertPersisted(rec) {
				own.write(rec);
				Object.assign(record, rec);
			}
		};
		own.assets = new AssetWallets({ registry, runtimeState: () => runtime, _log: (id, line) => own.log.push(line),
			paths: () => ({ base: own.folder }), engineVersion: '0.47.14' });
		own.rt = own.assets._live('w');
		daemonStarts();
		const mine = life;
		own.assets.call = (rec, method, route, timeoutMs, body, name) => {
			const { pathname, searchParams } = new URL(route, 'http://daemon');
			const given = body ?? Object.fromEntries(searchParams);
			return own.event(mine, method + ' ' + pathname, name ? { ...given, name } : given, async () => {
				const answer = daemon(method + ' ' + pathname, given, name) ?? {};
				if (answer === 'silence') throw new Error('no answer');
				return answer.error?.code ? { ok: false, ...answer } : { ok: true, result: answer };
			});
		};
		own.assets.channel._askChain = (rec, questions) => own.event(mine, 'chain', questions, async () => {
			if (own.says.server === false) throw new Error('no answer');
			const answers = questions.map(([method, ...params]) => own.chain.answer(method, params));
			if (answers.includes(undefined)) throw new Error('refused');
			return answers;
		});
		Object.assign(own.rt.asset, { info: daemon('GET /x/assets/info'), ready: true });
	};

	/** What the app asks its daemon every few seconds, and what it does then. */
	own.now = async () => {
		const { assets, rt } = own;
		// Its look at what the wallet needs from outside is not of this bench.
		rt.asset.keptAt = Infinity;
		await assets._ask(assets.registry.asset('w'), rt, rt.proc);
		clearTimeout(rt.chainWatch);
		await rt.asset.stepping;
	};

	const state = () => kept + disk.names().map((name) => JSON.stringify(disk.read(name))) + own.chain.all().map(({ txid, height }) => txid + height) + !!memory.talking;
	const note = (what, given) => own.events.push({ what, given, state: own.tracing && state() });
	const stops = () => {
		life = null;
		throw new Stopped('the app stopped');
	};

	own.write = (rec) => {
		if (!life) throw new Stopped();
		const at = note('write', rec);
		const fault = own.faults.get(at);
		if (fault === 'stops before') stops();
		if (fault === 'fails') throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
		kept = JSON.stringify(rec);
		own.events[at - 1].done = true;
		if (fault === 'stops after') stops();
	};

	own.event = async (mine, what, given, does) => {
		if (life !== mine) throw new Stopped();
		const at = note(what, given);
		own.before?.(what);
		const fault = own.faults.get(at);
		for (const act of late.splice(0)) await act().catch(() => {});
		const really = async () => {
			own.events[at - 1].done = true;
			return does();
		};
		if (fault === 'stops before') stops();
		if (fault === 'lost') throw new Error('no answer');
		if (fault === 'late') {
			late.push(really);
			throw new Error('no answer');
		}
		if (fault === 'daemon ends before') {
			daemonStarts();
			throw new Error('no answer');
		}
		if (fault === 'twice') await really();
		const answer = await really();
		own.after?.(what);
		if (fault === 'stops after') stops();
		if (fault === 'daemon ends after') daemonStarts();
		if (fault === 'daemon ends after' || fault === 'no answer') throw new Error('no answer');
		return answer;
	};

	own.stopped = () => !life;
	/** What can go wrong at this event. */
	own.faultsOf = ({ what }) => (what === 'write' ? ['stops before', 'fails', 'stops after']
		: LOOKS.test(what) ? ['lost', 'stops before', 'daemon ends before']
			: ['lost', 'no answer', 'late', 'twice', 'stops before', 'stops after', 'daemon ends before', 'daemon ends after']);

	/** The next step of the app, and a new start of one that has stopped. */
	own.step = async (ms = 5000) => {
		mock.timers.tick(ms);
		if (!life) own.boot();
		await own.now();
	};
	/** What the page shows. A refusal has its code, and an answer that is lost is `NO_ANSWER`. */
	own.ask = async (asks) => {
		if (!life) own.boot();
		const { assets } = own;
		const answer = await asks(assets).catch((err) => {
			if (err instanceof Stopped) return { error: 'STOPPED' };
			if (!err.code) throw err;
			return { error: err.code };
		});
		// A press has begun the next step.
		await assets.turns.get('w')?.catch(() => {});
		return answer;
	};
	own.page = () => own.ask(({ coins }) => coins.read('w'));
	own.sendBack = (to = TO) => own.ask(({ coins }) => coins.review('w', to));
	own.send = (requestId) => own.ask(({ coins }) => coins.send('w', requestId));
	own.review = (to = TO) => own.ask(({ channel }) => channel.review('w', to));
	own.agree = (leaving) => own.ask(({ channel }) => channel.agree('w', leaving));
	own.stay = (leaving) => own.ask(({ channel }) => channel.stay('w', leaving));
	own.force = (requestId, { leastSats }) => own.ask(({ channel }) => channel.force('w', { requestId, leastSats }));
	own.offer = (to = ASSET, satPerVbyte = undefined) => own.ask(({ switches }) => switches.review('w', { to, satPerVbyte }));
	own.turn = (id) => own.ask(({ switches }) => switches.agree('w', { id }));
	own.forget = (id) => own.ask(({ switches }) => switches.forget('w', { id }));
	own.again = () => {
		own.asked++;
		return own.ask(({ channel }) => channel.again('w'));
	};

	own.vain = async () => new Error('Waited in vain. The page says ' + JSON.stringify(await own.page()) + ' and the log\n' + own.log.join('\n'));
	/** Steps until the page says so. Gives the page. */
	own.until = async (says, { ms = 60000, steps = 100 } = {}) => {
		for (let i = 1; i <= steps; i++) {
			await own.step(ms);
			const page = await own.page();
			if (!page.error && says(page)) return page;
		}
		throw await own.vain();
	};
	/** A block, and what the app and the page make of it. */
	own.block = async (blocks = 1) => {
		own.chain.mine(blocks);
		await own.step(60000);
		return own.page();
	};
	own.record = () => JSON.parse(kept);
	own.writes = (change) => {
		kept = JSON.stringify({ ...JSON.parse(kept), ...change });
		own.boot();
	};

	own.disk = () => disk.read('node') ?? { openings: [], payments: [] };
	/** Somebody else than this app asks the daemon: a phone, or a request that comes late. */
	own.other = (route, body) => daemon(route, body);
	/** The engine keeps this coin for something of its own, such as the fee of claiming a payment. */
	own.holds = (txid, vout = 0) => {
		const now = own.disk();
		disk.write('node', { ...now, frozen: { ...now.frozen, [txid + vout]: Number.MAX_SAFE_INTEGER } });
	};
	/** By itself, at a later block. */
	own.lets = (txid, vout = 0) => {
		const { frozen: { [txid + vout]: gone, ...frozen }, ...now } = own.disk();
		disk.write('node', { ...now, frozen });
	};
	/** The wallet pays somebody, from wherever that was asked. */
	own.pays = (channel, sats, status = 'COMPLETED') => {
		const now = own.disk();
		disk.write('node', { ...now, payments: [...now.payments, { channel, sats, metadata: {}, status, createdAt: Date.now() }] });
	};
	/** The wallet has spent its units down to these. */
	own.spends = (units = 0) => {
		const { openings, ...now } = own.disk();
		disk.write('node', { ...now, openings: openings.map((opening) => (opening.state ? opening : { ...opening, units, spent: !units })) });
	};
	/** Somebody pays a request of the wallet's. */
	own.paid = (paymentHash, sats) => {
		const now = own.disk();
		paid(now, paymentHash, sats);
		disk.write('node', now);
	};
	/** What the app says to a removal. Its processes and its folder are not of this bench. */
	own.remove = (consent) => own.ask(async (assets) => {
		await assets._turn('w', async (rec, rt) => {
			const sure = await assets._refuseIfChannels(rec, rt, 'removed', consent?.giveUp);
			await assets.coins.refuseIfSending(rec);
			await assets._refuseIfCoins(rec, consent?.giveUp || sure);
		}, () => null);
		return {};
	});
	/** The way out, agreed to as it is shown. */
	own.leave = async () => {
		const { leaving, error } = await own.review();
		return error ? { error } : own.agree(leaving);
	};
	own.boot();
	return own;
}

module.exports = { PEER, TO, bench };
