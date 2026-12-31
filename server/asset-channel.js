'use strict';

/**
 * The one channel of an asset wallet: it opens by itself from the first deposit,
 * gives the primary the reserve that a switch needs, and is closed again with
 * everything sent to one address, after a switch back when it holds an asset.
 *
 * Each step waits for blocks, and the app can stop in the middle of any. So the
 * record holds what somebody agreed to and the name of the next call, and where
 * the money is, the engine and the chain are asked every time. One look at them
 * says what the page shows and what is done now.
 */
const crypto = require('node:crypto');
const { ANCHOR_SATS, LEFTOVER_SATS, askChain, closersOf, endOf, untold } = require('./asset-close');
const { REVIEW_MS, active, pointOf, sum } = require('./asset-coins');
const { httpError } = require('./asset-maker');
const {
	FEE_PART, KEPT_SATS, RESERVE_MARGIN_SATS, claimFee, deposit, helpSats, mostRaise, openingRates, quotedRate, reserveOf, waitOf, wantsCoin
} = require('./asset-rules');
const { BITCOIN, brings, goesOn, holds, unitOf } = require('./asset-switch');
const { config } = require('./config');

const OVER = new Set(['CLOSED', 'FORCE_CLOSED']);
const CLOSING = new Set(['SHUTTING_DOWN', 'NEGOTIATING_CLOSING']);
// With bitcoin in it, and with an asset.
const READY = new Set(['NORMAL', 'CHANNEL_READY']);
const RESERVE_OF = 'chicory_reserve_of';
const OPEN_BLOCKS = 3;
const SETTLED_BLOCKS = 6;
// A payment that was on its way when the channel ended can come back this late.
const LATE_BLOCKS = 4320;
// How long an opening waits for coins that are not confirmed.
const ARRIVING_BLOCKS = 6;
const OPENINGS = 3;
const PAYMENTS = 5;
const OPEN_AGAIN_MS = 120000;
// Coins that this app had to free can be sent at once, but their daemon keeps them from the next opening for ten minutes.
const FREED_AGAIN_MS = 660000;
// How long an opening may take, and how long what a new daemon takes up again of it.
const HANGS_MS = 600000;
const RESUMES_MS = 120000;
const PAY_AGAIN_MS = 60000;
const CLOSE_AGAIN_MS = 30000;
const SEND_AGAIN_MS = 60000;
const FORCE_MS = 3600000;
// How long one that is there may offer nothing that is agreed to.
const NO_OFFER_MS = 172800000;
const NOTE_MS = 600000;
// More than this between two looks is a machine that slept.
const LOOK_MS = 60000;
const ENDS_MS = 10000;
const SETTLED_MS = 600000;
const OFFERS_MS = 60000;
// The engine's sizes: a closing transaction, and one side's own ending.
const CLOSE_VBYTES = 180;
const COMMITMENT_WEIGHT = 968;
// How much less of an asset's worth may arrive than its first offer said.
const PRICE_PART = 50;
// The Bitcoin server gives no blocks, or too little to check one.
const CHAIN = ['CHAIN_NO_ANSWER', 'CHAIN_SILENT'];
// Why there is no offer now, where that lies with this wallet, its Bitcoin server or the fees, and not with its primary.
const OURS = new Set(['SWITCH_FEERATE', 'SWITCH_FEE_HIGH', 'ASSETS_STARTING', 'SERVICE_DRAINING', 'RECORDS_UNREADABLE', 'WALLET_ERROR', 'QUOTE_EXPIRED', 'SWITCH_CHANGED',
	'OFFER_RUNS', ...CHAIN, 'WALLET_UNSUPPORTED']);

/** So long a primary may be away or hold the channel before it can be ended without it. */
const forceMs = ({ network }) => (network === 'regtest' && config.regtestForceMs) || FORCE_MS;
const over = ({ state }) => OVER.has(state);
/** Whether the asset module has a say in what is in this channel. */
const switched = ({ auxiliary, conversion }) => !!(auxiliary || conversion);
const funded = ({ state, fundingTxid }) => !!fundingTxid && state !== 'AWAITING_TX_SIGNATURES';
const came = (end) => end?.depth > 0;
/** Whether nothing is waited for any more. What still needs a coin of the wallet would not get it once all are sent away. */
const home = ({ row, end }) => came(end) && !wantsCoin(row);
const endedAlone = ({ row, end }) => end?.alone ?? row.state !== 'CLOSED';
const endedAt = ({ end: { height } }) => (height > 0 ? height : Infinity);
/** Of channels whose ends are known the one that ended last, if there is any. One without a block yet is later than all others. */
const endedLast = (ends) => ends.reduce((last, one) => (last && endedAt(last) >= endedAt(one) ? last : one), undefined);
/** Whether a payment that was on its way at the end can still come back. */
const paysStill = ({ htlcCount, closeStatus }) => htlcCount > 0 && closeStatus?.over !== true;
/** With all of an asset spent it costs less than the way back and the closing together. */
const costsMore = (one) => endedAlone(one) && (!one.row.auxiliary || one.end.turned);
/** Whether coins have to stay beside this channel. One that has gone further than this disk needs none, and one that a switch holds still has to be ended. */
const keepsSome = (live) => !!live && !live.localDataLoss && (live.state !== 'ERRORED' || !!live.conversion?.held);
/** Whether nothing goes on in a switch: its primary is away, or its channel is on hold. Such a hold can end by itself, and then the hour begins anew. */
const halts = ({ away, state }) => away || !!state?.conversion?.held;
/** Whether a switch or a close waits for the Bitcoin server, which is no fault of the primary. */
const isBlind = ({ state }) => [state?.conversion, state?.close].some((one) => CHAIN.includes(one?.reason));
/** Whether an opening has had its time, of which a daemon that was started since only gets `resumesMs`. */
const hangs = ({ opening }, { startedAt }, resumesMs = RESUMES_MS) => {
	const at = opening?.at ?? 0;
	return Date.now() - at > HANGS_MS || (startedAt > at && Date.now() - startedAt > resumesMs);
};
/**
 * The coins that are still held for an opening that came to nothing. The engine freezes others too, for a sending and
 * for the fee of claiming a payment, and those are not this app's to free. It picks the latter anew at each block, also
 * among these, as long as a payment of a channel that is over is out.
 */
