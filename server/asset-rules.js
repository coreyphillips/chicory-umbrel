'use strict';

/**
 * What an asset wallet does otherwise where its network has rules for one: on
 * mainnet, and on a regtest node that was started with the same ones. Its
 * module says so with `limits` in GET /x/assets/info, the least and the most of
 * one switch into an asset. Where there are none, nothing here differs from
 * what the wallet always did.
 *
 * Under these rules the wallet pays more for the end of a channel when a block
 * asks for it, from its other coins, and says what such an end waits for.
 */

// The coin that stays beside a channel, for later fees.
const KEPT_SATS = 25000;
// The least that a channel is worth its fees for, and the most that this app puts into one, with that coin beside it. The
// engine opens larger ones, also under the rules.
const DEPOSIT = { minSats: 100000, maxSats: 1025000, channelSats: 1000000 };
// An opening may cost a twentieth of the coins.
const FEE_PART = 20;

// The primary's part of a channel that can hold an asset, and what is sent beyond it.
const MIN_RESERVE_SATS = 546;
const RESERVE_MARGIN_SATS = 50;
const reserveOf = (sizeSats) => Math.max(Math.ceil(sizeSats / 100), MIN_RESERVE_SATS);

// What the engine takes for an opening under the rules, in sats for 1,000 units of weight: at least what is relayed, and
// for the channel's own transaction no more than 10 sat/vB, since a second one pays for it when it needs more
// (`finalOpeningFeerates` in the engine's final-feerates.ts). It refuses an opening that names any other.
const LEAST_PER_KW = 253;
const MOST_PER_KW = 2500;
const PER_KW = 250;

// What a first switch leaves with this side, as the module works it out: room for ten payments and the two anchors, the
// fee of the channel's own transaction, and what each side keeps, a hundredth of the channel or what that transaction
// needs of it at the highest rate.
const ROOM_SATS = 3550 + 660;
const OWN_FEE = { lowest: 288, highest: 2850 };
const HIGHEST_KEPT_SATS = 1860;
// The lowest fees of a switch and of an opening from one coin.
const SWITCH_SATS = 759;
const OPEN_SATS = 178;

// What claims our part of a channel that one side has ended. Without the rules the engine pays more than the estimate for it.
const CLAIM_VBYTES = 130;
const CLAIM_RATE = 1.5;
const MIN_CLAIM_RATE = 10;
// The most that the wallet adds to the fee of an end (docs/CLOSING-ON-CHAIN.md of the engine, "What it may cost"): a tenth of
// what comes back, and beside an asset one sum for the end and its claims, with more for each payment that is on its way.
const RAISE_PART = 10;
const RAISE_SATS = { asset: 25000, payment: 15000 };
// What a coin has to pay for a first raise at each sat/vB, more for each such payment, and the rate that is counted at least.
const HELP_SATS = { end: 660, payment: 65 };
const HELP_RATE = 7;

// The engine's words for what an end waits for beside its blocks, in the module's codes. All others ask nothing of anybody.
const WAITS = { coin: 'EXIT_COIN_SHORT', server: 'CHAIN_NO_ANSWER', fee: 'EXIT_FEES_HIGH', package: 'EXIT_FEES_HIGH' };
// So long the server may take to show a transaction: for one that it refuses the engine has the same word. The module waits as long.
const SHOWN_MS = 600000;

/**
 * The deposits that fit, and the largest channel. A first switch gives what this side has but for what it leaves there
 * and the fee. A tenth of what is given may be fee, and counts in. So the least channel is still enough when that whole
 * tenth is fee, and the largest one is not too much when every fee is at its lowest.
 */
function deposit(limits) {
	if (!limits) return DEPOSIT;
	const ours = (sizeSats) => sizeSats - reserveOf(sizeSats) - RESERVE_MARGIN_SATS;
	const enough = Math.ceil((limits.leastSats * 11) / 10) + ROOM_SATS + OWN_FEE.highest;
	let leastSats = enough;
	while (ours(leastSats) - Math.max(Math.floor(leastSats / 100), HIGHEST_KEPT_SATS) < enough) leastSats++;
	const most = limits.mostSats + ROOM_SATS + OWN_FEE.lowest + SWITCH_SATS;
	let channelSats = limits.mostSats;
	while (ours(channelSats + 1) - Math.floor((channelSats + 1) / 100) <= most) channelSats++;
	channelSats = Math.min(channelSats, DEPOSIT.channelSats);
	return {
		minSats: Math.ceil(((leastSats + KEPT_SATS) * FEE_PART) / (FEE_PART - 1) / 1000) * 1000,
		maxSats: Math.floor((channelSats + KEPT_SATS + OPEN_SATS) / 1000) * 1000,
		channelSats
	};
}

/** The rate in sat/vB that the engine is asked to work out an opening for. At 1 it says one that it does not take. */
const quotedRate = (limits, rate) => (limits ? Math.max(LEAST_PER_KW / PER_KW, rate) : rate);

/** The two rates that an opening names, of the one that was worked out for it. */
const openingRates = (limits, feeratePerKw) =>
	({ fundingFeeratePerkw: feeratePerKw, commitmentFeeratePerkw: limits ? Math.min(MOST_PER_KW, feeratePerKw) : feeratePerKw });

/** What it costs to claim our part of an end by one side. */
const claimFee = (limits, rate) => Math.ceil(CLAIM_VBYTES * (limits ? rate : Math.max(MIN_CLAIM_RATE, CLAIM_RATE * rate)));

/** The most that the wallet adds to the fee of an end, of `sats` that come back, or beside an asset. */
const mostRaise = (limits, { asset, payments, sats }) =>
	(!limits ? 0 : asset ? RAISE_SATS.asset + RAISE_SATS.payment * payments : Math.ceil(sats / RAISE_PART));

/** About how much a coin has to have, for an end that lacks one. */
const helpSats = ({ htlcCount: payments = 0 }, rate) => Math.ceil(((HELP_SATS.end + HELP_SATS.payment * payments) * Math.max(HELP_RATE, rate ?? 0)) / 1000) * 1000;

const outputWaits = ({ closeStatus }, word) => !!closeStatus?.outputs?.some(({ waitsFor }) => waitsFor === word);
/** Whether something of a channel that is over can only be claimed with a coin of the wallet. */
const wantsCoin = (row) => outputWaits(row, 'coin');

/**
 * What a channel that closes waits for beside blocks, and for how long by now. The module says it of one that held an asset, and
 * since when only once its next pass has written that down. Of any other the engine does: first of the transaction that ends it,
 * and then of what claims our part, which it gives no time for. `seenMs` is how long this app has seen such a word.
 */
function waitOf(row, close, seenMs) {
	const { channelId, exit } = row;
	if (close?.channelId === channelId && close.reason) return { code: close.reason, sinceMs: close.since ? close.now - close.since : 0 };
	const word = exit?.waitsFor ?? ['coin', 'server', 'fee'].find((one) => outputWaits(row, one));
	if (!WAITS[word]) return null;
	const sinceMs = exit ? Date.now() - exit.since : seenMs(channelId + word);
	return word === 'server' && sinceMs < SHOWN_MS ? null : { code: WAITS[word], sinceMs };
}

module.exports = {
	FEE_PART, KEPT_SATS, RESERVE_MARGIN_SATS, claimFee, deposit, helpSats, mostRaise, openingRates, quotedRate, reserveOf, waitOf, wantsCoin
};
