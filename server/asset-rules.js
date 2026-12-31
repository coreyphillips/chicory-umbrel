'use strict';

/**
 * What an asset wallet does otherwise where its network has rules for one: on
 * mainnet, and on a regtest node that was started with the same ones. Its
 * module says so with `limits` in GET /x/assets/info, the least and the most of
 * one switch into an asset. Where there are none, nothing here differs from
 * what the wallet always did.
 */

// The coin that stays beside a channel, for later fees.
const KEPT_SATS = 25000;
// The least that a channel is worth its fees for, and the most that one can hold with that coin beside it.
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

module.exports = { FEE_PART, KEPT_SATS, RESERVE_MARGIN_SATS, deposit, openingRates, quotedRate, reserveOf };