const heldInVain = ({ opening }, { rows, ends, coins, sweep }) => {
	if (!opening?.takes || rows.length !== opening.after || active(sweep) || ends.some(({ row }) => paysStill(row))) return [];
	return coins.filter((coin) => coin.frozen && opening.takes.includes(pointOf(coin)));
};
const closeFee = (rate) => Math.ceil(CLOSE_VBYTES * rate);
/** An upper bound, for an address of any kind. */
const sendFee = (coins, rate) => Math.ceil((54 + 68 * coins) * rate);
/** What arrives of this much after these fees, and the least of it when they double and `risk` is lost too. What is not worth a transaction never does. */
const arrives = (sats, fees, risk = 0) => {
	const leastSats = sats - 2 * fees - risk;
	return { aboutSats: Math.max(0, sats - fees), leastSats: leastSats < LEFTOVER_SATS ? 0 : leastSats };
};
/** What a switch back can lose beyond its offer: its fee once more, and a part of what the asset is worth. */
const risks = ({ gets, feeSats }) => feeSats + Math.ceil(gets.sats / PRICE_PART);
const agreedTo = ({ leaving: { leastSats } }, { aboutSats }) => leastSats !== null && aboutSats >= leastSats;

class AssetChannel {
	constructor(assets) {
		this.assets = assets;
	}

	/** Does what is to be done now. */
	step(id) {
		return this.assets._turn(id, async (rec, rt) => {
			for (let acts = 0; acts < 5; acts++) {
				if (!rt.asset.ready || rec.phrasePending) return;
				const { act } = await this._see(rec, rt);
				if (!act) return;
				await act();
			}
		}, () => null).catch((err) => {
			// What passes by itself has a status, and the page says it.
			if (!err.statusCode) this._log({ id }, 'the next step failed: ' + err.message);
		});
	}

	/** The owner asks for a channel, or for another try. */
	again(id) {
		return this._press(id, async (rec, rt) => {
			const rows = await this._ask(rec, 'GET', '/channels');
			if (!rows.every(over)) {
				rt.asset.paid.again = true;
				return;
			}
			const opening = { ...rec.opening, after: rows.length, tries: 0 };
			// What an opening took that became a channel is spent.
			if (rows.length !== rec.opening?.after) delete opening.takes;
			this.assets._save(rec, { opening });
		});
	}

	/** What it means to take all the money out of the channel now. Nothing is done before `agree`. */
	review(id, address) {
		const { coins, switches } = this.assets;
		return this._press(id, async (rec, rt) => {
			if (rec.leaving?.agreed) throw httpError(409, 'ALREADY_LEAVING', 'The money is already being taken out.');
			await coins._refuseBadAddress(rec, address);
			await this._clear(rec);
			await this._readEnds(rec, rt, true);
			const { channel, now } = await this._see(rec, rt);
			if (!channel) throw httpError(409, 'NO_CHANNEL', 'This wallet has no channel. Send its coins back.');
			const { step, asset, payments } = channel;
			if (step === 'unread' || step === 'trouble' || channel.untold)
				throw httpError(409, step === 'unread' ? 'CHANNEL_UNREAD' : 'CHANNEL_TROUBLE', 'The money of this channel cannot be taken out from here now.');
			if (now.ends.some(({ end }) => !end)) throw httpError(409, 'CHANNELS_UNKNOWN', 'What became of the channel cannot be read now.');
			const rate = await coins.feerate(rec, rt, true);
			if (!rate) throw httpError(502, 'NO_FEE', 'The fee cannot be estimated now.');
			const leaving = { requestId: crypto.randomUUID(), address, agreed: false, at: Date.now() };
			// What an asset is worth only an offer says, and what a switch leaves only its end.
			const offer = asset && step === 'open' && !payments ? await switches.offer(rec, BITCOIN, asset, { anyFee: true }) : null;
			const switching = offer ?? switches.kept(rec);
			if (offer?.status !== 'offer' && ((now.live && asset) || step === 'switching' || step === 'held'))
				return this.assets._save(rec, { switching, leaving: { ...leaving, heldSats: null, leastSats: null, code: offer?.code ?? null } });
			const { heldSats: thereSats, owedSats, count } = whole(now, channel);
			const back = offer && { units: offer.gives.units, assetSats: brings(offer), switchSats: offer.feeSats, unpaid: offer.unpaid,
				...(offer.highFee && { highFee: true }) };
			const heldSats = thereSats + (back?.assetSats ?? 0);
			const openSats = step === 'opening' ? rec.opening?.feeSats ?? 0 : 0;
			const closeSats = now.live ? closeFee(rate) : step === 'forced' && owedSats ? claimFee(now.limits, rate) : 0;
			const sendSats = sendFee(count, rate);
			const result = arrives(heldSats - openSats, closeSats + sendSats, offer ? risks(offer) : 0);
			if (result.aboutSats < LEFTOVER_SATS) throw httpError(409, 'NOT_WORTH', 'The fees now take all that this wallet holds.');
			this.assets._save(rec, { switching, leaving: {
				...leaving, heldSats, openSats, closeSats, sendSats, ...back, ...result
			} });
		});
	}

	/** `leastSats` is the figure that the owner saw. With less nothing is sent, and it is asked for again. */
	agree(id, { requestId, leastSats }) {
		return this._press(id, async (rec, rt) => {
			const leaving = this._reviewed(rec, requestId);
			// One that was shown without an amount is agreed to without one. Nothing goes on then until there is one.
			if (leastSats !== null || leaving.leastSats !== null) refuseNoAmount(leastSats);
			else if (leaving.agreed) return;
			if (!leaving.agreed && Date.now() - leaving.at > REVIEW_MS) {
				this.assets._save(rec, { leaving: null });
				throw httpError(409, 'REVIEW_OLD', 'This is older than ten minutes. Look at it again.');
			}
			await this._clear(rec);
			this.assets._save(rec, { switching: this.assets.switches.kept(rec), leaving: { ...leaving, agreed: true, leastSats,
				// What the review saw is no measure any more for why less arrives than was agreed to a second time.
				...(leaving.agreed && leaving.switchSats && { heldSats: null }) } });
			rt.asset.did = {};
		});
	}

	/** Until the last sending has left. What is done stays done, and a switch that has begun goes on. */
	stay(id, { requestId }) {
		return this._press(id, async (rec) => {
			const { sending } = this._reviewed(rec, requestId);
			if (sending && sending === rec.sending) await this.assets.coins._cancel(rec);
			this.assets._save(rec, { leaving: null, switching: rec.switching?.status === 'agreed' ? rec.switching : null });
		});
	}

