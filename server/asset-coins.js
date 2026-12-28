'use strict';

/**
 * The coins of an asset wallet that has no channel: an address for a deposit,
 * what has arrived, and all of it sent away again.
 *
 * The engine signs a sending once, keeps it, and sends that same transaction
 * however often it is asked. It tells of one by the name it was asked under and
 * lists none, so the name is in the wallet's record before the engine hears it.
 */
const crypto = require('node:crypto');
const { httpError } = require('./asset-maker');

// The least that a channel is worth its fees for, and the most that one can hold with the coin that stays beside it.
const DEPOSIT = { minSats: 100000, maxSats: 1025000 };
// A fee is not judged by an estimate that is older than this.
const REVIEW_MS = 600000;
const OFFER_MS = 600000;
const SYNC_MS = 120000;
// The engine's words for a sending. One in any other state was never signed, or was taken back.
const STATUS = { prepared: 'review', submitted: 'waiting', confirmed: 'confirmed' };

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

	/** Signs one transaction of all confirmed coins, and sends nothing. */
	review(id, address) {
		return this._act(id, async (rec, rt) => {
			await this._refuseIfHeld(rec, rt);
			if (typeof address !== 'string' || !address || !(await this._ask(rec, 'POST', '/address/validate', { address })).valid)
				throw httpError(400, 'BAD_ADDRESS', `This is not a bitcoin address on ${rec.network}.`);
			await this._cancel(rec);
			await this._look(rec, rt);
			const coins = (await this._ask(rec, 'GET', '/utxos')).filter(({ height, frozen }) => height > 0 && !frozen);
			if (!coins.length) throw httpError(409, 'NO_COINS', 'This wallet has no confirmed coins to send.');
			const fees = await this._ask(rec, 'GET', '/fees/estimates').catch(() => null);
			if (!(fees?.normal > 0)) throw httpError(502, 'NO_FEE', 'The fee cannot be estimated now.');
			const requestId = crypto.randomUUID();
			this.assets._save(rec, { sending: requestId });
			const debitSats = sum(coins);
			const signed = await this._call(rec, 'POST', '/onchain/sweep/prepare', {
				requestId, address, debitSats, maxFeeSats: debitSats - 1, satsPerVbyte: fees.normal,
				inputOutpoints: coins.map(({ txid, vout }) => ({ txid, vout }))
			});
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
			await this._call(rec, 'POST', '/onchain/sweep/submit', { requestId });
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

	/** In its turn, so that what is read after a lost answer is what became of it. */
	_act(id, act) {
		let result;
		return this.assets._turn(id, async (rec, rt) => {
			if (!rt.asset.ready) throw httpError(503, 'NOT_READY', rt.asset.reason.message);
			result = await act(rec, rt);
		}, () => result);
	}

	/** Its daemon's answer, also when that is a refusal. */
	_call(rec, method, route, body, timeoutMs) {
		return this.assets.call(rec, method, route, timeoutMs, body).catch(() => {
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
			throw httpError(409, 'REVIEW_GONE', 'This was changed in another window. Look at it again.');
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

	/** Units travel in coins, and a sending of all coins would lose them. */
	async _refuseIfHeld(rec, rt) {
		await this.assets._refuseIfChannels(rec, rt, 'emptied');
		const { channel, othersClosing, onChain } = await this._ask(rec, 'GET', '/x/assets/state');
		if (!Array.isArray(onChain?.assets)) throw httpError(409, 'CHANNELS_UNKNOWN', 'This wallet cannot be emptied: what it holds cannot be read.');
		if (channel || othersClosing > 0 || onChain.assets.some(({ units }) => String(units) !== '0'))
			throw httpError(409, 'WALLET_HAS_CHANNELS', 'This wallet cannot be emptied like this: it holds more than bitcoin on chain.');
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

	/** A daemon that has not looked at the chain says that there is nothing, and one that no longer sees it says what was there. */
	async _coins(rec, rt) {
		const { asset } = rt;
		const { electrumConnected } = await this._ask(rec, 'GET', '/health');
		if (!electrumConnected) asset.looked = undefined;
		else if (asset.looked !== rt.proc) asset.looking ??= this._look(rec, rt).catch(() => {}).finally(() => { asset.looking = null; });
		if (asset.looked !== rt.proc) throw httpError(503, 'NOT_SYNCED', 'What this wallet holds is not known yet.');
		const sweep = await this._sweep(rec);
		// The coins of a sending are frozen, and listed until its transaction is seen.
		const gone = sweep?.status === 'submitted' || sweep?.status === 'confirmed';
		const coins = (await this._ask(rec, 'GET', '/utxos')).filter(({ frozen }) => !(gone && frozen));
		return {
			confirmedSats: sum(coins.filter(({ height }) => height > 0)),
			arrivingSats: sum(coins.filter(({ height }) => !(height > 0))),
			...DEPOSIT,
			sending: shown(sweep)
		};
	}
}

const sum = (coins) => coins.reduce((sats, { valueSats }) => sats + valueSats, 0);

/** What the page is told of a sending. */
function shown(sweep) {
	const status = STATUS[sweep?.status];
	if (!status) return null;
	const { requestId, address, amountSats, feeSats, txid, broadcastAccepted } = sweep;
	return { requestId, address, amountSats, feeSats, txid, status: status === 'waiting' && broadcastAccepted ? 'sent' : status };
}

module.exports = { AssetCoins };
