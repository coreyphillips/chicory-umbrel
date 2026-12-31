'use strict';

/**
 * The coins of an asset wallet: an address for a deposit, what has arrived, and
 * all of it sent away again. Its channel is in asset-channel.js.
 *
 * The engine signs a sending once, keeps it, and sends that same transaction
 * however often it is asked. It tells of one by the name it was asked under and
 * lists none, so the name is in the wallet's record before the engine hears it.
 */
const crypto = require('node:crypto');
const { httpError } = require('./asset-maker');

// The least that a channel is worth its fees for, the most that one can hold with the coin that stays beside it,
// and that coin, which is for later fees.
const DEPOSIT = { minSats: 100000, maxSats: 1025000, keptSats: 25000 };
// A fee is not judged by an estimate that is older than this.
const REVIEW_MS = 600000;
// Without an estimate the engine answers the last one it had, or one that it was built with, half an hour old.
const ESTIMATE_MS = 1800000;
const RATE_MS = 60000;
const MOST_SATS_PER_VBYTE = 400;
const OFFER_MS = 600000;
const SYNC_MS = 120000;
// The engine's words for a sending. One in any other state was never signed, or was taken back.
const STATUS = { prepared: 'review', submitted: 'waiting', confirmed: 'confirmed' };

const pointOf = ({ txid, vout }) => `${txid}:${vout}`;

/**
 * The coins that can be sent. Beside a channel the smallest that make up what
 * stays for later fees are not among them. What the engine holds for something
 * of its own stays anyway, and counts for that.
 */
function free(coins, beside) {
	let mayGoSats = beside ? sum(coins) - DEPOSIT.keptSats : Infinity;
	return [...coins].sort((a, b) => b.valueSats - a.valueSats).filter(({ frozen, valueSats }) => {
		const goes = !frozen && valueSats <= mayGoSats;
		if (goes) mayGoSats -= valueSats;
		return goes;
	});
}

/** What the engine holds of these, where they could be sent without that. */
function held(coins, beside) {
	const could = free(coins.map((coin) => ({ ...coin, frozen: false })), beside);
	return sum(could) > sum(free(coins, beside)) ? sum(coins.filter(({ frozen }) => frozen)) : 0;
}

class AssetCoins {
	constructor(assets) {
		this.assets = assets;
	}

	read(id) {
		return this._act(id, (rec, rt) => this._coins(rec, rt));
	}

	/** The same one until it is paid. */
	depositAddress(id) {
		return this._act(id, async (rec) => {
			if (rec.phrasePending) throw httpError(409, 'WORDS_FIRST', 'Write down the recovery phrase of this wallet first.');
			if (!rec.primary) throw httpError(409, 'PRIMARY_FIRST', 'Name the primary node of this wallet first.');
			const { address } = await this._ask(rec, 'POST', '/address/new');
			return { address };
		});
	}

	/** Signs one transaction of all confirmed coins but what a channel keeps, and sends nothing. */
	review(id, address) {
		return this._act(id, async (rec, rt) => {
			if (rec.leaving?.agreed) throw httpError(409, 'ALREADY_LEAVING', 'The money is already being taken out.');
			const beside = await this._beside(rec);
			await this._refuseBadAddress(rec, address);
			await this._cancel(rec);
			const satsPerVbyte = await this.feerate(rec, rt, true);
			if (!satsPerVbyte) throw httpError(502, 'NO_FEE', 'The fee cannot be estimated now.');
			const signed = await this._sign(rec, rt, { address, leastSats: 1, satsPerVbyte, beside });
			if (!signed.ok) await this._refused(rec);
			return this._left(rec, rt);
		});
	}

	send(id, requestId) {
		return this._act(id, async (rec, rt) => {
			const { status, createdAt } = await this._reviewed(rec, requestId);
			if (status === 'prepared' && Date.now() - createdAt > REVIEW_MS) {
				await this._cancel(rec);
				throw httpError(409, 'REVIEW_OLD', 'This is older than ten minutes. Look at the fee again.');
			}
			await this._submit(rec);
			// It may refuse after it has sent. Its record says which.
			if ((await this._sweep(rec))?.status === 'prepared') await this._refused(rec);
			return this._left(rec, rt);
		});
	}

	cancel(id, requestId) {
		return this._act(id, async (rec, rt) => {
			await this._reviewed(rec, requestId);
			await this._cancel(rec);
			return this._left(rec, rt);
		});
	}