	/** The last way out, for a channel that its primary does not close with us. */
	force(id, { requestId, leastSats }) {
		return this._press(id, async (rec, rt) => {
			const leaving = this._reviewed(rec, requestId);
			refuseNoAmount(leastSats);
			const { leaving: told, now: { live } } = await this._see(rec, rt);
			if (!told.force) throw httpError(409, 'FORCE_NOT_NOW', 'The channel is not ended alone while another way is open.');
			if (told.force.aboutSats < leastSats) throw httpError(409, 'FEE_CHANGED', 'The fees have changed. Look at it again.');
			this._log(rec, 'ending the channel without its primary');
			await this._call(rec, 'POST', '/channel/forceclose', { channelId: live.channelId });
			// It may refuse after it has done it. The list says which.
			const row = (await this._ask(rec, 'GET', '/channels')).find(({ channelId }) => channelId === live.channelId);
			if (row && !over(row)) throw httpError(409, 'FORCE_REFUSED', 'The wallet could not end the channel. Nothing has changed.');
			// The least of this end is not one for a switch back, so it counts only once there is none any more. Where it is lost, the page asks again.
			try {
				this.assets._save(rec, { leaving: { ...leaving, leastSats } });
			} catch (err) {
				this._log(rec, 'what was agreed to for that is not written down: ' + err.message);
			}
			return this._readEnds(rec, rt).catch(() => {});
		});
	}

	/** Nobody watches a channel once its wallet is gone or stopped, so its end has to be buried first. Answers whether `surelyOver`. */
	async refuseUnlessOver(rec, what, giveUp) {
		const rows = await this._rows(rec, what);
		if (!rows.every(over)) throw httpError(409, 'WALLET_HAS_CHANNELS', `This wallet cannot be ${what} while it has a channel. Take the money out first.`);
		return surelyOver(await this._refuseUnlessEnded(rec, rows, what, SETTLED_BLOCKS, giveUp || what !== 'removed'));
	}

	/**
	 * Coins can be sent when no channel is about to take or to give some.
	 * `stands` is that there is one, and `beside` that some of them stay for it.
	 */
	async keeps(rec) {
		const rows = await this._rows(rec, 'emptied');
		const live = rows.find((row) => !over(row));
		if (live && !funded(live)) throw httpError(409, 'CHANNEL_OPENING', 'The channel is opening now. Look again in some minutes.');
		const ends = live ? [] : await this._refuseUnlessEnded(rec, rows, 'emptied', 1, true);
		return { stands: !!live, beside: keepsSome(live), sure: surelyOver(ends) };
	}

	/**
	 * What the engine holds confirmed coins for: an opening, one that came to nothing, the end of a channel, which may
	 * need a higher fee until it is six blocks deep, or a fee of a payment. Only under mainnet's rules it holds them for an end.
	 */
	holder(now, channel) {
		const { rec, live, ends, limits } = now;
		if (heldInVain(rec, now).length) return 'VAIN';
		if (channel?.step === 'opening' || channel?.step === 'confirming') return 'OPENING';
		return limits && !live && ends.some(({ end }) => !(end?.depth >= SETTLED_BLOCKS)) ? 'END' : 'FEES';
	}

	/** What there is now, and `act`, what is to be done about it. A page is told of the primary and of ends what the last step found. */
	async look(rec, rt, held) {
		const { asset } = rt;
		const { coins, switches } = this.assets;
		const turn = await switches.status(rec);
		let rows = await this._ask(rec, 'GET', '/channels');
		let state = null;
		if (turn || rows.some(switched)) {
			// Asked in this order, a switch that ends meanwhile still counts as under way.
			state = await this._ask(rec, 'GET', '/x/assets/state');
			rows = await this._ask(rec, 'GET', '/channels');
		}
		// Without the module's answer nobody knows the rules here, and it can have gone since somebody asked for this.
		if (!asset.info) throw httpError(503, 'NOT_READY', 'This wallet is not ready now.');
		const live = rows.find((row) => !over(row));
		const ends = rows.filter(over).map((row) => ({ row, asked: asset.ends.has(row.channelId), end: asset.ends.get(row.channelId)?.end ?? null }));
		const now = { rec, rt, rows, live, beside: keepsSome(live), ends, state, turn, limits: asset.info.limits ?? null,
			away: !asset.info.primary?.connected, ...held };
		const last = ends.findLast((one) => !home(one));
		const channel = live ? await this._standing(now) : last ? ending(last, state) : null;
		const waits = channel && (await this._waits(now, live ?? last.row));
		if (waits) channel.waits = waits;

		// What was agreed to goes on under every review.
		const first = switches.act(now);
		const frees = this._frees(now);
		const answer = { now, channel, opening: null, leaving: null, switching: switches.shown({ ...now, channel }),
			offers: channel?.step === 'open' ? asset.offers.list : [], onChain: onChain(state) };
		if (rec.leaving?.agreed) {
			const { act, ...where } = await this._leaving(now, channel);
			const { requestId, address, leastSats } = rec.leaving;
			return { ...answer, act: first ?? frees ?? act, leaving: { status: 'agreed', requestId, address, leastSats, ...where } };
		}
		const holds = ['waiting', 'closing', 'held'].includes(channel?.step) || (channel?.step === 'switching' && halts(now));
		this._stuck(rt, holds && ((await coins.feerate(rec, rt)) && !isBlind(now) ? true : null));
		const { act, reserve = null, opening = null } = live ? await this._live(now, channel) : await this._opening(now);
		Object.assign(answer, { act: first ?? frees ?? act, channel: channel && { ...channel, reserve }, opening });
		if (!rec.leaving) return answer;
		// Nothing else changes under a review that somebody reads.
		if (Date.now() - rec.leaving.at > REVIEW_MS) return { ...answer, act: () => this.assets._save(rec, { leaving: null }) };
		const { agreed, at, ...review } = rec.leaving;
		return { ...answer, act: first, leaving: { status: 'review', ...review } };
	}

	/** One look, after others were asked what only they know. That takes long, so a page does not wait for it. */
	async _see(rec, rt) {
		const { asset } = rt;
		await this._readEnds(rec, rt);
		if (asset.info?.primary?.connected && Date.now() - asset.offers.at >= OFFERS_MS) {
			const { ok, result } = await this._call(rec, 'GET', '/x/assets/assets');
			asset.offers = { at: Date.now(), some: ok ? result.length > 0 : null, list: ok ? result.map(unitOf) : asset.offers.list };
		}
		return this.look(rec, rt, await this.assets.coins.held(rec, rt));
	}

