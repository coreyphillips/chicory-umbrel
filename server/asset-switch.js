'use strict';

/**
 * The switch of the channel between bitcoin and an asset, at the price of its
 * primary. The engine's module makes it and brings it to its end, whether or
 * not somebody looks. This app asks for an offer, writes down the one that
 * somebody agreed to, and starts that one until the module says how it stands.
 */
const { httpError } = require('./asset-maker');

const BITCOIN = 'bitcoin';
const OFFER_ANSWER_MS = 25000;
// An offer that is pressed has to last for the way to the module.
const LAST_MS = 5000;
const START_AGAIN_MS = 10000;
// How long an offer that ran out, or a refusal of one, stays in sight.
const SEEN_MS = 600000;
// The way out asks after two minutes, and then ever later: a primary gives a channel 24 offers a day.
const ASK_AGAIN_MS = 120000;
const ASK_AGAIN_MOST_MS = 7200000;

/** The phases that a switch does not leave again. */
const ENDED = new Set(['done', 'returned', 'closed']);
/** Those beside which the hold of a channel can end by itself. */
const PASSING = new Set(['starting', 'agreeing', 'confirming', 'cancelling']);

const goesOn = (turn) => !!turn && !ENDED.has(turn.phase);
/** Whether nobody has to wait for it any more: the channel carries nothing until it is ended. */
const holds = ({ phase, held }) => phase === 'stuck' || (!!held && !PASSING.has(phase));
const lasts = ({ until }) => Date.now() < until - LAST_MS;
/** What there is more in bitcoin after a switch back, and less where the asset does not pay all of its fee. */
const brings = ({ gets, ownFeeSats }) => gets.sats - ownFeeSats;
const unitOf = ({ assetId, shortId, name, ticker, decimals, source }) => ({ assetId, shortId, name, ticker, decimals, source });
/**
 * Why there is none, what this side of the channel lacks for it, and from when on it can be asked again.
 * A channel has one offer at a time, and only while an earlier one runs does `SWITCH_BUSY` name a time.
 * A fee that is much for the amount has to be named, and `facts` says it with its rate.
 */
function refusalOf({ code, extension }) {
	const { needs, retryAt = null, feeSats, satPerVbyte } = extension?.details ?? {};
	const why = extension?.code ?? code ?? null;
	return { code: why === 'SWITCH_BUSY' && retryAt !== null ? 'OFFER_RUNS' : why, shortSats: needs?.side === 'wallet' ? needs.sats : null, retryAt,
		...(why === 'SWITCH_FEE_HIGH' && { facts: { feeSats, satPerVbyte } }) };
}
const leftOf = (at) => Math.max(0, at - Date.now());
/** Of a switch that this app did not begin only the ID of the asset is told, and who is known by it. */
function unitIn({ to, gives, gets }, units) {
	const assetId = [gives?.assetId, gets?.assetId, to === BITCOIN ? null : to].find(Boolean);
	const unit = units.find((one) => one?.assetId && one.assetId === assetId);
	return unit ? unitOf(unit) : null;
}

class AssetSwitch {
	constructor(assets) {
		this.assets = assets;
	}

	/**
	 * Asks the primary for an offer, at a fee rate that somebody named or at the wallet's own. Nothing is switched before `agree`.
	 * `may` refuses somebody who lost the right to ask while waiting for the turn.
	 */
	review(id, { to, satPerVbyte }, may = () => {}) {
		const { channel } = this.assets;
		return channel._press(id, async (rec, rt) => {
			may();
			if (rec.leaving?.agreed) throw httpError(409, 'ALREADY_LEAVING', 'The money is already being taken out.');
			const { channel: now, offers } = await channel._see(rec, rt);
			if (now?.step === 'held') throw httpError(409, 'CHANNEL_HELD', 'This channel carries nothing any more. Take the money out.');
			if (now?.step === 'switching' || rec.switching?.status === 'agreed') throw httpError(409, 'SWITCHING', 'A switch is under way.');
			if (now?.step !== 'open') throw httpError(409, 'NOT_OPEN', 'The channel is not open now.');
			if (now.payments) throw httpError(409, 'PAYMENT_FIRST', 'A payment is on its way through the channel.');
			if (now.reserve) throw httpError(409, 'RESERVE_FIRST', 'The primary node has not been paid its part of the channel yet.');
			// From one asset to another it goes by bitcoin.
			const unit = to === BITCOIN ? now.asset : !now.asset && offers.find(({ assetId }) => assetId === to);
			if (!unit) throw httpError(409, 'NOT_OFFERED', 'The primary node does not offer this now.');
			const switching = await this.offer(rec, to, unit, { satPerVbyte });
			this.assets._save(rec, { leaving: null, switching });
		});
	}