	/** Offers what is in no block to the network again, which may not have taken it, or have forgotten it. */
	async keep(rec, { asset }) {
		const sweep = await this._sweep(rec);
		if (sweep?.status !== 'submitted' || (sweep.broadcastAccepted && Date.now() - asset.offeredAt < OFFER_MS)) return;
		asset.offeredAt = Date.now();
		await this._call(rec, 'POST', '/onchain/sweep/submit', { requestId: sweep.requestId });
	}

	/** Without this wallet nobody offers it again. */
	async refuseIfSending(rec) {
		if ((await this._sweep(rec))?.status === 'submitted')
			throw httpError(409, 'STILL_SENDING', 'This wallet cannot be removed until the coins it sent are confirmed.');
	}

	/** What a transaction pays for each vbyte now, within bounds. Null while nobody can say it. */
	async feerate(rec, { asset }, fresh = false) {
		if (fresh || Date.now() - asset.fee.at >= RATE_MS) {
			const { ok, result } = await this._call(rec, 'GET', '/fees/estimates').catch(() => ({ ok: false }));
			const known = ok && result.normal > 0 && Date.now() - result.timestamp <= ESTIMATE_MS;
			asset.fee = { at: Date.now(), rate: known ? Math.min(MOST_SATS_PER_VBYTE, Math.max(1, result.normal)) : null };
		}
		return asset.fee.rate;
	}

	/**
	 * Makes the one transaction of all confirmed coins but those that stay
	 * `beside` a channel. At least `leastSats` arrive of it. It is not sent yet.
	 * The one that ends `leaving` is noted there too.
	 */
	async _sign(rec, rt, { address, leastSats, satsPerVbyte, beside = false, leaving }) {
		await this._look(rec, rt);
		const confirmed = (await this._ask(rec, 'GET', '/utxos')).filter(({ height }) => height > 0);
		const coins = free(confirmed, beside);
		// Fewer than at the last look is a block that was taken back. The next look says what is there then.
		if (sum(coins) <= leastSats) {
			if (held(confirmed, beside)) throw httpError(409, 'COINS_HELD', 'This wallet holds its coins for something of a channel now.');
			throw httpError(409, 'NO_COINS', 'This wallet has no confirmed coins to send.');
		}
		const requestId = crypto.randomUUID();
		this.assets._save(rec, { sending: requestId, sends: coins.map(pointOf), ...(leaving && { leaving: { ...leaving, sending: requestId } }) });
		const debitSats = sum(coins);
		return this._call(rec, 'POST', '/onchain/sweep/prepare', {
			requestId, address, debitSats, maxFeeSats: debitSats - Math.max(leastSats, 1), satsPerVbyte,
			inputOutpoints: coins.map(({ txid, vout }) => ({ txid, vout }))
		});
	}

	_submit(rec) {
		return this._call(rec, 'POST', '/onchain/sweep/submit', { requestId: rec.sending });
	}

	/** In its turn, so that what is read after a lost answer is what became of it. */
	_act(id, act) {
		let result;
		return this.assets._turn(id, async (rec, rt) => {
			if (!rt.asset.ready) throw httpError(503, 'NOT_READY', rt.asset.reason.message);
			result = await act(rec, rt);
		}, () => result);
	}

	/** Its daemon's answer, also when that is a refusal. */
	_call(rec, method, route, body, timeoutMs, key) {
		return this.assets.call(rec, method, route, timeoutMs, body, key).catch(() => {
			throw httpError(502, 'NO_ANSWER', 'This wallet did not answer.');
		});
	}

	async _ask(rec, method, route, body, timeoutMs) {
		const { ok, result } = await this._call(rec, method, route, body, timeoutMs);
		if (!ok) throw httpError(502, 'NO_ANSWER', 'This wallet did not answer.');
		return result;
	}

	/** The last sending as the engine keeps it. */
	async _sweep(rec) {
		if (!rec.sending) return null;
		const { ok, result, error } = await this._call(rec, 'GET', '/onchain/sweep?requestId=' + rec.sending);
		if (!ok && error?.code !== 'NOT_FOUND') throw httpError(502, 'NO_ANSWER', 'This wallet did not answer.');
		return ok ? result : null;
	}

	async _reviewed(rec, requestId) {
		const sweep = await this._sweep(rec);
		if (!shown(sweep) || sweep.requestId !== requestId)
			throw httpError(409, 'REVIEW_GONE', 'This is too old, or was changed in another window. Look at it again.');
		return sweep;
	}

	/** Gives the coins back that were held for the last sending. */
	async _cancel(rec) {
		const { status = 'cancelled' } = (await this._sweep(rec)) ?? {};
		if (status === 'submitted') throw httpError(409, 'ALREADY_SENDING', 'The coins are already on their way.');
		if (status !== 'cancelled' && status !== 'confirmed') await this._ask(rec, 'POST', '/onchain/sweep/cancel', { requestId: rec.sending });
	}

