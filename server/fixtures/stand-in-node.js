'use strict';

/**
 * What the stand-in daemon does with coins, its one channel and payments, and
 * the chain that it does it on. The transactions are real ones without
 * signatures, so that what the app looks for in them is there. A block comes
 * when a test says so, and takes in everything that was sent.
 *
 * What the daemon writes on its `disk` it knows again after its end, like the
 * engine: a sweep before it is signed, an opening that both sides know, a
 * payment before it leaves, the end of a channel. Its `memory` it forgets.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Transaction } = require('bitcoinjs-lib');
const { invoices } = require('./stand-in-payments');
const { switches } = require('./stand-in-switch');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest();
const sum = (list, of) => list.reduce((sats, one) => sats + of(one), 0);

/** Things by name, in a folder that processes share. */
function onDisk(dir) {
	const at = (name) => path.join(dir, name);
	fs.mkdirSync(dir, { recursive: true });
	return {
		read: (name) => (fs.existsSync(at(name)) ? JSON.parse(fs.readFileSync(at(name), 'utf8')) : undefined),
		write(name, value) {
			fs.writeFileSync(at(name + '.new'), JSON.stringify(value));
			fs.renameSync(at(name + '.new'), at(name));
		},
		remove: (name) => fs.rmSync(at(name)),
		names: () => fs.readdirSync(dir).filter((name) => !name.endsWith('.new'))
	};
}

/** The same in this process alone. */
function inMemory(things = new Map()) {
	return {
		read: (name) => (things.has(name) ? JSON.parse(things.get(name)) : undefined),
		write: (name, value) => { things.set(name, JSON.stringify(value)); },
		remove: (name) => things.delete(name),
		names: () => [...things.keys()]
	};
}

/** An output of the wallet's own, and one that needs two or has to wait, or is somebody else's. */
const OURS = '0014c0c0c0c0';
const ours = (name) => Buffer.concat([Buffer.from(OURS, 'hex'), sha256(name).subarray(0, 16)]);
const locked = (name) => Buffer.concat([Buffer.from('5120', 'hex'), sha256(name)]);
const isOurs = ({ script }) => script.toString('hex').startsWith(OURS);
const idOf = ({ hash }) => Buffer.from(hash).reverse().toString('hex');

function transaction(inputs, outputs) {
	const tx = new Transaction();
	tx.version = 2;
	for (const { txid, vout } of inputs) tx.addInput(Buffer.from(txid, 'hex').reverse(), vout);
	for (const [script, sats] of outputs) if (sats >= 330) tx.addOutput(script, sats);
	return tx;
}

/** Makes it one side's own ending, which carries its number in these two fields. */
function numbered(tx) {
	tx.locktime = 0x20000001;
	tx.ins[0].sequence = 0x80000000;
	return tx;
}

const parsed = new Map();
function parse(txid, hex) {
	if (!parsed.has(txid)) parsed.set(txid, Transaction.fromHex(hex));
	return parsed.get(txid);
}

