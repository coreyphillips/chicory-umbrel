'use strict';

/**
 * Run with: npm test (from server/).
 *
 * What a wallet does otherwise where its network has rules for one, in numbers.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { KEPT_SATS, deposit, openingRates, quotedRate, reserveOf } = require('./asset-rules');

const LIMITS = { leastSats: 100000, mostSats: 200000 };

/**
 * What a first switch gives, its fee included, as the asset module works it out (`mostGiven` in its
 * lightning-conversion-terms.ts): all but what stays here and the fee of a way back, which is a tenth of the rest at most.
 */
function gives(channelSats, commitmentRate, switchRate) {
	const fee = 3 * switchRate;
	const kept = Math.max(Math.floor(channelSats / 100), 546, 186 * Math.ceil(commitmentRate / 250)) + 3550 + 660 + Math.floor((1140 * commitmentRate) / 1000);
	const left = channelSats - reserveOf(channelSats) - 50 - kept - fee;
	return left > 0 ? Math.ceil(left - Math.min(fee, left / 10) + fee) : 0;
}

test('without rules a deposit is what it always was', () => {
	for (const none of [null, undefined]) {
		assert.deepEqual(deposit(none), { minSats: 100000, maxSats: 1025000, channelSats: 1000000 });
		assert.equal(quotedRate(none, 0.5), 0.5);
		assert.deepEqual(openingRates(none, 50000), { fundingFeeratePerkw: 50000, commitmentFeeratePerkw: 50000 });
	}
});

test('under the rules each deposit that fits gives a first switch that fits, also when fees double', () => {
	assert.deepEqual(deposit(LIMITS), { minSats: 153000, maxSats: 234000, channelSats: 209496 });
	const { minSats, maxSats, channelSats } = deposit(LIMITS);
	for (let sats = minSats; sats <= maxSats + 50000; sats += 500) for (const rate of [253, 500, 1250, 2500, 5000, 12500, 25000]) {
		const fee = Math.ceil((700 * rate) / 1000);
		if (fee > sats / 20) continue;
		const opened = Math.min(channelSats, sats - fee - KEPT_SATS);
		for (const later of [253, rate, 2 * rate]) {
			const given = gives(opened, openingRates(LIMITS, rate).commitmentFeeratePerkw, later);
			assert.ok(given >= LIMITS.leastSats && given <= LIMITS.mostSats, `${sats} at ${rate} and ${later} gives ${given}`);
		}
	}
	assert.equal(gives(channelSats, 253, 253), LIMITS.mostSats);
	assert.equal(gives(channelSats + 1, 253, 253), LIMITS.mostSats + 1);
});

test('other limits have deposits of their own', () => {
	const { minSats, maxSats, channelSats } = deposit({ leastSats: 100000, mostSats: 1000000 });
	assert.equal(minSats, 153000);
	assert.ok(channelSats > 1000000 && maxSats > channelSats);
});

test('the rates of an opening are ones that the engine takes', () => {
	assert.deepEqual([0.5, 1, 2, 900].map((rate) => Math.ceil(quotedRate(LIMITS, rate) * 250)), [253, 253, 500, 225000]);
	assert.deepEqual(openingRates(LIMITS, 253), { fundingFeeratePerkw: 253, commitmentFeeratePerkw: 253 });
	assert.deepEqual(openingRates(LIMITS, 2501), { fundingFeeratePerkw: 2501, commitmentFeeratePerkw: 2500 });
});