	/**
	 * What the channel waits for beside its blocks, how long it has, and about how much a coin for that has to have. `comes`
	 * is that coins on their way have that much, so nobody has to send another.
	 */
	async _waits({ rec, rt, state, coins }, row) {
		const { asset } = rt;
		const { seen } = asset;
		asset.seen = null;
		const waits = waitOf(row, state?.close, (what) => {
			asset.seen = seen?.what === what ? seen : { what, at: Date.now() };
			return Date.now() - asset.seen.at;
		});
		if (waits?.code !== 'EXIT_COIN_SHORT') return waits;
		const needs = helpSats(row, await this.assets.coins.feerate(rec, rt));
		const comes = sum(coins.filter(({ height, frozen }) => !(height > 0) && !frozen)) >= needs;
		return { ...waits, helpSats: needs, ...(comes && { comes }) };
	}

	async _standing({ rec, live, away, tip, state, turn }) {
		const { fundingTxid, capacitySats: sizeSats, localBalanceSats: oursSats, remoteBalanceSats: theirsSats, htlcCount: payments = 0 } = live;
		const asset = assetIn(state);
		const told = (step, blocks = null) => ({ step, sizeSats, oursSats, theirsSats, payments, blocks, needed: OPEN_BLOCKS, asset });
		// Its figures are 0, and mean that nobody knows them.
		if (live.localDataLoss) return { ...told('trouble'), oursSats: null, theirsSats: null, lost: lostOf(live) };
		if (!funded(live) && live.state !== 'ERRORED') return told('opening');
		if (CLOSING.has(live.state)) return told('closing');
		const { channel, conversion } = state ?? {};
		if (conversion ? holds(conversion) : channel?.held) return told('held');
		if (conversion || goesOn(turn)) return told('switching');
		if (live.state === 'ERRORED') return told(keepsSome(live) ? 'held' : 'trouble');
		if (live.auxiliary && state.unit === null) return told('unread');
		if (READY.has(live.state)) return told(away || (channel && channel.state !== 'open') ? 'waiting' : 'open');
		// Its transaction is not of this wallet any more, and is settled.
		if (switched(live)) return told('waiting');
		const { height } = (await this._ask(rec, 'GET', '/transactions')).find(({ txid }) => txid === fundingTxid) ?? {};
		const blocks = height > 0 && height <= tip ? tip - height + 1 : 0;
		return told(blocks < OPEN_BLOCKS ? 'confirming' : 'waiting', blocks);
	}

	/** A channel that nobody leaves: an opening that hangs is given up, and an open one gets its reserve. */
	async _live(now, { step, asset: holdsAsset }) {
		const { rec, rt, live } = now;
		const { asset } = rt;
		if (step === 'opening') return { act: live.isOpener && hangs(rec, rt) ? () => this._giveUp(now) : undefined };
		if (step !== 'open' || holdsAsset) return {};
		const dueSats = reserveOf(live.capacitySats);
		if (live.remoteBalanceSats >= dueSats) return {};
		if (asset.paid.of !== live.channelId) asset.paid = { of: live.channelId, refused: 0, forgiven: 0, at: 0 };
		const { paid } = asset;
		const sats = dueSats + RESERVE_MARGIN_SATS;
		const tried = await this._payments(rec, live);
		if (tried.some(({ status }) => status === 'COMPLETED')) return {};
		if (tried.some(({ status }) => status !== 'FAILED')) return { reserve: { sats, status: 'paying' } };
		// A refusal that left no payment behind is remembered by the daemon under its name, so it counts too.
		const failed = tried.length + paid.refused;
		if (paid.again) Object.assign(paid, { again: false, forgiven: failed });
		const wrong = failed - paid.forgiven;
		if (wrong >= PAYMENTS) return { reserve: { sats, status: 'asks' } };
		const last = Math.max(paid.at, ...tried.map(({ createdAt }) => createdAt));
		if (wrong && Date.now() - last < PAY_AGAIN_MS * 2 ** (wrong - 1)) return { reserve: { sats, status: 'failed' } };
		return { reserve: { sats, status: 'due' }, act: () => this._pay(now, sats, failed) };
	}

	_payments(rec, { channelId }) {
		return this._ask(rec, 'GET', `/payments?direction=OUTGOING&metadataKey=${RESERVE_OF}&metadataValue=${channelId}`);
	}

	/** Its name is the channel and how often it failed, so that the same try is the same payment after any loss. */
	async _pay({ rec, rt: { asset: { paid } }, live }, amountSats, failed) {
		const { channelId, peerPubkey: pubkey } = live;
		this._log(rec, 'paying the primary its reserve');
		const body = { pubkey, amountSats, metadata: { [RESERVE_OF]: channelId } };
		const { ok, error } = await this._call(rec, 'POST', '/keysend', body, `${channelId}:${failed}`);
		if (ok) return;
		this._log(rec, 'the reserve was not paid: ' + error?.message);
		paid.at = Date.now();
		if ((await this._payments(rec, live)).length + paid.refused === failed) paid.refused++;
	}

