'use strict';

/**
 * The one channel of an asset wallet: it opens by itself from the first deposit,
 * gives the primary the reserve that a switch needs, and is closed again with
 * everything sent to one address.
 *
 * Each step waits for blocks, and the app can stop in the middle of any. So the
 * record holds what somebody agreed to and the name of the next call, and where
 * the money is, the engine and the chain are asked every time. One look at them
 * says what the page shows and what is done now.
 */
const crypto = require('node:crypto');
const { ANCHOR_SATS, LEFTOVER_SATS, askChain, endOf } = require('./asset-close');
const { DEPOSIT, REVIEW_MS, pointOf, sum } = require('./asset-coins');
const { httpError } = require('./asset-maker');

const OVER = new Set(['CLOSED', 'FORCE_CLOSED']);
const CLOSING = new Set(['SHUTTING_DOWN', 'NEGOTIATING_CLOSING']);
const MAX_CHANNEL_SATS = DEPOSIT.maxSats - DEPOSIT.keptSats;
// The primary's part of a channel that can hold an asset, and what is sent beyond it.
const MIN_RESERVE_SATS = 546;
const RESERVE_MARGIN_SATS = 50;
const RESERVE_OF = 'chicory_reserve_of';
// An opening may cost a twentieth of the coins.
const FEE_PART = 20;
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
// More than this between two looks is a machine that slept.
const LOOK_MS = 60000;
const ENDS_MS = 10000;
const SETTLED_MS = 600000;
const OFFERS_MS = 60000;
// The engine's sizes: a closing transaction, one side's own ending, and the claim of our part of that, with what it pays for the claim.
const CLOSE_VBYTES = 180;
const COMMITMENT_WEIGHT = 968;
const CLAIM_VBYTES = 130;
const CLAIM_RATE = 1.5;
const MIN_CLAIM_RATE = 10;

const over = ({ state }) => OVER.has(state);
const funded = ({ state, fundingTxid }) => !!fundingTxid && state !== 'AWAITING_TX_SIGNATURES';
const home = ({ end }) => end?.depth > 0;
const endedAlone = ({ row, end }) => end?.alone ?? row.state !== 'CLOSED';
/** The transaction whose coin stays beside this channel. One that has gone further than this disk needs none. */
const keptBy = (live) => (live && live.state !== 'ERRORED' ? live.fundingTxid : null);
const active = (sweep) => !!sweep && !['cancelled', 'confirmed'].includes(sweep.status);
/** Whether an opening has had its time, of which a daemon that was started since only gets `resumesMs`. */
const hangs = ({ opening }, { startedAt }, resumesMs = RESUMES_MS) => {
	const at = opening?.at ?? 0;
	return Date.now() - at > HANGS_MS || (startedAt > at && Date.now() - startedAt > resumesMs);
};
/**
 * The coins that are still held for an opening that came to nothing. The engine freezes others too, for a sending and
 * for the fee of claiming a payment, and those are not this app's to free.
 */
const heldInVain = ({ opening }, { rows, coins, sweep }) =>
	(opening?.takes && rows.length === opening.after && !active(sweep) ? coins.filter((coin) => coin.frozen && opening.takes.includes(pointOf(coin))) : []);
