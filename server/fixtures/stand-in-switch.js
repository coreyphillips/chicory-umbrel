'use strict';

/**
 * What the stand-in's asset module does with the one channel. A quote is good
 * for two minutes, and as long as it lives there is no other. A start makes one
 * switch of it, however often it comes. From then on the switch goes on by
 * itself with the primary and the blocks, and the channel's money is on the
 * other side once its transaction has three of them.
 *
 * In `says`, `quotes` is why there is no offer and `againMs` when to ask again,
 * `lacks` which side has too little for one and how much, `price` how much less
 * the primary pays, `starts` what a start answers and `turns` what becomes of a
 * switch where it does not simply work. With `knows: false` nothing can be read of a
 * switch, and with `decides: false` nobody ever says which side of one came
 * back. An `older` module does not say how a channel closes, and names none that
 * closes without units. With `between`, units come in after an answer has read
 * the balances, and before it reads the channels. With `limits` a switch to an
 * asset gives no less and no more than that, and a `fee` above a tenth of what
 * a switch moves is refused until its rate is named. `stalls` is the `reason`
 * for which a switch or a close waits, and `since` when.
 */
const crypto = require('node:crypto');

const ASSET = 'a5'.repeat(32);
const UNIT = { assetId: ASSET, shortId: ASSET.slice(0, 6) + '\u{2026}' + ASSET.slice(-6), name: 'Regtest dollars', ticker: 'TUSD', decimals: 2, source: 'issuer' };
const BITCOIN = 'bitcoin';
const QUOTE_MS = 120000;
const QUOTES = 24;
const DAY_MS = 86400000;
const FEE_SATS = 4500;
// The bitcoin that a channel with an asset keeps on the wallet's side.
const KEPT_SATS = 7800;
const SATS_FOR_A_UNIT = 10;
const NEEDED = 3;
// So many blocks later the module knows what came back of a channel.
const SURE = 6;

const refuse = (code, details, status = 409) =>
	({ status, error: { code: 'EXTENSION_ERROR', message: 'The module says ' + code, extension: { id: 'assets', code, ...(details && { details }) } } });