	/** The channel that comes next, with what stands in its way. */
	async _opening(now) {
		const { rec, rt, rows, ends, coins, sweep, tip, away, limits } = now;
		const { asset } = rt;
		const { minSats, channelSats } = deposit(limits);
		const { after = 0, tries = 0, at = 0, key } = rec.opening ?? {};
		const waits = (code, more) => ({ opening: { waits: code, tries, ...more } });
		if (rec.phrasePending || !rec.primary || !ends.every(home)) return {};
		// Money that came back from a channel goes into another one only when somebody wants that.
		const last = endedLast(ends);
		if (rows.length !== after) return waits('ENDED', last && untold(last.row) ? { untold: true } : {});
		const { called } = asset;
		const unheard = !!called && called.key === key && called.proc === rt.proc && !called.answered;
		if (tries >= OPENINGS && !unheard) return waits('FAILED');
		if (sum(coins) < minSats) return {};
		if (sweep?.status === 'submitted') return waits('SENDING');
		if (active(sweep)) {
			const read = sweep.status === 'prepared' && Date.now() - sweep.createdAt <= REVIEW_MS;
			return { ...waits('REVIEW'), act: read ? undefined : () => this.assets.coins._cancel(rec) };
		}
		const { peer: pubkey, converts } = asset.info?.primary ?? {};
		if (away) return waits('PRIMARY_AWAY');
		if (converts === false) return waits('PRIMARY_CANNOT');
		if (!converts || asset.offers.some === null) return waits('PRIMARY_SILENT');
		if (!asset.offers.some) return waits('NO_OFFERS');
		// Over such a server no switch could begin, and the channel would have cost its fee for nothing.
		if (limits && asset.info?.failing?.some(({ code }) => CHAIN.includes(code))) return waits('SERVER');
		const rate = await this.assets.coins.feerate(rec, rt);
		if (!rate) return waits('NO_FEE');

		if (heldInVain(rec, now).length) return waits('AGAIN');
		const free = coins.filter(({ frozen }) => !frozen);
		if (sum(free) < minSats) return {};
		const { ok, result: quote } = await this._call(rec, 'POST', '/channel/funding-quote', { peerPubkey: pubkey, satsPerVbyte: quotedRate(limits, rate) });
		if (!ok || quote.method !== 'v2') return waits('PRIMARY_SILENT');
		const { feeSats, feeratePerKw } = quote;
		const sure = free.filter(({ height }) => height > 0);
		const most = (some) => Math.min(channelSats, sum(some) - feeSats - KEPT_SATS);
		// The engine takes the confirmed coins first, and so none that may still go away.
		const ready = sum(sure) >= minSats;
		const blocks = ready && most(sure) < most(free) ? Math.min(...sure.map(({ height }) => height)) + ARRIVING_BLOCKS - tip : 0;
		const from = ready && blocks <= 0 ? sure : free;
		const amountSats = most(from);
		const plan = { amountSats, feeSats, keptSats: sum(from) - feeSats - amountSats, reserveSats: reserveOf(amountSats) + RESERVE_MARGIN_SATS,
			laterSats: sum(free) - sum(from) };
		const mostSats = Math.floor(sum(from) / FEE_PART);
		if (feeSats > mostSats) return waits('FEE_HIGH', { feeSats, mostSats });
		if (!ready) return waits('BLOCK', plan);
		if (blocks > 0) return waits('ARRIVING', { ...plan, blocks });
		if (tries && !unheard && Date.now() - at < (asset.freed === rt.proc ? FREED_AGAIN_MS : OPEN_AGAIN_MS)) return waits('AGAIN', plan);
		return { ...waits('NOW', plan), act: () => {
			if (!unheard) this.assets._save(rec, { opening: {
				key: crypto.randomUUID(), amountSats, feeratePerKw, feeSats, takes: free.map(pointOf), after, tries: tries + 1, at: Date.now()
			} });
			return this._open(rec, rt, pubkey, limits);
		} };
	}

	async _open(rec, rt, pubkey, limits) {
		const { key, amountSats, feeratePerKw } = rec.opening;
		const called = { key, proc: rt.proc, answered: false };
		rt.asset.called = called;
		this._log(rec, 'opening a channel');
		const { ok, error } = await this._call(rec, 'POST', '/channel/open-v2', {
			pubkey, amountSats, finalTaproot: true, ...openingRates(limits, feeratePerKw)
		}, key);
		called.answered = true;
		if (!ok) this._log(rec, 'the channel did not open: ' + error?.message);
	}

	/**
	 * Before our signature has left, the engine drops an opening and gives its
	 * coins back. Later the same call ends a channel. It leaves only when the
	 * primary is there, so what is read once it is gone still holds at the call.
	 */
	async _giveUp({ rec, live: { channelId, peerPubkey } }) {
		this._log(rec, 'giving up a channel that does not open');
		await this._call(rec, 'POST', '/peer/disconnect', { pubkey: peerPubkey });
		const row = (await this._ask(rec, 'GET', '/channels')).find((one) => one.channelId === channelId);
		if (row && !funded(row)) await this._call(rec, 'POST', '/channel/forceclose', { channelId });
	}

	/**
	 * A daemon that ends while it talks about an opening forgets that, and not
	 * the coins that it holds for it. The next one lets them go when it opens
	 * another channel, and else at the first block after ten minutes. So nothing
	 * is lost where this cannot tell what a coin is held for.
	 */
	_frees(now) {
		const { rec, rt } = now;
		const { asset, proc } = rt;
		const [{ txid, vout: index } = {}] = hangs(rec, rt, 0) ? heldInVain(rec, now) : [];
		asset.heldSince = txid ? (asset.heldSince ?? Date.now()) : null;
		if (!txid || Date.now() - asset.heldSince < SEND_AGAIN_MS) return undefined;
		return this._due(asset, 'free' + txid + index, SEND_AGAIN_MS, () => {
			asset.freed = proc;
			return this._call(rec, 'POST', '/utxo/unfreeze', { txid, index });
		});
	}