/** The chain that is kept in `store`. */
function chainOf(store) {
	const height = () => store.read('height') ?? 101;
	const all = () => store.names().filter((name) => name !== 'height').map((txid) => {
		const { hex, seen, held, at } = store.read(txid);
		return { txid, hex, tx: parse(txid, hex), height: !held && seen < height() ? seen + 1 : 0, at };
	});
	const chain = {
		height,
		mine: (blocks = 1) => store.write('height', height() + blocks),
		all,
		get: (txid) => all().find((one) => one.txid === txid),
		/** Blocks on it, itself included. */
		depth(txid) {
			const there = chain.get(txid)?.height;
			return there ? height() - there + 1 : 0;
		},
		/** The first one that spends a coin stays, and it is one however often it comes. */
		send(tx) {
			const txid = tx.getId();
			const known = all();
			const other = known.find((one) => one.txid !== txid && one.tx.ins.some((a) => tx.ins.some((b) => a.index === b.index && a.hash.equals(b.hash))));
			if (other) return false;
			if (!known.some((one) => one.txid === txid)) store.write(txid, { hex: tx.toHex(), seen: height(), at: Date.now() });
			return true;
		},
		/** No block takes it from now on, as if its fee were too low. */
		hold: (txid, held = true) => store.write(txid, { ...store.read(txid), held, seen: height() }),
		drop: (txid) => store.remove(txid),
		/** Somebody sends this much to the wallet. */
		deposit(sats) {
			const from = sha256(`deposit ${store.names().length} ${sats}`).toString('hex');
			const tx = transaction([{ txid: from, vout: 0 }], [[ours(from), sats]]);
			chain.send(tx);
			return tx.getId();
		},
		/** What has arrived at an address of somebody else, one figure for each transaction. */
		paidTo: (address) => all().flatMap(({ tx }) => tx.outs.filter(({ script }) => script.equals(locked(address))).map(({ value }) => value)),
		feeOf(txid) {
			const { tx } = chain.get(txid);
			const known = new Map(all().map((one) => [one.txid, one.tx]));
			return sum(tx.ins, (input) => known.get(idOf(input)).outs[input.index].value) - sum(tx.outs, ({ value }) => value);
		},
		/** What an Electrum server says. Undefined is a refusal. */
		answer(method, [asked] = []) {
			if (method === 'blockchain.headers.subscribe') return { height: height(), hex: '' };
			if (method === 'blockchain.transaction.get') return chain.get(asked)?.hex;
			if (method !== 'blockchain.scripthash.get_history') return undefined;
			const known = new Map(all().map((one) => [one.txid, one]));
			const pays = (output) => output && sha256(output.script).reverse().toString('hex') === asked;
			return [...known.values()].filter(({ tx }) => tx.outs.some(pays) || tx.ins.some((input) => pays(known.get(idOf(input))?.tx.outs[input.index])))
				.map(({ txid, height }) => ({ tx_hash: txid, height }));
		}
	};
	return chain;
}

const refuse = (code, status = 400) => ({ status, error: { code, message: 'The engine says ' + code } });

/** The wallet's coins on a chain, of which none is frozen, and its transactions. */
function coinsOn(chain) {
	const known = chain.all();
	const spent = new Set(known.flatMap(({ tx }) => tx.ins.map((input) => idOf(input) + input.index)));
	return known.flatMap(({ txid, tx, height }) => tx.outs.flatMap((output, vout) =>
		isOurs(output) && !spent.has(txid + vout) ? [{ txid, vout, valueSats: output.value, height }] : []));
}
function transactionsOn(chain) {
	const known = new Map(chain.all().map((one) => [one.txid, one]));
	return [...known.values()].map(({ tx, txid, height, at }) => {
		const spent = tx.ins.map((input) => known.get(idOf(input))?.tx.outs[input.index]).filter((from) => from && isOurs(from));
		const came = tx.outs.filter(isOurs);
		const valueSats = sum(came, ({ value }) => value) - sum(spent, ({ value }) => value);
		return { ours: came.length + spent.length, row: { txid, type: valueSats < 0 ? 'sent' : 'received', valueSats, confirmed: height > 0, ...(height && { height }), timestamp: at } };
	}).filter(({ ours }) => ours).map(({ row }) => row);
}

/**
 * The engine's sweeps, of the coins in `chain` or of those that a test puts in
 * says.json as `coins: [{ sats, height }]`. A sweep is one signed transaction:
 * `prepare` keeps it, `submit` sends that one, however often it is asked, and
 * another request is another one. With `network: false` nothing that is sent
 * arrives, with `unfit` no request is ever fit for the engine, and without a
 * chain `mined` is what a block has taken in.
 */
