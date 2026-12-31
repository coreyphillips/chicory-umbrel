'use strict';

/**
 * How a channel ended, as the wallet's own Bitcoin server shows it. The engine
 * lists such a channel for ever and an older one never says that it is settled,
 * so the app looks for the transaction that spent it, and for our part of it in
 * the wallet.
 *
 * Only what the server shows now counts: a spend that it takes back is none.
 */
const crypto = require('node:crypto');
const { Transaction } = require('bitcoinjs-lib');
const { electrumRequests } = require('./electrum-probe');

const ANSWER_MS = 5000;
const ANCHOR_SATS = 330;
// Less than this is not worth the fee to move it, and nobody waits for it.
const LEFTOVER_SATS = 1000;
// So long after an end in the middle of a switch nobody waits any more for a word on what came back.
const GIVE_UP_BLOCKS = 1008;

/** The answers to several questions in their order. Rejects when one is missing. */
async function askChain(electrum, questions) {
	const requests = questions.map(([method, ...params], id) => ({ id, method, params }));
	const { replies } = await electrumRequests(electrum, requests, { timeoutMs: ANSWER_MS });
	return requests.map(({ id, method }) => {
		if (!replies[id] || replies[id].error) throw new Error('No answer to ' + method);
		return replies[id].result;
	});
}

function parse(hex, txid) {
	const tx = Transaction.fromHex(hex);
	if (tx.getId() !== txid) throw new Error('Another transaction than ' + txid);
	return tx;
}

/** One side's own ending carries its number in these two fields. What both sign at a closing never does. */
const byOneSide = ({ locktime, ins: [{ sequence }] }) => locktime >>> 24 === 0x20 && sequence >>> 24 === 0x80;

/**
 * Whether the engine sees that a channel ended which went further than this disk, and cannot tell what of it is ours. With
 * units on our side their proof is in the script of our part, so without newer data it finds neither them nor the bitcoin
 * that lies under them.
 */
const untold = ({ localDataLoss, closeStatus }) => !!localDataLoss && !!closeStatus && !closeStatus.outputs;

const scriptHash = (script) => crypto.createHash('sha256').update(script).digest().reverse().toString('hex');
const spends = (tx, txid, index) =>
	tx.ins.some((input) => input.index === index && Buffer.from(input.hash).reverse().toString('hex') === txid);

/** Which of these transactions spend what one of these channels had its money in. */
async function closersOf(ask, txids, channels) {
	const found = await ask(txids.map((txid) => ['blockchain.transaction.get', txid, false]));
	return txids.filter((txid, i) => {
		const tx = parse(found[i], txid);
		return channels.some(({ fundingTxid, fundingOutputIndex }) => spends(tx, fundingTxid, fundingOutputIndex));
	});
}

/**
 * `row` is the engine's row of a channel that is over, `own` the IDs of the
 * wallet's transactions. `depth` counts the blocks on all of the end, and is 0
 * until our part is in the wallet. `owedSats` is what the wallet does not see
 * yet, and `txids` what brings the rest. `alone` is that one side ended it,
 * and null while nothing has. `height` is that of the block with it, for the
 * order of several, which the engine lists by their IDs.
 *
 * `units` is that an asset came back. Only the asset module sees that it is
 * all there: `settled` is that it waits for nothing more, and `lies` that units
 * are on the chain. When the switch that was under way has `turned` the channel,
 * the engine's figures are of what was in it before. `unsure` is an end of which
 * nobody could tell for a week.
 *
 * Of a channel whose units are all spent only bitcoin comes back, as of any
 * other one. A module that says so of it makes `auxiliary` false. Once it does
 * not name the channel any more, and an older one never does, it waits for
 * nothing, and no units are on the chain.
 *
 * Where a channel went further than this disk, which `localDataLoss` says, the
 * engine's figures are 0 and mean that nobody knows them. So what comes back is
 * known only once it is here, and it is one output: without newer data the
 * wallet can claim no payment that came since. An end that is `untold` brings
 * nothing by itself, and nobody waits for it.
 */