	/** The way out, from wherever the money is. */
	async _leaving(now, channel) {
		const { rec, rt, live, ends, sweep } = now;
		const { asset } = rt;
		const rate = await this.assets.coins.feerate(rec, rt);
		if (live) {
			const { act, primary, ...more } = this._closing(now, channel, rate);
			// Trouble on our side stops both clocks, and never leads to an end without the primary.
			const who = primary && (!rate || isBlind(now)) ? 'ours' : primary;
			const hour = this._stuck(rt, who === 'ours' ? null : who === 'holds') >= forceMs(rec);
			const { long, note } = this._withoutOffer(now, !!who && who !== 'ours');
			if (hour && !rate) return { act: note, waits: 'NO_FEE' };
			// The two days are for an asset that no offer takes back. For all else there is the hour.
			const lacks = !!channel.asset && ['open', 'waiting'].includes(channel.step);
			const why = hour ? 'HOLDS' : !long || !lacks ? null : more.code === 'SWITCH_FEE_SHORT' ? 'SHORT' : 'OFFERS';
			return { act: act ?? note, ...more, ...(why && { force: { why, ...forced(now, channel, rate) } }) };
		}
		this._stuck(rt, false);
		if (ends.some(({ end }) => !end)) return { waits: ends.some(({ asked, end }) => asked && !end) ? 'UNKNOWN' : 'LOOKING' };
		if (ends.some((one) => !home(one) && !untold(one.row))) return { waits: channel.step === 'forced' ? 'FORCED' : 'CLOSED' };
		// What came back of an earlier one does not hold up the way out of this one.
		if (endedLast(ends)?.end.unsure) return { waits: 'UNSURE' };

		const last = !!rec.leaving.sending && rec.leaving.sending === rec.sending;
		const done = () => this.assets._save(rec, { leaving: null });
		if (sweep?.status === 'submitted') return { waits: last ? 'SENT' : 'EARLIER' };
		if (last && sweep?.status === 'confirmed') return { waits: 'SENT', act: done };
		if (active(sweep)) {
			const good = last && sweep.status === 'prepared' && sweep.amountSats >= rec.leaving.leastSats && Date.now() - sweep.createdAt <= REVIEW_MS;
			return { waits: 'SENDING', act: good
				? this._due(asset, 'submit', CLOSE_AGAIN_MS, () => this.assets.coins._submit(rec))
				: () => this.assets.coins._cancel(rec) };
		}
		if (heldInVain(rec, now).length) return { waits: 'HELD' };
		const sure = now.coins.filter(({ height, frozen }) => height > 0 && !frozen);
		// Of what is paid in units the engine keeps a coin for the fee of a claim until the next block, or, when its daemon
		// has started anew before that, until the first one after ten minutes. A payment that is still out needs it longer.
		const kept = ends.some(({ row }) => paysStill(row)) ? [] : now.coins.filter(({ frozen }) => frozen);
		const there = [...sure, ...kept];
		if (sum(there) < LEFTOVER_SATS) return { waits: 'NOT_WORTH', act: done };
		if (!rate) return { waits: 'NO_FEE' };
		const result = arrives(sum(sure), sendFee(sure.length, rate));
		if (!agreedTo(rec, result)) {
			const all = arrives(sum(there), sendFee(there.length, rate));
			if (agreedTo(rec, all)) return { waits: 'KEPT', keptSats: sum(kept), by: this.holder(now, channel), ...(result.aboutSats >= LEFTOVER_SATS && { now: result }) };
			if (rec.leaving.leastSats === null) return { waits: 'LESS', why: 'FIRST', now: all };
			// Of the channels that these coins came back from, what was in them counts.
			const brought = ({ end }) => there.filter(({ txid }) => end.txids.includes(txid));
			const back = ends.filter((one) => brought(one).length);
			const heldSats = back.reduce((sats, one) => sats + one.row.localBalanceSats - sum(brought(one)), sum(there));
			const units = ends.some(({ end }) => end.units && end.depth <= Math.min(...ends.map((one) => one.end.depth)));
			return { waits: 'LESS', why: units ? 'UNITS' : back.some(costsMore) ? 'FORCED' : whyLess(rec, heldSats), now: all };
		}
		if (result.aboutSats < LEFTOVER_SATS) return { waits: 'NOT_WORTH' };
		const act = this._due(asset, 'sign', SEND_AGAIN_MS, () => this._sendAll(rec, rt, rate));
		return { waits: asset.did.sign === Infinity ? 'REFUSED' : 'SENDING', act };
	}

	/** The way out of a channel that stands. `primary` says that it waits for nothing but that one. */
	_closing(now, channel, rate) {
		const { rec, rt, away } = now;
		const { step, blocks, payments, asset } = channel;
		if (step === 'unread' || step === 'trouble') return { waits: step.toUpperCase() };
		if (step === 'opening') return { waits: 'OPENING', act: away || hangs(rec, rt) ? () => this._giveUp(now) : undefined };
		if (step === 'confirming') return { waits: 'BLOCKS', blocks };
		if (step === 'closing') return { waits: 'CLOSING', primary: 'holds' };
		if (step === 'switching') return { waits: 'SWITCHING', ...(halts(now) && { primary: 'holds' }) };
		if (step === 'waiting' || step === 'held') return { waits: !rate ? 'NO_FEE' : step === 'held' ? 'STUCK' : 'PRIMARY', primary: 'holds' };
		if (payments) return { waits: 'PAYMENT' };
		if (!rate) return { waits: 'NO_FEE', primary: 'ours' };
		if (asset) return this._back(now, channel, rate);
		const { heldSats, count } = whole(now, channel);
		const result = arrives(heldSats, closeFee(rate) + sendFee(count, rate));
		if (!agreedTo(rec, result)) return { waits: 'LESS', why: rec.leaving.leastSats === null ? 'FIRST' : whyLess(rec, heldSats), now: result };
		return { waits: rt.asset.closeBusy === now.live.channelId ? 'BUSY' : 'CLOSING', primary: 'holds',
			act: this._due(rt.asset, 'close', CLOSE_AGAIN_MS, () => this._close(now)) };
	}

	/** Out of an asset: back to bitcoin, by the next offer with which enough arrives. Where less does, `highFee` is that waiting can bring more. */
	_back(now, channel, rate) {
		const { rec } = now;
		const { offer, lasts, code, shortSats, nextMs, act } = this.assets.switches.back(now, channel.asset);
		if (!offer) return { waits: 'OFFER', code, shortSats, nextMs, act, primary: OURS.has(code) ? 'ours' : 'offers' };
		const { heldSats, count } = whole(now, channel);
		const result = arrives(heldSats + brings(offer), closeFee(rate) + sendFee(count, rate), risks(offer));
		if (!agreedTo(rec, result))
			return { waits: 'LESS', why: rec.leaving.leastSats === null ? 'FIRST' : whyBack(rec, heldSats, offer), now: result, act, primary: 'offers',
				...(offer.highFee && { highFee: true }) };
		return { waits: 'SWITCHING', act: lasts ? () => this.assets._save(rec, { switching: { ...offer, status: 'agreed' } }) : act };
	}

	/** While a switch of the channel is still being signed, or the primary holds one that came to nothing, the engine closes nothing. */
	async _close({ rec, rt, live: { channelId } }) {
		this._log(rec, 'closing the channel');
		const { ok, error } = await this._call(rec, 'POST', '/channel/close', { channelId });
		rt.asset.closeBusy = error?.code === 'CLOSE_BUSY' ? channelId : null;
		if (!ok) this._log(rec, 'the channel was not closed: ' + error?.message);
	}

	async _sendAll(rec, rt, satsPerVbyte) {
		const { leaving } = rec;
		this._log(rec, 'sending all coins to the address of the owner');
		const { ok, error } = await this.assets.coins._sign(rec, rt, { ...leaving, satsPerVbyte, leaving });
		if (!ok) this._log(rec, 'the last transaction was not made: ' + error?.message);
		// Whoever asks the same again is refused again.
		if (error?.code === 'INVALID_PARAMS') rt.asset.did.sign = Infinity;
	}