	async _refused(rec) {
		await this._cancel(rec);
		throw httpError(409, 'SEND_REFUSED', 'The wallet could not make this transaction. Nothing was sent.');
	}

	async _refuseBadAddress(rec, address) {
		if (typeof address !== 'string' || !address || !(await this._ask(rec, 'POST', '/address/validate', { address })).valid)
			throw httpError(400, 'BAD_ADDRESS', `This is not a bitcoin address on ${rec.network}.`);
	}

	/** Whether a channel stands beside the coins. While one closes none can be sent: they pay for bringing home what was in it. */
	async _beside(rec) {
		const { stands, beside, sure } = await this.assets.channel.keeps(rec);
		const { channel, othersClosing, onChain } = await this._ask(rec, 'GET', '/x/assets/state');
		if (!Array.isArray(onChain?.assets)) throw httpError(409, 'CHANNELS_UNKNOWN', 'This wallet cannot be emptied: what it holds cannot be read.');
		if (!sure && ((channel && !stands) || othersClosing > 0))
			throw httpError(409, 'WALLET_HAS_CHANNELS', 'This wallet cannot be emptied while something of a channel is on its way back.');
		return beside;
	}

	async _look(rec, { asset, proc }) {
		await this._ask(rec, 'POST', '/wallet/refresh', undefined, SYNC_MS);
		asset.looked = proc;
	}

	/** What an act left. It is done by now, so what cannot be read here is an answer that is lost, and never a refusal. */
	_left(rec, rt) {
		return this._coins(rec, rt).catch(() => {
			throw httpError(502, 'NO_ANSWER', 'This wallet did not answer.');
		});
	}

	/**
	 * The coins, the last sending and the height that the daemon sees. One that
	 * has not looked at the chain says that there is nothing, and one that no
	 * longer sees it says what was there.
	 */
	async held(rec, rt) {
		const { asset } = rt;
		const { electrumConnected, blockHeight: tip } = await this._ask(rec, 'GET', '/health');
		if (!electrumConnected) asset.looked = undefined;
		if (asset.looked !== rt.proc) this.assets.channel._stuck(rt, null);
		if (!electrumConnected) throw httpError(503, 'SERVER_AWAY', 'The Bitcoin server of this wallet does not answer now.');
		if (asset.looked !== rt.proc) {
			asset.looking ??= this._look(rec, rt).catch(() => {}).finally(() => { asset.looking = null; });
			throw httpError(503, 'NOT_SYNCED', 'What this wallet holds is not known yet.');
		}
		const sweep = await this._sweep(rec);
		// The coins of a sending are listed until its transaction is seen.
		const gone = sweep?.status === 'submitted' || sweep?.status === 'confirmed' ? rec.sends ?? [] : [];
		const coins = (await this._ask(rec, 'GET', '/utxos')).filter((coin) => !gone.includes(pointOf(coin)));
		return { coins, sweep, tip };
	}

	/** All of one moment, with the channel. */
	async _coins(rec, rt) {
		const there = await this.held(rec, rt);
		const { now, act, ...told } = await this.assets.channel.look(rec, rt, there);
		const confirmed = there.coins.filter(({ height }) => height > 0);
		const by = this.assets.channel.holder(now, told.channel);
		// What an opening takes is held for it, whatever would stay beside the channel.
		const heldSats = held(confirmed, now.beside && by !== 'OPENING');
		return {
			confirmedSats: sum(confirmed),
			arrivingSats: sum(there.coins) - sum(confirmed),
			freeSats: sum(free(confirmed, now.beside)),
			// A sending holds its own, and says so itself.
			held: heldSats && !active(there.sweep) ? { sats: heldSats, by } : null,
			...DEPOSIT,
			sending: shown(there.sweep),
			...told
		};
	}
}

const sum = (coins) => coins.reduce((sats, { valueSats }) => sats + valueSats, 0);
const active = (sweep) => !!sweep && !['cancelled', 'confirmed'].includes(sweep.status);

/** What the page is told of a sending. */
function shown(sweep) {
	const status = STATUS[sweep?.status];
	if (!status) return null;
	const { requestId, address, amountSats, feeSats, txid, broadcastAccepted } = sweep;
	return { requestId, address, amountSats, feeSats, txid, status: status === 'waiting' && broadcastAccepted ? 'sent' : status };
}

module.exports = { AssetCoins, DEPOSIT, REVIEW_MS, active, pointOf, sum };