const reserveOf = (sizeSats) => Math.max(Math.ceil(sizeSats / 100), MIN_RESERVE_SATS);
const closeFee = (rate) => Math.ceil(CLOSE_VBYTES * rate);
const claimFee = (rate) => Math.ceil(CLAIM_VBYTES * Math.max(MIN_CLAIM_RATE, CLAIM_RATE * rate));
/** An upper bound, for an address of any kind. */
const sendFee = (coins, rate) => Math.ceil((54 + 68 * coins) * rate);
/** What arrives of this much after these fees, and the least of it when they double. */
const arrives = (sats, fees) => ({ aboutSats: Math.max(0, sats - fees), leastSats: Math.max(0, sats - 2 * fees) });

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
		const { coins } = this.assets;
		return this._press(id, async (rec, rt) => {
			if (rec.leaving?.agreed) throw httpError(409, 'ALREADY_LEAVING', 'The money is already being taken out.');
			await coins._refuseBadAddress(rec, address);
			await this._clear(rec);
			await this._readEnds(rec, rt, true);
			const { channel, now } = await this._see(rec, rt);
			if (!channel) throw httpError(409, 'NO_CHANNEL', 'This wallet has no channel. Send its coins back.');
			if (channel.step === 'asset' || channel.step === 'trouble')
				throw httpError(409, 'CHANNEL_' + channel.step.toUpperCase(), 'This channel cannot be closed from here now.');
			if (now.ends.some(({ end }) => !end)) throw httpError(409, 'CHANNELS_UNKNOWN', 'What became of the channel cannot be read now.');
			const rate = await coins.feerate(rec, rt, true);
			if (!rate) throw httpError(502, 'NO_FEE', 'The fee cannot be estimated now.');
			const { heldSats, owedSats, count } = whole(now, channel);
			const openSats = channel.step === 'opening' ? rec.opening?.feeSats ?? 0 : 0;
			const closeSats = now.live ? closeFee(rate) : channel.step === 'forced' && owedSats ? claimFee(rate) : 0;
			const sendSats = sendFee(count, rate);
			const result = arrives(heldSats - openSats, closeSats + sendSats);
			if (result.aboutSats < LEFTOVER_SATS) throw httpError(409, 'NOT_WORTH', 'The fees now take all that this wallet holds.');
			this.assets._save(rec, { leaving: { requestId: crypto.randomUUID(), address, agreed: false, at: Date.now(),
				heldSats, openSats, closeSats, sendSats, ...result } });
		});
	}

	/** `leastSats` is the figure that the owner saw. With less nothing is sent, and it is asked for again. */
	agree(id, { requestId, leastSats }) {
		return this._press(id, async (rec, rt) => {
			const leaving = this._reviewed(rec, requestId);
			refuseNoAmount(leastSats);
			if (!leaving.agreed && Date.now() - leaving.at > REVIEW_MS) {
				this.assets._save(rec, { leaving: null });
				throw httpError(409, 'REVIEW_OLD', 'This is older than ten minutes. Look at it again.');
			}
			await this._clear(rec);
			this.assets._save(rec, { leaving: { ...leaving, agreed: true, leastSats } });
			rt.asset.did = {};
		});
	}

	/** Until the last sending has left. What is done stays done. */
	stay(id, { requestId }) {
		return this._press(id, async (rec) => {
			const { sending } = this._reviewed(rec, requestId);
			if (sending && sending === rec.sending) await this.assets.coins._cancel(rec);
			this.assets._save(rec, { leaving: null });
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
			this.assets._save(rec, { leaving: { ...leaving, leastSats } });
			this._log(rec, 'ending the channel without its primary');
			await this._call(rec, 'POST', '/channel/forceclose', { channelId: live.channelId });
			// It may refuse after it has done it. The list says which.
			const row = (await this._ask(rec, 'GET', '/channels')).find(({ channelId }) => channelId === live.channelId);
			if (!row || over(row)) return this._readEnds(rec, rt).catch(() => {});
			this.assets._save(rec, { leaving });
			throw httpError(409, 'FORCE_REFUSED', 'The wallet could not end the channel. Nothing has changed.');
		});
	}

	/** Nobody watches a channel once its wallet is gone or stopped, so its end has to be buried first. */
	async refuseUnlessOver(rec, what) {
		const rows = await this._rows(rec, what);
		if (!rows.every(over)) throw httpError(409, 'WALLET_HAS_CHANNELS', `This wallet cannot be ${what} while it has a channel. Take the money out first.`);
		await this._refuseUnlessEnded(rec, rows, what, SETTLED_BLOCKS);
	}

	/**
	 * Coins can be sent when no channel is about to take or to give some.
	 * Resolves with whether one stands, and with the opening whose change stays
	 * beside it for later fees, or null.
	 */
	async keeps(rec) {
		const rows = await this._rows(rec, 'emptied');
		const live = rows.find((row) => !over(row));
		if (live && !funded(live)) throw httpError(409, 'CHANNEL_OPENING', 'The channel is opening now. Look again in some minutes.');
		if (!live) await this._refuseUnlessEnded(rec, rows, 'emptied', 1);
		return { stands: !!live, kept: keptBy(live) };
	}

	/** What there is now, and `act`, what is to be done about it. A page is told of the primary and of ends what the last step found. */
	async look(rec, rt, held) {
		const { asset } = rt;
		const rows = await this._ask(rec, 'GET', '/channels');
		const live = rows.find((row) => !over(row));
		const ends = rows.filter(over).map((row) => ({ row, end: asset.ends.get(row.channelId)?.end ?? null }));
		const now = { rec, rt, rows, live, kept: keptBy(live), ends, away: !asset.info?.primary?.connected, ...held };
		const channel = live ? await this._standing(now) : ending(ends);

		const frees = this._frees(now);
		if (rec.leaving?.agreed) {
			const { act, ...where } = await this._leaving(now, channel);
			const { requestId, address, leastSats } = rec.leaving;
			return { now, act: frees ?? act, channel, opening: null, leaving: { status: 'agreed', requestId, address, leastSats, ...where } };
		}
		const waits = ['waiting', 'closing'].includes(channel?.step);
		this._stuck(rt, waits && ((await this.assets.coins.feerate(rec, rt)) ? true : null));
		const { act, reserve = null, opening = null } = live ? await this._live(now, channel) : await this._opening(now);
		const answer = { now, act: frees ?? act, channel: channel && { ...channel, reserve }, opening, leaving: null };
		if (!rec.leaving) return answer;
		// Nothing changes under a review that somebody reads.
		if (Date.now() - rec.leaving.at > REVIEW_MS) return { ...answer, act: () => this.assets._save(rec, { leaving: null }) };
		const { agreed, at, ...review } = rec.leaving;
		return { ...answer, act: undefined, leaving: { status: 'review', ...review } };
	}

	/** One look, after others were asked what only they know. That takes long, so a page does not wait for it. */
	async _see(rec, rt) {
		const { asset } = rt;
		await this._readEnds(rec, rt);
		if (asset.info?.primary?.connected && Date.now() - asset.offers.at >= OFFERS_MS) {
			const { ok, result } = await this._call(rec, 'GET', '/x/assets/assets');
			asset.offers = { at: Date.now(), some: ok ? result.length > 0 : null };
		}
		return this.look(rec, rt, await this.assets.coins.held(rec, rt));
	}

	async _standing({ rec, live, away, tip }) {
		const { state, fundingTxid, capacitySats: sizeSats, localBalanceSats: oursSats, remoteBalanceSats: theirsSats, htlcCount: payments = 0 } = live;
		const told = (step, blocks = null) => ({ step, sizeSats, oursSats, theirsSats, payments, blocks, needed: OPEN_BLOCKS });
		if (live.auxiliary || state === 'SPLICING') return told('asset');
		if (state === 'ERRORED') return told('trouble');
		if (!funded(live)) return told('opening');
		if (CLOSING.has(state)) return told('closing');
		if (state === 'NORMAL') return told(away ? 'waiting' : 'open');
		const { height } = (await this._ask(rec, 'GET', '/transactions')).find(({ txid }) => txid === fundingTxid) ?? {};
		const blocks = height > 0 && height <= tip ? tip - height + 1 : 0;
		return told(blocks < OPEN_BLOCKS ? 'confirming' : 'waiting', blocks);
	}

	/** A channel that nobody leaves: an opening that hangs is given up, and an open one gets its reserve. */
	async _live(now, { step }) {
		const { rec, rt, live } = now;
		const { asset } = rt;
		if (step === 'opening') return { act: live.isOpener && hangs(rec, rt) ? () => this._giveUp(now) : undefined };
		if (step !== 'open') return {};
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
		const { rec, rt, rows, ends, coins, sweep, tip, away } = now;
		const { asset } = rt;
		const { after = 0, tries = 0, at = 0, key } = rec.opening ?? {};
		const waits = (code, more) => ({ opening: { waits: code, tries, ...more } });
		if (rec.phrasePending || !rec.primary || !ends.every(home)) return {};
		// Money that came back from a channel goes into another one only when somebody wants that.
		if (rows.length !== after) return waits('ENDED');
		const { called } = asset;
		const unheard = !!called && called.key === key && called.proc === rt.proc && !called.answered;
		if (tries >= OPENINGS && !unheard) return waits('FAILED');
		if (sum(coins) < DEPOSIT.minSats) return {};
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
		const rate = await this.assets.coins.feerate(rec, rt);
		if (!rate) return waits('NO_FEE');

		if (heldInVain(rec, now).length) return waits('AGAIN');
		const free = coins.filter(({ frozen }) => !frozen);
		if (sum(free) < DEPOSIT.minSats) return {};
		const { ok, result: quote } = await this._call(rec, 'POST', '/channel/funding-quote', { peerPubkey: pubkey, satsPerVbyte: rate });
		if (!ok || quote.method !== 'v2') return waits('PRIMARY_SILENT');
		const { feeSats, feeratePerKw } = quote;
		const sure = free.filter(({ height }) => height > 0);
		const most = (some) => Math.min(MAX_CHANNEL_SATS, sum(some) - feeSats - DEPOSIT.keptSats);
		// The engine takes the confirmed coins first, and so none that may still go away.
		const ready = sum(sure) >= DEPOSIT.minSats;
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
			return this._open(rec, rt, pubkey);
		} };
	}

	async _open(rec, rt, pubkey) {
		const { key, amountSats, feeratePerKw } = rec.opening;
		const called = { key, proc: rt.proc, answered: false };
		rt.asset.called = called;
		this._log(rec, 'opening a channel');
		const { ok, error } = await this._call(rec, 'POST', '/channel/open-v2', {
			pubkey, amountSats, finalTaproot: true, fundingFeeratePerkw: feeratePerKw, commitmentFeeratePerkw: feeratePerKw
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
	 * the coins that it holds for it. The next one lets them go only when it
	 * opens another channel.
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
			const { act, waits, ...more } = this._closing(now, channel, rate);
			const holds = waits === 'PRIMARY' || waits === 'CLOSING';
			const alone = this._stuck(rt, !rate && (holds || waits === 'NO_FEE') ? null : holds);
			if (alone && !rate) return { waits: 'NO_FEE' };
			const { heldSats, count } = whole(now, channel);
			return { act, waits, ...more, ...(alone && { force: forced(rec, heldSats, count, rate) }) };
		}
		this._stuck(rt, false);
		if (ends.some(({ end }) => !end)) return { waits: 'UNKNOWN' };
		if (!ends.every(home)) return { waits: channel.step === 'forced' ? 'FORCED' : 'CLOSED' };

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
		if (sum(sure) < LEFTOVER_SATS) return { waits: 'NOT_WORTH', act: done };
		if (!rate) return { waits: 'NO_FEE' };
		const result = arrives(sum(sure), sendFee(sure.length, rate));
		if (result.aboutSats < rec.leaving.leastSats) {
			// Of the channels that these coins came back from, what was in them counts.
			const brought = ({ end }) => sure.filter(({ txid }) => end.txids.includes(txid));
			const back = ends.filter((one) => brought(one).length);
			const heldSats = back.reduce((sats, one) => sats + one.row.localBalanceSats - sum(brought(one)), sum(sure));
			return { waits: 'LESS', why: back.some(endedAlone) ? 'FORCED' : whyLess(rec, heldSats), now: result };
		}
		if (result.aboutSats < LEFTOVER_SATS) return { waits: 'NOT_WORTH' };
		const act = this._due(asset, 'sign', SEND_AGAIN_MS, () => this._sendAll(rec, rt, rate));
		return { waits: asset.did.sign === Infinity ? 'REFUSED' : 'SENDING', act };
	}

	/** The way out of a channel that stands. */
	_closing(now, channel, rate) {
		const { rec, rt, away } = now;
		const { step, blocks, payments } = channel;
		if (step === 'asset' || step === 'trouble') return { waits: step.toUpperCase() };
		if (step === 'opening') return { waits: 'OPENING', act: away || hangs(rec, rt) ? () => this._giveUp(now) : undefined };
		if (step === 'confirming') return { waits: 'BLOCKS', blocks };
		if (step === 'waiting') return { waits: 'PRIMARY' };
		if (step === 'closing') return { waits: 'CLOSING' };
		if (payments) return { waits: 'PAYMENT' };
		if (!rate) return { waits: 'NO_FEE' };
		const { heldSats, count } = whole(now, channel);
		const result = arrives(heldSats, closeFee(rate) + sendFee(count, rate));
		if (result.aboutSats < rec.leaving.leastSats) return { waits: 'LESS', why: whyLess(rec, heldSats), now: result };
		return { waits: 'CLOSING', act: this._due(rt.asset, 'close', CLOSE_AGAIN_MS, () => this._close(now)) };
	}

	async _close({ rec, live: { channelId } }) {
		this._log(rec, 'closing the channel');
		const { ok, error } = await this._call(rec, 'POST', '/channel/close', { channelId });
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
	 * Whether the primary has stood in the way for so long that the channel may
	 * be ended without it. `holds` is false once it does not, and null while the
	 * trouble is on our side: that stops this clock and does not set it back. A
	 * new daemon begins it anew, as its primary has to come back first.
	 */
	_stuck({ asset, proc }, holds) {
		const { ms, at } = asset.stuck.proc === proc ? asset.stuck : { ms: 0, at: null };
		const passed = holds && at ? Math.min(Date.now() - at, LOOK_MS) : 0;
		asset.stuck = { proc, ms: holds === false ? 0 : ms + passed, at: holds ? Date.now() : null };
		return asset.stuck.ms >= FORCE_MS;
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
		if (old.some((row, i) => home({ end: found[i] }) && !home(known(row)))) await this.assets.coins._look(rec, rt);
		old.forEach(({ channelId }, i) => ends.set(channelId, { at: Date.now(), end: found[i] ?? null }));
	}

	async _ends(rec, rows) {
		const own = new Set((await this._ask(rec, 'GET', '/transactions')).map(({ txid }) => txid));
		return Promise.all(rows.map((row) => endOf((questions) => this._askChain(rec, questions), row, own)));
	}

	_askChain({ electrum }, questions) {
		return askChain(electrum, questions);
	}

	async _rows(rec, what) {
		const rows = await this._ask(rec, 'GET', '/channels').catch(() => null);
		if (!Array.isArray(rows)) throw unknown(what);
		return rows;
	}

	async _refuseUnlessEnded(rec, rows, what, blocks) {
		if (!rows.length) return;
		const ends = await this._ends(rec, rows).catch(() => { throw unknown(what); });
		for (const [i, { htlcCount }] of rows.entries()) {
			if (ends[i].depth < blocks)
				throw httpError(409, 'CHANNEL_CLOSING', `This wallet cannot be ${what} yet: the end of its channel needs more blocks.`);
			if (blocks >= SETTLED_BLOCKS && htlcCount && ends[i].depth < LATE_BLOCKS)
				throw httpError(409, 'PAYMENT_LATE', `This wallet cannot be ${what} yet: a payment was on its way when its channel ended, and can come back.`);
		}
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

/** The last channel that is over and whose money is not all in the wallet, or not known to be. */
function ending(ends) {
	const last = ends.findLast((one) => !home(one));
	if (!last) return null;
	const { row, end } = last;
	return { step: endedAlone(last) ? 'forced' : 'closed', sizeSats: row.capacitySats, oursSats: row.localBalanceSats, owedSats: end?.owedSats ?? null };
}

/** What will be in the wallet once its channel is over, and in how many coins. What the opening took is listed until the network has it. */
function whole({ live, ends, coins }, { step }) {
	const ours = new Set([live?.fundingTxid, ...ends.flatMap(({ end }) => end?.txids ?? [])]);
	const signed = live && step !== 'opening';
	const there = coins.filter(({ txid, height, frozen }) => (height > 0 || ours.has(txid)) && !(signed && frozen));
	const owedSats = ends.reduce((sats, { end }) => sats + (end?.owedSats ?? 0), 0);
	const inside = signed ? live.localBalanceSats : 0;
	return { heldSats: sum(there) + owedSats + inside, owedSats, count: there.length + 1 };
}

/** Something was paid since it was agreed to, or the fee is higher. */
const whyLess = ({ leaving }, heldSats) => (heldSats < leaving.heldSats - leaving.openSats ? 'SPENT' : 'FEE');

/** What arrives after an ending by our side alone, whose own fee was fixed at the opening. */
function forced({ opening }, heldSats, count, rate) {
	const fixed = Math.floor((COMMITMENT_WEIGHT * (opening?.feeratePerKw ?? 250 * rate)) / 1000) + 2 * ANCHOR_SATS;
	return arrives(heldSats - fixed, claimFee(rate) + sendFee(count, rate));
}

module.exports = { AssetChannel };