	/** An act that is not done again at once when it changed nothing. */
	_due(asset, what, ms, act) {
		if (Date.now() - (asset.did[what] ?? -Infinity) < ms) return undefined;
		return () => {
			asset.did[what] = Date.now();
			return act();
		};
	}

	/**
	 * How long the primary has stood in the way by now. `holds` is false once it
	 * does not, and null while the trouble is on our side: that stops this clock
	 * and the next one, and sets neither back. A new daemon begins this one anew,
	 * as its primary has to come back first.
	 */
	_stuck({ asset, proc }, holds) {
		if (holds === null && asset.noOffer) asset.noOffer.last = null;
		const { ms, at } = asset.stuck.proc === proc ? asset.stuck : { ms: 0, at: null };
		const passed = holds && at ? Math.max(0, Math.min(Date.now() - at, LOOK_MS)) : 0;
		asset.stuck = { proc, ms: holds === false ? 0 : ms + passed, at: holds ? Date.now() : null };
		return asset.stuck.ms;
	}

	/**
	 * The same for a primary that is there and offers nothing that is agreed to:
	 * `long` once that was so for two days in all. The time is written down now
	 * and then, since the app does not run as long without a new start.
	 */
	_withoutOffer({ rec, rt: { asset } }, counts) {
		const { requestId, withoutMs = 0 } = rec.leaving;
		if (asset.noOffer?.of !== requestId) asset.noOffer = { of: requestId, ms: withoutMs, last: null };
		const time = asset.noOffer;
		if (counts && time.last) time.ms += Math.max(0, Math.min(NOTE_MS, Date.now() - time.last));
		time.last = counts ? Date.now() : null;
		const note = time.ms - withoutMs >= NOTE_MS ? () => this.assets._save(rec, { leaving: { ...rec.leaving, withoutMs: time.ms } }) : undefined;
		return { long: counts && time.ms >= NO_OFFER_MS, note };
	}

	/** Gives up a sending that is only looked at. One that has left goes on beside this. */
	async _clear(rec) {
		const { coins } = this.assets;
		if ((await coins._sweep(rec))?.status !== 'submitted') await coins._cancel(rec);
	}

	/** Without an answer nothing is known of an end, whatever was known before. One that is not settled is read anew for a review. */
	async _readEnds(rec, rt, fresh = false) {
		const { ends } = rt.asset;
		const known = ({ channelId }) => ends.get(channelId) ?? { at: -Infinity, end: null };
		const old = (await this._ask(rec, 'GET', '/channels')).filter((row) =>
			over(row) && Date.now() - known(row).at >= (known(row).end?.depth >= SETTLED_BLOCKS ? SETTLED_MS : fresh ? 0 : ENDS_MS));
		if (!old.length) return;
		const found = await this._ends(rec, old).catch(() => []);
		// The wallet may not have seen the block yet that brought its part home.
		if (old.some((row, i) => came(found[i]) && !came(known(row).end))) await this.assets.coins._look(rec, rt);
		old.forEach(({ channelId }, i) => ends.set(channelId, { at: Date.now(), end: found[i] ?? null }));
	}

	async _ends(rec, rows) {
		const own = new Set((await this._ask(rec, 'GET', '/transactions')).map(({ txid }) => txid));
		const read = () => (rows.some(switched) ? this._ask(rec, 'GET', '/x/assets/state') : null);
		const state = await read();
		// The module reads its balances before its channels. Units that it took in between are in its next answer.
		const units = onChain(await read());
		const module = { settled: !state || nothingCloses(state), lies: units && units.length > 0 };
		return Promise.all(rows.map((row) => endOf((questions) => this._askChain(rec, questions), onlyBitcoin(state, row) ? { ...row, auxiliary: false } : row, own, module)));
	}

	/**
	 * The wallet's transactions, with a closing as a transfer. The engine does not name it (coreyphillips/beignet#2426), and each
	 * side signs one of its own. What a transaction spends stays the same, so the chain is asked once for each that brought something.
	 * After an end by one side alone our part comes in transactions of its own, and an engine that names those is believed.
	 */
	async told(rec, rows, channels) {
		const { closings } = this.assets._live(rec.id).asset;
		const fresh = rows.filter(({ txid, type, dropped }) => type === 'received' && !dropped && !closings.has(txid)).map(({ txid }) => txid);
		if (fresh.length) {
			const closers = await closersOf((questions) => this._askChain(rec, questions), fresh, channels).catch(() => null);
			if (closers) for (const txid of fresh) closings.set(txid, closers.includes(txid));
		}
		const claims = channels.flatMap(({ closeStatus }) => closeStatus?.outputs ?? []).map(({ spendingTxid }) => spendingTxid);
		return rows.map((row) => (closings.get(row.txid) || (row.type === 'received' && claims.includes(row.txid)) ? { ...row, type: 'transfer' } : row));
	}

	/** Whether nobody can say what one of these channels holds, or what still comes back of it. The engine says 0 then. */
	unsaid(rec, rows) {
		const { ends } = this.assets._live(rec.id).asset;
		return rows.some((row) => row.localDataLoss && !(over(row) && came(ends.get(row.channelId)?.end)));
	}

	_askChain({ electrum }, questions) {
		return askChain(electrum, questions);
	}

	async _rows(rec, what) {
		const rows = await this._ask(rec, 'GET', '/channels').catch(() => null);
		if (!Array.isArray(rows)) throw unknown(what);
		return rows;
	}

	async _refuseUnlessEnded(rec, rows, what, blocks, giveUp = false) {
		if (!rows.length) return [];
		const ends = await this._ends(rec, rows).catch(() => { throw unknown(what); });
		for (const [i, row] of rows.entries()) {
			if (ends[i].depth < blocks)
				throw httpError(409, 'CHANNEL_CLOSING', `This wallet cannot be ${what} yet: the end of its channel needs more blocks.`);
			if (ends[i].unsure && !giveUp)
				throw httpError(409, 'END_UNDECIDED', 'What came back of the channel cannot be told. What still comes is lost once the wallet is removed.');
			if (blocks >= SETTLED_BLOCKS && paysStill(row) && ends[i].depth < LATE_BLOCKS)
				throw httpError(409, 'PAYMENT_LATE', `This wallet cannot be ${what} yet: a payment was on its way when its channel ended, and can come back.`);
		}
		return ends;
	}

	_reviewed({ leaving }, requestId) {
		if (leaving?.requestId !== requestId) throw httpError(409, 'REVIEW_GONE', 'This is too old, or was changed in another window. Look at it again.');
		return leaving;
	}

