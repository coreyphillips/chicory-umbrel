'use strict';

/**
 * Run with: npm test (from server/).
 *
 * What a wallet does otherwise where its network has rules for one, in numbers.
 */
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const { KEPT_SATS, claimFee, deposit, helpSats, mostRaise, openingRates, quotedRate, reserveOf, waitOf, wantsCoin } = require('./asset-rules');

// The second are mainnet's, for which this app opens too small a channel to reach the most.
const LIMITS = { leastSats: 100000, mostSats: 200000 };
const MAINNET = { leastSats: 100000, mostSats: 1000000 };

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
	assert.deepEqual(deposit(MAINNET), { minSats: 153000, maxSats: 1025000, channelSats: 1000000 });
	for (const limits of [LIMITS, MAINNET]) {
		const { minSats, maxSats, channelSats } = deposit(limits);
		for (let sats = minSats; sats <= maxSats + 50000; sats += 500) for (const rate of [253, 500, 1250, 2500, 5000, 12500, 25000]) {
			const fee = Math.ceil((700 * rate) / 1000);
			if (fee > sats / 20) continue;
			const opened = Math.min(channelSats, sats - fee - KEPT_SATS);
			for (const later of [253, rate, 2 * rate]) {
				const given = gives(opened, openingRates(limits, rate).commitmentFeeratePerkw, later);
				assert.ok(given >= limits.leastSats && given <= limits.mostSats, `${sats} at ${rate} and ${later} gives ${given}`);
			}
		}
	}
	const { channelSats } = deposit(LIMITS);
	assert.equal(gives(channelSats, 253, 253), LIMITS.mostSats);
	assert.equal(gives(channelSats + 1, 253, 253), LIMITS.mostSats + 1);
});

test('other limits have deposits of their own, and no channel holds more than one without rules', () => {
	const { minSats, maxSats, channelSats } = deposit({ leastSats: 100000, mostSats: 900000 });
	assert.deepEqual([minSats, maxSats, gives(channelSats, 253, 253), gives(channelSats + 1, 253, 253)], [153000, 948000, 900000, 900001]);
	assert.deepEqual(deposit({ leastSats: 100000, mostSats: 5000000 }), deposit(MAINNET));
});

test('an end costs what the engine pays for it, and under the rules what it may add for a block', () => {
	assert.deepEqual([1, 20, 100].map((rate) => claimFee(null, rate)), [1300, 3900, 19500]);
	assert.deepEqual([1, 20, 100].map((rate) => claimFee(LIMITS, rate)), [130, 2600, 13000]);
	for (const [limits, asset, payments, sats, raise] of [
		[null, false, 2, 1e6, 0], [undefined, true, 2, 1e6, 0],
		[LIMITS, false, 0, 150000, 15000], [LIMITS, false, 3, 150001, 15001],
		[LIMITS, true, 0, 150000, 25000], [LIMITS, true, 2, 150000, 55000]
	]) assert.equal(mostRaise(limits, { asset, payments, sats }), raise, JSON.stringify([asset, payments, sats]));
	for (const [rate, htlcCount, sats] of [[null, 0, 5000], [1, undefined, 5000], [7, 0, 5000], [8, 0, 6000], [20, 0, 14000], [7, 2, 6000], [20, 5, 20000]])
		assert.equal(helpSats({ htlcCount }, rate), sats, `${htlcCount} payments at ${rate}`);
});

test('what an end waits for is what the module says of it, and else what the engine does', (t) => {
	mock.timers.enable({ apis: ['Date'], now: 1e12 });
	t.after(() => mock.timers.reset());
	const LONG = 600000;
	const none = () => assert.fail('it is said since when');
	const exit = (waitsFor, ms = 5) => ({ channelId: 'c1', exit: { waitsFor, since: Date.now() - ms } });
	const outputs = (...words) => ({ channelId: 'c1', closeStatus: { over: false, outputs: words.map((waitsFor) => ({ kind: 'balance', waitsFor })) } });

	for (const [word, code] of [['coin', 'EXIT_COIN_SHORT'], ['fee', 'EXIT_FEES_HIGH'], ['package', 'EXIT_FEES_HIGH']])
		assert.deepEqual(waitOf(exit(word), null, none), { code, sinceMs: 5 }, word);
	// Each end begins with this word, before the server has shown its transaction.
	assert.equal(waitOf(exit('server', LONG - 1), null, none), null);
	assert.deepEqual(waitOf(exit('server', LONG), null, none), { code: 'CHAIN_NO_ANSWER', sinceMs: LONG });
	for (const word of ['block', 'peer', 'a-new-one', undefined]) assert.equal(waitOf(exit(word, LONG), null, none), null, String(word));

	// Of what claims our part it says no time, and what somebody can do something for goes first.
	const seen = [];
	const since = (ms) => (what) => { seen.push(what); return ms; };
	assert.deepEqual(waitOf(outputs('time', 'fee', 'server', 'coin'), null, since(7)), { code: 'EXIT_COIN_SHORT', sinceMs: 7 });
	assert.deepEqual(waitOf(outputs('depth', 'fee'), null, since(7)), { code: 'EXIT_FEES_HIGH', sinceMs: 7 });
	assert.equal(waitOf(outputs('server'), null, since(LONG - 1)), null);
	assert.deepEqual(waitOf(outputs('server'), null, since(LONG)), { code: 'CHAIN_NO_ANSWER', sinceMs: LONG });
	assert.deepEqual(seen, ['c1coin', 'c1fee', 'c1server', 'c1server']);
	for (const row of [outputs('time', 'block', 'depth', 'preimage', 'host', undefined), outputs(), { channelId: 'c1' }, { channelId: 'c1', closeStatus: { over: true } }])
		assert.equal(waitOf(row, null, none), null, JSON.stringify(row));
	assert.deepEqual([outputs('time', 'coin'), outputs('fee'), exit('coin'), {}].map(wantsCoin), [true, false, false, false]);

	// The module knows more of a channel that held an asset, and nothing of any other.
	const close = { channelId: 'c1', reason: 'PEER_UNREACHABLE', since: 1000, now: 9000 };
	assert.deepEqual(waitOf(exit('fee'), close, none), { code: 'PEER_UNREACHABLE', sinceMs: 8000 });
	assert.deepEqual(waitOf({ channelId: 'c1' }, close, none), { code: 'PEER_UNREACHABLE', sinceMs: 8000 });
	assert.deepEqual(waitOf({ channelId: 'c1' }, { ...close, since: null }, none), { code: 'PEER_UNREACHABLE', sinceMs: 0 }, 'it has not said since when yet');
	for (const other of [{ ...close, reason: null, since: null }, { ...close, channelId: 'c2' }])
		assert.equal(waitOf(exit('fee'), other, none).code, 'EXIT_FEES_HIGH', JSON.stringify(other));
});

test('the rates of an opening are ones that the engine takes', () => {
	assert.deepEqual([0.5, 1, 2, 900].map((rate) => Math.ceil(quotedRate(LIMITS, rate) * 250)), [253, 253, 500, 225000]);
	assert.deepEqual(openingRates(LIMITS, 253), { fundingFeeratePerkw: 253, commitmentFeeratePerkw: 253 });
	assert.deepEqual(openingRates(LIMITS, 2501), { fundingFeeratePerkw: 2501, commitmentFeeratePerkw: 2500 });
});