async function endOf(ask, row, own, { settled = true, lies = false } = {}) {
	const { fundingTxid, fundingOutputIndex, localBalanceSats, conversion, localDataLoss = false, closeStatus } = row;
	const auxiliary = !!row.auxiliary && !localDataLoss;
	const lost = localDataLoss && closeStatus?.over !== true;
	const [{ height: tip }, hex] = await ask([['blockchain.headers.subscribe'], ['blockchain.transaction.get', fundingTxid, false]]);
	const depthOf = ({ height }) => (height > 0 && height <= tip ? tip - height + 1 : 0);

	/** The transaction that spends this output, if there is one. */
	async function spender(txid, tx, index) {
		const [history] = await ask([['blockchain.scripthash.get_history', scriptHash(tx.outs[index].script)]]);
		const others = history.filter(({ tx_hash }) => tx_hash !== txid);
		if (!others.length) return null;
		const found = await ask(others.map(({ tx_hash }) => ['blockchain.transaction.get', tx_hash, false]));
		for (const [i, { tx_hash, height }] of others.entries()) {
			const by = parse(found[i], tx_hash);
			if (spends(by, txid, index)) return { txid: tx_hash, tx: by, height };
		}
		return null;
	}

	const funding = parse(hex, fundingTxid);
	let end = await spender(fundingTxid, funding, fundingOutputIndex);
	const candidate = conversion?.candidateTxid === fundingTxid ? undefined : conversion?.candidateTxid;
	const turned = !!end && end.txid === candidate;
	if (turned) {
		const { txid, tx } = end;
		const ends = [];
		for (const index of tx.outs.keys()) ends.push(await spender(txid, tx, index));
		end = ends.find((one) => one && byOneSide(one.tx));
	}
	if (!end) {
		const owedSats = turned || auxiliary || lost ? null : localBalanceSats;
		return { alone: null, depth: 0, owedSats, txids: [], units: candidate && !localDataLoss ? null : auxiliary, turned, unsure: false };
	}
	const alone = byOneSide(end.tx);
	const told = { alone, units: turned && !localDataLoss ? conversion.direction === 'to-asset' : auxiliary, turned, height: end.height };
	/** What only others can say is waited for, but not for ever. */
	const unless = (sure, owedSats, came) => {
		const depth = Math.min(...came.map(depthOf));
		const unsure = !sure && (untold(row) || depth >= GIVE_UP_BLOCKS);
		return { ...told, depth: sure || unsure ? depth : 0, owedSats: sure || unsure ? 0 : owedSats, txids: came.map(({ txid }) => txid), unsure };
	};
	if (!alone && settled && lies === false) told.units = false;
	if (told.units && !(alone && settled)) return unless(settled, null, [end]);
	if (!alone) {
		if (lost) return unless(own.has(end.txid), null, [end]);
		const here = own.has(end.txid) || localBalanceSats < LEFTOVER_SATS;
		return { ...told, depth: here ? depthOf(end) : 0, owedSats: here ? 0 : localBalanceSats, txids: [end.txid], unsure: false };
	}
	// Ended by one side alone, our part is less by the fee and the two small outputs
	// beside it, and comes in a transaction of its own, a day later or more.
	const values = end.tx.outs.map(({ value }) => value);
	const fee = funding.outs[fundingOutputIndex].value - values.reduce((sum, value) => sum + value, 0);
	const partSats = turned || lost ? Infinity : localBalanceSats - fee - ANCHOR_SATS * values.filter((value) => value === ANCHOR_SATS).length;
	const off = ({ value }) => Math.abs(value - partSats);
	const fits = (part) => partSats >= LEFTOVER_SATS && off(part) < LEFTOVER_SATS;
	const parts = [];
	for (const [index, value] of values.entries()) if (value >= LEFTOVER_SATS) parts.push({ value, by: await spender(end.txid, end.tx, index) });
	if (told.units) {
		// The wallet does not list what brings units home. The module had nothing to wait for if our part still lies there, or the wallet has it.
		const bitcoin = parts.some((part) => fits(part) && (!part.by || own.has(part.by.txid)));
		told.units = bitcoin ? false : lies;
		if (!bitcoin) return unless(true, null, [end]);
	}
	const taken = parts.filter(({ by }) => by && own.has(by.txid)).sort((a, b) => off(a) - off(b));
	// A payment that was on its way comes back beside our part. While an output of just our size lies there, that one is still to come.
	const locked = !taken.some(fits) && parts.some((part) => !part.by && fits(part));
	let owedSats = partSats;
	const came = [end];
	for (const { value, by } of locked ? [] : taken) {
		if (owedSats < LEFTOVER_SATS) break;
		owedSats -= value;
		came.push(by);
	}
	// Nothing says how much a switch had brought to our side, but no payment was on its way then, and so our part is one output.
	if (turned || lost) return unless(came.length > 1, null, came);
	const all = owedSats < LEFTOVER_SATS;
	if (candidate) return unless(all, owedSats, came);
	return { ...told, depth: all ? Math.min(...came.map(depthOf)) : 0, owedSats: all ? 0 : owedSats, txids: came.map(({ txid }) => txid), unsure: false };
}

module.exports = { ANCHOR_SATS, LEFTOVER_SATS, askChain, closersOf, endOf, untold };