	/** One press of the owner's page. What it left is read in the same turn, and the next step begins at once. */
	async _press(id, act) {
		const { coins } = this.assets;
		const left = await coins._act(id, async (rec, rt) => {
			await act(rec, rt);
			return coins._left(rec, rt);
		});
		void this.step(id);
		return left;
	}

	_ask(rec, method, route, body) {
		return this.assets.coins._ask(rec, method, route, body);
	}

	_call(rec, method, route, body, key) {
		return this.assets.coins._call(rec, method, route, body, undefined, key);
	}

	_log(rec, line) {
		this.assets.manager._log(rec.id, line);
	}
}

function refuseNoAmount(sats) {
	if (!Number.isSafeInteger(sats) || sats < 0) throw httpError(400, 'BAD_AMOUNT', 'This is not an amount.');
}

const unknown = (what) => httpError(409, 'CHANNELS_UNKNOWN', `This wallet cannot be ${what}: its channels cannot be read now.`);

/** What the channel holds, when that is an asset. */
function assetIn(state) {
	if (!state || typeof state.unit !== 'object' || !state.unit) return null;
	const { totalUnits: units, receivableUnits } = state.assetBalance ?? {};
	return { ...unitOf(state.unit), units: units ?? null, receivableUnits: receivableUnits ?? null };
}

/** The units that lie on the chain. A page gets null while they cannot be read. */
function onChain(state) {
	if (!state) return [];
	return state.onChain?.assets?.filter(({ units }) => String(units) !== '0')
		.map(({ assetId, unit, units }) => ({ ...unitOf({ ...unit, assetId }), units: String(units) })) ?? null;
}

/** Whether the chain alone says that nothing of these channels is still to come, or nobody can say it any more. The module may go on waiting. */
const surelyOver = (ends) => ends.length > 0 && ends.every(({ depth, units, unsure }) => depth >= SETTLED_BLOCKS && (unsure || units === false));

/** Of several channels that closed in the middle of a switch the module shows and counts none. */
const nothingCloses = ({ channel, othersClosing, send }) => !channel?.closing && !(othersClosing > 0) && send?.reason !== 'SEVERAL_CHANNELS';

/** Whether the module says that this channel closes without units. What a payment carries is not in its figure. */
const onlyBitcoin = (state, { channelId, htlcCount }) => state?.close?.channelId === channelId && state.close.units === '0' && !htlcCount;

/** What a channel held of which this disk has only older data. */
const lostOf = ({ auxiliary }) => (auxiliary ? 'asset' : 'bitcoin');

/** What there is to say of the last channel that is over and whose money is not all in the wallet, or not known to be. */
function ending(last, state) {
	const { row, asked, end } = last;
	const lost = !!row.localDataLoss;
	// The engine goes on with the figures from before a switch, whichever side of it comes back.
	const known = !lost && (!switched(row) || (end?.alone !== null && end?.units === false && !end.turned));
	// `looks` is that the server was not asked yet, which is no reason to say that nobody knows.
	return { ...(!asked && { looks: true }), step: endedAlone(last) ? 'forced' : 'closed', sizeSats: row.capacitySats, oursSats: known ? row.localBalanceSats : null,
		owedSats: known ? end?.owedSats ?? null : null, units: end?.units ?? null, asset: assetIn(state),
		...(lost && { lost: lostOf(row), ...(endedAlone(last) && untold(row) && { untold: true }) }) };
}

/** What will be in the wallet once its channel is over, and in how many coins. What the opening took is listed until the network has it. */
function whole({ live, ends, coins }, { step }) {
	const ours = new Set([live?.fundingTxid, ...ends.flatMap(({ end }) => end?.txids ?? [])]);
	const signed = live && step !== 'opening';
	const there = coins.filter(({ txid, height, frozen }) => (height > 0 || ours.has(txid)) && !(step === 'confirming' && frozen));
	const owedSats = ends.reduce((sats, { end }) => sats + (end?.owedSats ?? 0), 0);
	const inside = signed ? live.localBalanceSats : 0;
	return { heldSats: sum(there) + owedSats + inside, inside, owedSats, count: there.length + 1 };
}

/** Something was paid since it was agreed to, or the fee is higher. What an asset has brought meanwhile is not told apart from that. */
const whyLess = ({ leaving }, heldSats) => (leaving.heldSats === null || leaving.switchSats ? 'CHANGED'
	: heldSats < leaving.heldSats - leaving.openSats ? 'SPENT' : 'FEE');
/** The same while the asset is there: some was spent, the primary gives less for as much, or a fee is higher. */
function whyBack({ leaving }, heldSats, offer) {
	if (leaving.heldSats === null || !leaving.units) return 'CHANGED';
	if (BigInt(offer.gives.units) < BigInt(leaving.units) || heldSats < leaving.heldSats - leaving.assetSats) return 'SPENT';
	return brings(offer) + offer.feeSats < leaving.assetSats + leaving.switchSats ? 'PRICE' : 'FEE';
}

/**
 * What arrives after an ending by our side alone, whose own fee was fixed at
 * the opening, or by the engine since where there are rules for that. Of a
 * channel that holds an asset, or may hold one, only the coins beside it are
 * counted, and they pay for the asset's way home. `units` is whether some of it
 * comes back, and null that the chain decides that. The least of it counts the
 * most that the wallet may add for a block, which the coins beside the channel pay.
 */
function forced(now, channel, rate) {
	const { limits, live, rec } = now;
	const { step, asset, payments } = channel;
	const { heldSats, inside, owedSats, count } = whole(now, channel);
	const claims = claimFee(limits, rate) + sendFee(count, rate);
	const units = step === 'switching' || step === 'held' ? null : !!asset && String(asset.units) !== '0';
	const raise = Math.min(heldSats - inside - owedSats, mostRaise(limits, { asset: live.auxiliary || units === null, payments, sats: inside }));
	if (units !== false) return { units, ...arrives(heldSats - inside, claims, raise) };
	const perKw = (limits && live.feeratePerKw) || openingRates(limits, rec.opening?.feeratePerKw ?? 250 * rate).commitmentFeeratePerkw;
	const fixed = Math.floor((COMMITMENT_WEIGHT * perKw) / 1000) + 2 * ANCHOR_SATS;
	return { units, ...arrives(heldSats - fixed, claims, raise) };
}

module.exports = { AssetChannel };