	/** An offer is its amounts: with any other the module starts nothing. */
	agree(id, { id: offered }, may = () => {}) {
		return this.assets.channel._press(id, async (rec) => {
			may();
			const switching = this._shown(rec, offered);
			if (switching.status === 'agreed') return;
			if (rec.leaving?.agreed) throw httpError(409, 'ALREADY_LEAVING', 'The money is already being taken out.');
			if (switching.status !== 'offer' || !lasts(switching)) throw httpError(409, 'OFFER_OVER', 'This offer has run out. Ask for another one.');
			this.assets._save(rec, { leaving: null, switching: { ...switching, status: 'agreed' } });
		});
	}

	/** Puts away an offer, or what is told of a switch that came to nothing. */
	forget(id, { id: offered }) {
		return this.assets.channel._press(id, async (rec) => {
			if (this._shown(rec, offered).status === 'agreed') throw httpError(409, 'SWITCHING', 'A switch is under way.');
			this.assets._save(rec, { switching: null });
		});
	}

	/**
	 * What the primary gives now for all that is in the channel, or why it gives nothing. The way out takes `anyFee`: it
	 * shows what arrives, and nothing begins there for less than was agreed to. Such an offer says that its fee is high.
	 */
	async offer(rec, to, unit, { tries = 1, satPerVbyte, anyFee = false } = {}) {
		const asked = { to, unit: unitOf(unit), tries, at: Date.now() };
		const { ok, result, error } = await this._call(rec, 'POST', '/x/assets/switch/quote', { to, ...(satPerVbyte && { satPerVbyte }) }, OFFER_ANSWER_MS);
		if (!ok) {
			const why = await this._bounds(rec, to, refusalOf(error));
			if (!anyFee || why.code !== 'SWITCH_FEE_HIGH') return { ...asked, id: null, status: 'refused', ...why };
			const offer = await this.offer(rec, to, unit, { tries, satPerVbyte: why.facts.satPerVbyte });
			return { ...offer, ...(offer.status === 'offer' && { highFee: true }) };
		}
		const { quoteId: id, gives, getsAbout: gets, feeSats, feeFromBalanceSats: ownFeeSats, keepsSats, receiveUnits, expiresAt: until, warnings } = result;
		// This one from before is as good as over.
		if (!lasts({ until })) return { ...asked, id: null, status: 'refused', code: 'OFFER_RUNS', shortSats: null, retryAt: until };
		const unpaid = warnings.find(({ code }) => code === 'UNPAID_INVOICES')?.count ?? 0;
		return { ...asked, id, status: 'offer', gives, gets, feeSats, ownFeeSats, keepsSats, receiveUnits, unpaid, until };
	}

	/** What one switch may move, and what this one would, only the check says. Without its answer the refusal stands alone. */
	async _bounds(rec, to, why) {
		if (why.code !== 'SWITCH_BELOW_LIMIT' && why.code !== 'SWITCH_ABOVE_LIMIT') return why;
		const { ok, result } = await this._call(rec, 'GET', '/x/assets/switch?to=' + to).catch(() => ({ ok: false }));
		if (!ok || !result.limits || !result.givesAbout) return why;
		const { limits: { leastSats, mostSats }, givesAbout: { sats: givesSats } } = result;
		return { ...why, facts: { leastSats, mostSats, givesSats } };
	}

	/**
	 * How the switch stands that somebody agreed to. That it is not known to the
	 * module is certain only when it was asked after the offer's end: until then
	 * the start can still arrive.
	 */
	async status(rec) {
		const { switching } = rec;
		if (switching?.status !== 'agreed') return null;
		const asked = Date.now();
		const { ok, result, error } = await this._call(rec, 'GET', '/x/assets/switch/status?id=' + switching.id);
		if (ok) return result;
		const { code } = refusalOf(error);
		if (code === 'NOT_FOUND') return { phase: 'starting', missing: true, never: asked >= switching.until };
		return { phase: code === 'SWITCH_BUSY' ? 'starting' : null };
	}