/** `node` is the stand-in's daemon, with what this needs of its channel. */
function switches({ now, chain, says, node: { live, here, inFlight, save, transaction, locked } }) {
	const { primary = false, quotes, againMs, lacks, price = 1, starts, turns, knows = true, decides = true, older = false, between = false, estimated = 0,
		limits, fee = FEE_SATS, rate = 2, stalls } = says;
	now.turns ??= [];
	now.onChain ??= 0;
	const goesOn = ({ phase }) => ['agreeing', 'confirming', 'stuck'].includes(phase);
	const turnOf = ({ id }) => now.turns.findLast(({ channel }) => channel === id);
	const open = () => now.turns.find(goesOn);
	/** Also when all of it is spent. */
	const isAsset = ({ units, spent }) => !!(units || spent);
	const holdsOf = (opening) => (isAsset(opening) ? opening.units : here(opening));

	/** What the wallet has in the channel once this switch is in a block. */
	const after = (opening, { to, gives, gets, feeFromBalanceSats }) => (to === BITCOIN
		? { sats: here(opening) + gets.sats - feeFromBalanceSats, units: 0 }
		: { sats: here(opening) - gives.sats, units: Number(gets.units) });

	/** What goes on by itself. */
	function goOn(opening) {
		const turn = turnOf(opening);
		if (!turn || !goesOn(turn)) return;
		if (turn.phase === 'confirming') turn.held = turns === 'held';
		if (opening.state) turn.phase = 'closed';
		else if (turn.phase === 'agreeing' && primary && turns !== 'hangs') {
			if (turns === 'returns') Object.assign(turn, { phase: 'returned', reason: 'PRIMARY_DECLINED' });
			else {
				const coin = crypto.createHash('sha256').update('coin' + turn.id).digest('hex');
				const tx = transaction([{ txid: opening.txid, vout: 0 }, { txid: coin, vout: 0 }],
					[[locked('channel' + turn.id), opening.sats], [locked('primary' + turn.id), 1000]]);
				chain.send(tx);
				Object.assign(turn, { phase: 'confirming', txid: tx.getId() });
			}
		} else if (turn.phase === 'confirming' && turns === 'stuck') Object.assign(turn, { phase: 'stuck', held: true });
		else if (turn.phase === 'confirming' && !turn.held && primary && chain.depth(turn.txid) >= NEEDED) {
			const { sats, units } = after(opening, turn);
			Object.assign(opening, { txid: turn.txid, traded: (opening.traded ?? 0) + here(opening) - sats, units, spent: false });
			turn.phase = 'done';
		}
	}

	/** What an end of the channel is about, and the coin that it spends. */
	function sideOf(opening) {
		const turn = turnOf(opening);
		if (!turn || !goesOn(turn) || !chain.get(turn.txid)) return { txid: opening.txid, sats: here(opening), units: opening.units ?? 0 };
		return { txid: turn.txid, ...after(opening, turn) };
	}

	/** Whether nobody knows yet what came back of a channel that is over, or not all of it is there. */
	const waits = (opening) => opening.state && (opening.back?.units || (opening.spent && !older) || turnOf(opening)?.phase === 'closed') && !opening.settled;
	function settle(opening) {
		const last = opening.back?.units || (opening.spent && opening.state === 'FORCE_CLOSED') ? opening.home : opening.end;
		if (!waits(opening) || !decides || chain.depth(last) < SURE) return;
		opening.settled = true;
		now.onChain += opening.back?.units ?? 0;
		if (between) now.unread = opening.back?.units ?? 0;
	}

	const shown = ({ quoteId, gives, gets, feeSats, feeFromBalanceSats, keepsSats, receiveUnits, expiresAt }) => ({
		quoteId, gives, getsAbout: gets, feeSats, feeFromBalanceSats, keepsSats, receiveUnits, expiresAt,
		now: Date.now(), warnings: says.unpaid ? [{ code: 'UNPAID_INVOICES', count: says.unpaid }] : [] });
	const answer = ({ id, phase, to, gives, gets, feeSats, feeFromBalanceSats, receiveUnits, txid = null, held = false, reason = null, at }) => ({
		id, phase, to, gives, gets, receiveUnits, feeSats, feeFromBalanceSats, txid,
		confirmations: phase === 'confirming' ? Math.min(NEEDED, chain.depth(txid)) : phase === 'done' ? NEEDED : null, needed: NEEDED,
		held, reason, at, now: Date.now(), ...(phase === 'confirming' && stalls)
	});

	/** The offer, or its fee where that is much and nobody has named its rate yet. The primary holds to it either way. */
	function priced(quote, named) {
		const { gives, gets, feeSats, feeFromBalanceSats, satPerVbyte, expiresAt } = quote;
		const amount = gives.sats ?? gets.sats + feeSats - feeFromBalanceSats;
		return limits && named === undefined && feeSats * 10 > amount ? refuse('SWITCH_FEE_HIGH', { feeSats, satPerVbyte, retryAt: expiresAt }) : shown(quote);
	}

	/** Which of its bounds a switch would pass, and what it lacks. */
	function passes(sats) {
		if (!limits || (sats >= limits.leastSats && sats <= limits.mostSats)) return null;
		return sats > limits.mostSats ? refuse('SWITCH_ABOVE_LIMIT') : refuse('SWITCH_BELOW_LIMIT', { needs: { side: 'wallet', sats: limits.leastSats - sats } });
	}

	/** Why there can be none now, as far as this side alone can say. */
	function stops(to) {
		const opening = live();
		if (to !== BITCOIN && to !== ASSET) return refuse('INVALID_PARAMS', undefined, 400);
		if (!opening) return refuse('NO_CHANNEL');
		if (open()) return refuse(open().held ? 'CHANNEL_HELD' : 'SWITCH_IN_PROGRESS');
		if (!primary) return refuse('PEER_UNREACHABLE', undefined, 503);
		if (inFlight(opening)) return refuse('SWITCH_BUSY');
		if ((to === BITCOIN) !== isAsset(opening)) return refuse('SWITCH_NOTHING');
		return to === BITCOIN ? null : passes(here(opening) - KEPT_SATS);
	}

	function ask(to, named) {
		const at = Date.now();
		const stopped = stops(to);
		if (stopped) return stopped;
		const opening = live();
		const holds = holdsOf(opening);
		const last = now.quote?.expiresAt > at && !now.turns.some(({ id }) => id === now.quote.quoteId) ? now.quote : null;
		if (last) return last.to === to && last.holds === holds && (named ?? last.satPerVbyte) === last.satPerVbyte ? priced(last, named)
			: refuse('SWITCH_BUSY', { retryAt: last.expiresAt });
		if (estimated > 1800000 || named < rate) return refuse('SWITCH_FEERATE');
		const day = Math.floor(at / DAY_MS);
		now.day = now.day?.day === day ? now.day : { day, given: 0 };
		if (quotes === 'PRIMARY_DAILY_LIMIT' || now.day.given >= QUOTES) return refuse('PRIMARY_DAILY_LIMIT', { retryAt: (day + 1) * DAY_MS });
		if (quotes) return refuse(quotes, { needs: lacks, ...(againMs && { retryAt: Date.now() + againMs }) });
		now.day.given++;
		const sats = here(opening) - KEPT_SATS;
		const units = Math.floor(((sats - fee) / SATS_FOR_A_UNIT) * 0.99 * price);
		const worth = Math.floor(holds * SATS_FOR_A_UNIT * 0.99 * price) - fee;
		// What the units do not pay of the fee comes out of the bitcoin beside them.
		const short = to === BITCOIN ? Math.max(0, -worth) : 0;
		now.quote = { quoteId: crypto.randomBytes(32).toString('hex'), to, holds, satPerVbyte: named ?? 3 * rate, feeSats: fee, feeFromBalanceSats: short, expiresAt: at + QUOTE_MS, ...(to === BITCOIN
			? { gives: { assetId: ASSET, units: String(holds) }, gets: { sats: worth + short }, keepsSats: here(opening) - short, receiveUnits: null }
			: { gives: { sats }, gets: { assetId: ASSET, units: String(units) }, keepsSats: KEPT_SATS, receiveUnits: String(Math.floor(units / 2)) }) };
		return priced(now.quote, named);
	}

	function start(quoteId) {
		const begun = now.turns.find(({ id }) => id === quoteId);
		if (begun) return answer(begun);
		const { quote } = now;
		const nothing = (code, details) => refuse(code, { ...details, started: false });
		if (quote?.quoteId !== quoteId || quote.expiresAt <= Date.now()) return nothing('QUOTE_EXPIRED');
		const opening = live();
		if (!primary || !opening) return nothing('PEER_UNREACHABLE');
		if (holdsOf(opening) !== quote.holds) return nothing('SWITCH_CHANGED', { retryAt: quote.expiresAt });
		if (starts === 'refused') return nothing('PRIMARY_DECLINED', { retryAt: quote.expiresAt });
		const { to, gives, gets, feeSats, feeFromBalanceSats, receiveUnits } = quote;
		const turn = { id: quoteId, channel: opening.id, phase: 'agreeing', to, gives, gets, feeSats, feeFromBalanceSats, receiveUnits, at: Date.now() };
		now.turns.push(turn);
		return starts === 'unsaid' ? refuse('SWITCH_FAILED', undefined, 502) : answer(turn);
	}

	function state() {
		const closing = now.openings.filter(waits);
		const has = now.onChain - (now.unread ?? 0);
		delete now.unread;
		const onChain = { assets: has ? [{ assetId: ASSET, unit: UNIT, units: String(has) }] : [], reason: null };
		const several = { maxUnits: null, reason: 'SEVERAL_CHANNELS' };
		// Of these the module shows none, and does not count those that a switch held.
		if (!live() && closing.length > 1)
			return { unit: null, assetBalance: null, channel: null, onChain, send: several, receive: several, othersClosing: 0, conversion: null, ...(!older && { close: null }) };
		const opening = live() ?? closing[0];
		const turn = opening && turnOf(opening);
		const shows = turn && (goesOn(turn) || (turn.phase === 'closed' && !opening.settled));
		const over = !!opening?.state;
		const units = over ? opening.back?.units ?? 0 : opening?.units;
		const asset = units || opening?.spent;
		const undecided = over && turn?.phase === 'closed';
		const still = over || shows;
		const balance = () => ({ totalUnits: String(units), availableUnits: still ? '0' : String(units), receivableUnits: still ? '0' : turn?.receiveUnits ?? '0',
			sendablePayments: null, onChainUnits: String(has), reason: null });
		return {
			unit: !opening || undecided ? null : asset ? UNIT : BITCOIN,
			assetBalance: asset && !undecided ? balance() : null,
			channel: opening ? { channelId: opening.id, state: over ? 'closing' : shows || !primary ? 'waiting' : 'open',
				held: !over && !!turn?.held && goesOn(turn), closing: over } : null,
			onChain,
			send: { maxUnits: '0', reason: null }, receive: { maxUnits: '0', reason: null },
			othersClosing: live() ? closing.length : 0,
			conversion: shows ? { ...answer(turn), ...(!knows && { phase: 'uncertain', confirmations: null }) } : null,
			...(!older && { close: over && !undecided ? { channelId: opening.id, units: String(units), reason: null, ...stalls, now: Date.now() } : null })
		};
	}

	const kept = (does) => (body) => {
		const said = does(body);
		save();
		return said;
	};
	return {
		goOn, settle, sideOf, isAsset,
		rows: () => now.turns.map((turn) => ({ ...answer(turn), kind: 'switch' })),
		/** What the engine's row of a channel says of it. */
		row(opening) {
			const turn = turnOf(opening);
			const states = { agreeing: 'pending', confirming: 'funded', closed: 'funded', stuck: 'stuck', done: 'adopted', returned: 'withdrawn' };
			const conversion = turn && { state: states[turn.phase], direction: turn.to === BITCOIN ? 'to-plain' : 'to-asset',
				...(turn.txid && { candidateTxid: turn.txid }), ...(turn.held && { held: true }) };
			return { ...(isAsset(opening) && { auxiliary: true }), ...(conversion && { conversion }) };
		},
		held: (opening) => !!turnOf(opening)?.held,
		busy: () => !!open(),
		routes: {
			'GET /x/assets/assets': () => (primary && says.offers !== null ? Array(says.offers ?? 1).fill(UNIT) : refuse('PEER_UNREACHABLE', undefined, 503)),
			'GET /x/assets/state': kept(state),
			'GET /x/assets/switch'({ to }) {
				const { code = null, details } = stops(to)?.error.extension ?? {};
				const about = limits && to !== BITCOIN && live() && !isAsset(live());
				return { can: !code, reason: code, ...details, warnings: [], now: Date.now(), ...(about && { limits, givesAbout: { sats: here(live()) - KEPT_SATS } }) };
			},
			'POST /x/assets/switch/quote': kept(({ to, satPerVbyte }) => ask(to, satPerVbyte)),
			'POST /x/assets/switch/start': kept(({ quoteId }) => start(quoteId)),
			'GET /x/assets/switch/status'({ id }) {
				if (!knows) return refuse('WALLET_ERROR', undefined, 502);
				const turn = now.turns.find((one) => one.id === id);
				return turn ? answer(turn) : refuse(starts === 'checks' ? 'SWITCH_BUSY' : 'NOT_FOUND', undefined, starts === 'checks' ? 409 : 404);
			}
		}
	};
}

module.exports = { ASSET, BITCOIN, UNIT, refuse, switches };