function coins({ disk, chain, says: { coins: all = [], network = true, unfit = false, mined = false, age = 0, rate = 2, estimated = 0, frozen = false }, pledged = [], sent }) {
	const kept = () => disk.read('sweeps') ?? {};
	const taken = ({ txid }) => (chain ? chain.depth(txid) > 0 : mined);
	const shown = ({ inputs, hex, ...sweep }) => ({ ...sweep, status: sweep.status === 'submitted' && taken(sweep) ? 'confirmed' : sweep.status });
	const keep = (sweep) => {
		disk.write('sweeps', { ...kept(), [sweep.requestId]: sweep });
		return shown(sweep);
	};
	const holds = (sweep, { txid, vout }) => sweep.inputs.includes(txid + vout);
	const there = () => (chain ? coinsOn(chain) : all.map(({ sats, height = 100 }, i) => ({ txid: String(i).padStart(64, 'c'), vout: 0, valueSats: sats, height }))
		.filter((coin) => !Object.values(kept()).some((sweep) => sweep.broadcastAccepted && holds(sweep, coin))));
	const listed = () => there().map((coin) => ({ ...coin, address: 'bcrt1qcoin',
		frozen: frozen || pledged.includes(coin.txid + coin.vout) || Object.values(kept()).some((sweep) => sweep.status !== 'cancelled' && holds(sweep, coin)) }));
	return {
		'GET /utxos': listed,
		'POST /address/new': () => ({ address: 'bcrt1qdeposit' + all.length }),
		'POST /address/validate': ({ address }) => ({ address, valid: address.startsWith('bcrt1') }),
		'GET /fees/estimates': () => ({ fast: 2 * rate, normal: rate, slow: 1, minimum: 1, timestamp: Date.now() - estimated }),
		'POST /onchain/sweep/prepare'({ requestId, address, satsPerVbyte, inputOutpoints, debitSats, maxFeeSats }) {
			if (kept()[requestId]) return shown(kept()[requestId]);
			if (!(maxFeeSats >= 0 && maxFeeSats < debitSats) || unfit) return refuse('INVALID_PARAMS', 400);
			const inputs = inputOutpoints.map(({ txid, vout }) => txid + vout);
			const spent = listed().filter((coin) => inputs.includes(coin.txid + coin.vout) && !coin.frozen);
			if (spent.length !== inputs.length) return refuse('SWEEP_INPUT_UNAVAILABLE');
			if (sum(spent, ({ valueSats }) => valueSats) !== debitSats) return refuse('SWEEP_QUOTE_EXPIRED');
			const sweep = { requestId, address, status: 'preparing', debitSats, createdAt: Date.now() - age, inputs };
			keep(sweep);
			const feeSats = (chain ? 54 + 68 * inputs.length : 110) * satsPerVbyte;
			if (feeSats > maxFeeSats || debitSats - feeSats < 294) return refuse('SEND_FAILED');
			const tx = transaction(spent, [[locked(address), debitSats - feeSats]]);
			const txid = chain ? tx.getId() : sha256(requestId).toString('hex');
			return keep({ ...sweep, status: 'prepared', txid, hex: tx.toHex(), feeSats, amountSats: debitSats - feeSats });
		},
		'POST /onchain/sweep/submit'({ requestId }) {
			const { error, ...sweep } = kept()[requestId] ?? {};
			if (!sweep.txid || sweep.status === 'cancelled') return refuse('SWEEP_NOT_PREPARED', 409);
			if (!network) return keep({ ...sweep, status: 'submitted', error: 'no answer' });
			sent?.(sweep.txid);
			chain?.send(Transaction.fromHex(sweep.hex));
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

// How long our part of a channel that we end alone has to wait. The engine's own number is 144.
const DELAY = 6;
// How long the coins of an opening stay held once nobody speaks of it any more.
const HOLD_MS = 600000;
// The routes on which the engine takes the name of a call, and does it once for each.
const NAMED = ['POST /channel/open-v2', 'POST /keysend'];

/**
 * A daemon on `chain`, whose primary is `peer`. In `says`, `primary: true` is
 * a primary that is there. `opens`, `pays`, `closes` and `forces` are what
 * becomes of each step where it does not simply work (one that `leaks` keeps
 * the coins of an opening that came to nothing, and one that is `unsent` is
 * signed and has not reached the network), `ends` is what the
 * primary does by itself, and `sees: false` is a Bitcoin server that is gone.
 * `trouble` is a channel that has gone further than this disk: the daemon
 * neither knows what is in it nor ends it, nor fetches our part of its end. A
 * later one says of such a channel that it is `lost`, and fetches our part of
 * its end where that is bitcoin alone. With units in it, it finds nothing.
 * With `limits` it is a wallet under mainnet's rules. One that `tells` says
 * of a close where our part of it is. `failing` is what its module cannot do,
 * `row` what its engine says more of each channel, and `idFrom` what the ID of
 * its next one begins with.
 */
function node({ disk, memory, chain, says, peer }) {
	const { primary = false, converts = true, opens, pays, closes, forces, ends, sweeps = true, sees = true, runs = true, rate = 2, trouble = false, lost = false,
		limits, tells = false, failing = [], row: more, idFrom = '' } = says;
	const now = disk.read('node') ?? { openings: [], payments: [], frozen: {} };
	const save = () => disk.write('node', now);
	const paymentsOf = ({ id }, status) => sum(now.payments.filter((one) => one.channel === id && one.status === status), ({ sats }) => sats);
	const theirs = (opening) => paymentsOf(opening, 'COMPLETED') + (opening.traded ?? 0);
	const here = (opening) => opening.sats - theirs(opening) - paymentsOf(opening, 'PENDING');
	const isOpen = ({ txid }) => chain.depth(txid) >= 3;
	const live = () => now.openings.find((opening) => !opening.state);
	const inFlight = ({ id }) => [...now.payments.filter(({ channel }) => channel === id), ...(now.sent ?? [])].filter(({ status }) => status === 'PENDING').length;
	const turns = switches({ now, chain, says, node: { live, here, inFlight, save, transaction, locked } });
	const end = (opening, state, outputs, txid = opening.txid) => {
		const tx = transaction([{ txid, vout: 0 }], outputs);
		if (state === 'FORCE_CLOSED') numbered(tx);
		if (chain.send(tx)) Object.assign(opening, { state, end: tx.getId() });
	};
	const together = (opening, byThem) => {
		const fee = Math.ceil(169 * rate);
		end(opening, 'CLOSED', [[ours('close' + opening.id), here(opening) - (byThem ? 0 : fee)], [locked('primary'), theirs(opening) - (byThem ? fee : 0)]]);
		// Units come home with the closing itself.
		Object.assign(opening, { back: { units: opening.units }, home: opening.end });
	};
	const alone = (opening, byThem) => {
		const fee = Math.floor((968 * opening.feerate) / 1000);
		const { txid, sats, units } = turns.sideOf(opening);
		end(opening, 'FORCE_CLOSED',
			[[locked('a'), 330], [locked('b'), 330], [locked('part' + opening.id), sats - fee - 660], [locked('primary'), opening.sats - sats]], txid);
		Object.assign(opening, { delay: byThem ? 0 : DELAY, back: { units: lost ? 0 : units }, lost, untold: lost && units > 0 });
	};
	const claim = (opening) => {
		if (!sweeps || trouble || opening.untold || opening.state !== 'FORCE_CLOSED' || chain.depth(opening.end) <= opening.delay) return;
		const vout = chain.get(opening.end).tx.outs.findIndex(({ script }) => script.equals(locked('part' + opening.id)));
		if (vout < 0) return;
		// Units come home to a place that the wallet lists nowhere.
		const to = opening.back?.units ? locked('home' + opening.id) : ours('claim' + opening.id);
		const tx = transaction([{ txid: opening.end, vout }], [[to, chain.get(opening.end).tx.outs[vout].value - 130 * Math.max(10, Math.ceil(1.5 * rate))]]);
		chain.send(tx);
		opening.home = tx.getId();
	};
	const row = (opening) => {
		const state = trouble ? 'ERRORED' : opening.state ?? (lost || turns.held(opening) ? 'ERRORED' : !opening.signed ? 'AWAITING_TX_SIGNATURES' : opening.closing ? 'SHUTTING_DOWN'
			: !isOpen(opening) ? 'AWAITING_FUNDING_CONFIRMED' : !primary ? 'AWAITING_REESTABLISH' : opening.units ? 'CHANNEL_READY' : 'NORMAL');
		// Once the engine knows that its data is older it says so for good.
		const older = lost || opening.lost;
		const unknown = trouble || older;
		return { channelId: opening.id, peerPubkey: opening.peer, state, isOpener: true, capacitySats: opening.sats, localBalanceSats: unknown ? 0 : here(opening),
			remoteBalanceSats: unknown ? 0 : theirs(opening), fundingTxid: opening.txid, fundingOutputIndex: 0,
			htlcCount: inFlight(opening), htlcUsable: state === 'NORMAL', ...turns.row(opening), ...((older || (tells && opening.state)) && { closeStatus: closeOf(opening) }),
			...(older && { localDataLoss: true }), ...more };
	};
	// Of a channel that went further than this disk the engine has one also before anything ended it, and lists no outputs then either.
	const closeOf = ({ end: closingTxid, home, state, untold }) => ({ closingTxid, confirmationHeight: Math.max(0, chain.get(closingTxid)?.height ?? 0),
		...(!state || untold ? { over: false } : { over: chain.depth(home ?? '') >= 6,
			outputs: [{ kind: 'balance', txid: closingTxid, ...(state === 'FORCE_CLOSED' && home && { spendingTxid: home, spendingHeight: chain.get(home)?.height ?? 0 }) }] }) });
	const find = ({ channelId }) => now.openings.find(({ id }) => id === channelId);
	const unknown = now.openings.filter(({ state, untold }) => (state ? untold : lost));

	// What went on by itself since the last request.
	for (const payment of now.payments) if (payment.status === 'PENDING' && primary && pays !== 'PENDING') payment.status = pays === 'FAILED' ? 'FAILED' : 'COMPLETED';
	for (const opening of now.openings) {
		const tx = Transaction.fromHex(opening.hex);
		if (!opening.signed && primary && opens !== 'unsigned') opening.signed = opens === 'unsent' || chain.send(tx);
		if (opening.signed && opens !== 'unsent') chain.send(tx);
		if (!opening.state && ends === 'force' && chain.depth(opening.txid) > 0) alone(opening, true);
		if (!opening.state && ends === 'close' && isOpen(opening)) together(opening, true);
		if (!opening.state && opening.closing && primary && closes !== 'hangs') together(opening);
		turns.goOn(opening);
		claim(opening);
		turns.settle(opening);
	}

	const payments = invoices({ now, memory, says, node: { live, here, isAsset: turns.isAsset, isOpen, busy: turns.busy, save } });

	// What an opening takes is frozen on the disk, and held in the memory of each daemon that finds it there.
	const pledged = now.openings.filter(({ txid }) => !chain.get(txid)).flatMap(({ inputs }) => inputs);
	const holds = (memory.holds ??= new Map(Object.entries(now.frozen)));
	const release = (inputs) => inputs.forEach((input) => {
		holds.delete(input);
		delete now.frozen[input];
	});
	// The answer that an opening has ended comes a moment before its coins are free.
	const releasing = (memory.releasing ??= []);
	while (releasing[0]?.at < Date.now()) release(releasing.shift().inputs);
	save();
	const own = coins({ disk, chain, says, pledged: [...pledged, ...Object.keys(now.frozen)] });
	const free = () => own['GET /utxos']().filter(({ frozen, txid, vout }) => !frozen && !holds.has(txid + vout));
	const openFee = (count, feerate) => Math.ceil(((320 * count + 380) * feerate) / 1000);
	const routes = {
		...own,
		'GET /health': () => ({ status: 'ready', blockHeight: chain.height(), electrumConnected: sees }),
		'GET /x/assets/info': () => ({ role: 'wallet', ready: runs, reason: runs ? null : 'ASSETS_STARTING', primary: { peer, connected: primary, converts: primary ? converts : null },
			failing, ...(limits && { limits }) }),
		...turns.routes,
		...payments.routes,
		'GET /x/assets/history': () => ({ rows: [...turns.rows(), ...payments.rows()].sort((a, b) => b.at - a.at), next: null, now: Date.now() }),
		'GET /info': () => ({ nodeId: '02' + 'ab'.repeat(32), network: 'regtest', blockHeight: chain.height() }),
		'GET /peers': () => (peer ? [{ pubkey: peer, state: primary ? 'connected' : 'disconnected' }] : []),
		'GET /liquidity': () => ({ maxSendableSats: live() && !turns.isAsset(live()) && row(live()).state === 'NORMAL' ? here(live()) : 0 }),
		'POST /wallet/refresh': () => ({}),
		'GET /balance': () => ({ onchain: sum(own['GET /utxos'](), ({ valueSats }) => valueSats), lightning: live() && !lost ? here(live()) : 0,
			...(unknown.length && { unknownBalanceChannels: unknown.length }) }),
		'GET /transactions': () => transactionsOn(chain),
		// The engine lists them by their IDs, whichever came first.
		'GET /channels': () => [...now.openings.toSorted((a, b) => (a.id < b.id ? -1 : 1)).map(row), ...(memory.talking ? [{ channelId: memory.talking.id, peerPubkey: peer, state: 'DUAL_FUNDING_V2', isOpener: true,
			capacitySats: memory.talking.sats, localBalanceSats: memory.talking.sats, remoteBalanceSats: 0, htlcCount: 0 }] : [])],
		'POST /channel/funding-quote'({ peerPubkey, satsPerVbyte }) {
			if (!primary || peerPubkey !== peer) return refuse('PEER_NOT_CONNECTED');
			const feeratePerKw = Math.max(limits ? 250 : 253, Math.ceil(satsPerVbyte * 250));
			return { method: 'v2', feeratePerKw, feeSats: openFee(free().length, feeratePerKw), spendableSats: sum(free(), ({ valueSats }) => valueSats), inputCount: free().length };
		},
		'POST /channel/open-v2'({ pubkey, amountSats: sats, finalTaproot, fundingFeeratePerkw: feerate, commitmentFeeratePerkw }) {
			if (!primary || pubkey !== peer || opens === 'refused') return refuse('CHANNEL_OPEN_FAILED');
			const rates = limits ? feerate <= 250000 && commitmentFeeratePerkw >= 253 && commitmentFeeratePerkw <= 2500 : commitmentFeeratePerkw === feerate;
			if (finalTaproot !== true || !(feerate >= 253) || !rates || !(sats > 0)) return refuse('INVALID_PARAMS');
			// Only here the engine lets go what was held for too long.
			release([...holds].filter(([input, at]) => Date.now() - at > HOLD_MS && !pledged.includes(input)).map(([input]) => input));
			// As the engine picks them: the confirmed ones first, and of these the largest.
			const inputs = [];
			const there = coins({ disk, chain, says, pledged: [...pledged, ...holds.keys()] })['GET /utxos']();
			for (const coin of there.filter(({ frozen }) => !frozen).sort((a, b) => (b.height > 0) - (a.height > 0) || b.valueSats - a.valueSats)) {
				if (sum(inputs, ({ valueSats }) => valueSats) < sats + openFee(inputs.length, feerate)) inputs.push(coin);
			}
			const left = sum(inputs, ({ valueSats }) => valueSats) - sats - openFee(inputs.length, feerate);
			if (left < 0) return refuse('INSUFFICIENT_FUNDS');
			const id = idFrom + crypto.randomBytes(32).toString('hex').slice(idFrom.length);
			const taken = inputs.map(({ txid, vout }) => txid + vout);
			if (opens !== 'fails') for (const input of taken) {
				now.frozen[input] = Date.now();
				holds.set(input, Date.now());
			}
			if (opens === 'talks') memory.talking = { id, sats, inputs: taken };
			else if (opens !== 'fails' && opens !== 'leaks') {
				const tx = transaction(inputs, [[locked('channel' + id), sats], [ours('change' + id), left]]);
				now.openings.push({ id, peer, sats, feerate: commitmentFeeratePerkw, hex: tx.toHex(), txid: tx.getId(), inputs: taken, signed: false });
			}
			save();
			return { channelId: id, state: 'DUAL_FUNDING_V2' };
		},
		'POST /peer/disconnect'() {
			if (memory.talking) releasing.push({ inputs: memory.talking.inputs, at: Date.now() });
			memory.talking = null;
			save();
			return { disconnected: true };
		},
		'POST /keysend'({ pubkey, amountSats: sats, metadata }) {
			const opening = live();
			if (!opening || row(opening).state !== 'NORMAL' || pubkey !== peer || pays === 'refused') return refuse('PAYMENT_FAILED', 502);
			now.payments.push({ channel: opening.id, paymentHash: crypto.randomBytes(32).toString('hex'), sats, metadata, status: pays ?? 'COMPLETED', createdAt: Date.now() });
			save();
			return pays === 'FAILED' ? refuse('PAYMENT_FAILED', 502) : pays === 'PENDING' ? 'silence' : { amountSats: sats, status: 'COMPLETED' };
		},
		'POST /utxo/unfreeze'({ txid, index }) {
			if (pledged.includes(txid + index) || !(txid + index in now.frozen)) return refuse('INVALID_PARAMS');
			delete now.frozen[txid + index];
			save();
			return { unfrozen: `${txid}:${index}` };
		},
		'GET /payments': ({ metadataKey, metadataValue }) => now.payments.filter(({ metadata }) => metadata[metadataKey] === metadataValue)
			.map(({ sats, incoming, channel, ...payment }) => ({ ...payment, amountSats: sats, direction: incoming ? 'INCOMING' : 'OUTGOING' }))
			.concat(metadataKey ? [] : payments.listed()),
		'POST /channel/close'(body) {
			const opening = find(body);
			if (closes === 'busy') return refuse('CLOSE_BUSY', 503);
			// Neither an asset nor a switch that is under way lets both sides close it together.
			if (!opening || row(opening).state !== 'NORMAL' || row(opening).htlcCount || closes === 'refused' || turns.busy()) return refuse('CLOSE_FAILED');
			if (closes === 'hangs') opening.closing = true;
			else together(opening);
			save();
			return { closed: true };
		},
		'POST /channel/forceclose'(body) {
			const opening = find(body);
			if (!opening || opening.state || forces === 'refused') return refuse('FORCE_CLOSE_FAILED');
			if (opening.signed) alone(opening);
			else {
				now.openings.splice(now.openings.indexOf(opening), 1);
				releasing.push({ inputs: opening.inputs, at: Date.now() });
			}
			save();
			return forces ? refuse('FORCE_CLOSE_FAILED') : { forceClosed: true };
		}
	};
	/** One answer. Under one name, as long as this daemon lives, a call is done once and answered the same. */
	return (route, body = {}, name = undefined) => {
		const does = () => routes[route]?.(body);
		if (!name) return does();
		if (!NAMED.includes(route)) return refuse('IDEMPOTENCY_UNSUPPORTED');
		const asked = route + JSON.stringify(body);
		const first = (memory.named ??= new Map()).get(name) ?? { asked, answer: does() };
		memory.named.set(name, first);
		return first.asked === asked ? first.answer : refuse('IDEMPOTENCY_CONFLICT', 409);
	};
}

module.exports = { chainOf, coins, coinsOn, inMemory, locked, node, numbered, onDisk, ours, transaction };