	/** What is to be done about it now. */
	act({ rec, rt, live, turn }) {
		const { switching } = rec;
		if (!switching) return undefined;
		const note = (next) => () => this.assets._save(rec, { switching: next });
		if (turn?.never) return note({ ...switching, status: 'over', code: 'QUOTE_EXPIRED', shortSats: null, retryAt: null });
		if (turn?.missing) return this.assets.channel._due(rt.asset, 'start' + switching.id, START_AGAIN_MS, () => this._start(rec));
		if (turn?.phase === 'returned') return note({ ...switching, status: 'over', code: turn.reason, shortSats: null, retryAt: null });
		if (turn) return ENDED.has(turn.phase) ? note(null) : undefined;
		if (!live) return note(null);
		// The way out counts by the last one how often it has asked.
		if (rec.leaving?.agreed || switching.status === 'over') return undefined;
		const seen = Math.max((switching.until ?? switching.at) + SEEN_MS, switching.retryAt ?? 0);
		return Date.now() > seen ? note(null) : undefined;
	}

	async _start(rec) {
		const { switching } = rec;
		this._log(rec, 'starting a switch');
		const { ok, error } = await this._call(rec, 'POST', '/x/assets/switch/start', { quoteId: switching.id });
		if (ok) return;
		this._log(rec, 'the switch did not start: ' + error.message);
		// Without this word it may have begun, and its status says so later.
		if (error.extension?.details?.started === false) this.assets._save(rec, { switching: { ...switching, status: 'over', ...refusalOf(error) } });
	}

	/** What the page is told: the switch that is under way, whoever began it, or what stands in this app's own record. */
	shown({ rec, rt, state, turn, channel }) {
		const { switching, leaving } = rec;
		const going = state?.conversion ?? (goesOn(turn) ? turn : null);
		if (going) {
			const known = turn && (!going.id || going.id === switching.id) ? switching : {};
			const { to, unit, feeSats } = { ...known, ...(going.to && { to: going.to }) };
			const { phase, confirmations = null, needed = 3, reason, since, now } = going;
			return { status: 'agreed', phase, confirmations, needed, to: to ?? null,
				unit: unit ?? unitIn(going, [state?.unit, ...rt.asset.offers.list]), feeSats: feeSats ?? going.feeSats ?? null,
				ownFeeSats: known.ownFeeSats ?? going.feeFromBalanceSats ?? 0,
				gives: going.gives ?? known.gives ?? null, gets: going.gets ?? known.gets ?? null,
				...(reason && since && { waits: { code: reason, sinceMs: now - since } }) };
		}
		if (!switching || leaving || turn || (switching.status === 'offer' && channel?.step !== 'open')) return null;
		const { status, id, to, unit, gives, gets, feeSats, ownFeeSats, keepsSats, receiveUnits, unpaid, until, code, shortSats, retryAt, facts } = switching;
		if (status === 'offer') return { status, id, to, unit, gives, gets, feeSats, ownFeeSats, keepsSats, receiveUnits, unpaid, leftMs: leftOf(until - LAST_MS) };
		return { status, id, to, unit, code, shortSats, retryMs: retryAt === null ? null : leftOf(retryAt), ...(facts && { facts }) };
	}

	/**
	 * For the way out: the last offer of bitcoin for the asset, whether it still
	 * holds, and when there is another one. After a press the first comes at once.
	 */
	back({ rec }, asset) {
		const { switching } = rec;
		const last = switching?.to === BITCOIN && switching.status !== 'agreed' ? switching : null;
		const offer = last?.status === 'offer' ? last : null;
		if (offer && lasts(offer)) return { offer, lasts: true, nextMs: null };
		const tries = last?.tries ?? 0;
		const next = last ? Math.max(last.at + Math.min(ASK_AGAIN_MOST_MS, ASK_AGAIN_MS * 2 ** (tries - 1)), last.retryAt ?? 0) : 0;
		const ask = async () => this.assets._save(rec, { switching: await this.offer(rec, BITCOIN, asset, { tries: tries + 1, anyFee: true }) });
		return { offer, lasts: false, code: last?.code ?? null, shortSats: last?.shortSats ?? null, nextMs: leftOf(next), act: Date.now() >= next ? ask : undefined };
	}

	/** What of the last offer a press on the way out goes on from: a switch under way, an offer that still holds, or why there was none. */
	kept({ switching }) {
		const { status, to } = switching ?? {};
		return status === 'agreed' || (to === BITCOIN && (status === 'refused' || (status === 'offer' && lasts(switching)))) ? switching : null;
	}

	_shown({ switching }, offered) {
		if (!switching || switching.id !== offered) throw httpError(409, 'REVIEW_GONE', 'This is too old, or was changed in another window. Look at it again.');
		return switching;
	}

	_call(rec, method, route, body, timeoutMs) {
		return this.assets.coins._call(rec, method, route, body, timeoutMs);
	}

	_log(rec, line) {
		this.assets.manager._log(rec.id, line);
	}
}

module.exports = { AssetSwitch, BITCOIN, LAST_MS, brings, goesOn, holds, unitOf };
