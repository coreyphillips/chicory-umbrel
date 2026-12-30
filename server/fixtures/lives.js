'use strict';

/** Whole lives of an asset wallet on the bench, with an owner who presses what the page shows, and with everything that can go wrong. */
const assert = require('node:assert/strict');
const { TO, bench } = require('./bench');
const { coinsOn } = require('./stand-in-node');

const MINUTE = 60000;

/** Fails when anything was done twice. Called at each moment that somebody sees. */
function onlyOnce(own) {
	const { openings, payments } = own.disk();
	const live = openings.filter(({ state }) => !state);
	assert.ok(live.length <= 1, 'two channels');
	assert.ok(openings.length <= 1 + own.asked, 'a channel that nobody asked for');
	for (const { id } of openings) assert.ok(payments.filter(({ channel, status }) => channel === id && status !== 'FAILED').length <= 1, 'two reserves');
	assert.ok(own.chain.paidTo(TO).length <= 1, 'two last transactions');
}

/** The owner, who wants the money out as soon as `when` is so, reads the page, and presses what it shows. */
async function takeOut(own, when, { ms = MINUTE, blocks = 10, force = false, less = false } = {}) {
	let wants = false;
	let agreed = false;
	let least = null;
	for (let i = 1; i <= 500; i++) {
		await own.step(ms);
		const page = await own.page();
		onlyOnce(own);
		if (i % blocks === 0) own.chain.mine();
		if (page.error) continue;
		const { leaving, channel, sending } = page;
		wants ||= when(page);
		if (!wants) continue;
		if (agreed && !leaving) assert.equal(own.chain.paidTo(TO).length, 1, 'what was agreed to is forgotten');
		if (!leaving && (least !== null || sending?.status === 'confirmed')) return least ?? sending.amountSats;
		if (!leaving && channel) await own.review();
		else if (!leaving && sending?.status === 'review') await own.send(sending.requestId);
		else if (!leaving && !sending) await own.sendBack();
		else if (leaving?.status === 'review') agreed = !(await own.agree(leaving)).error;
		else if (leaving) {
			least = leaving.leastSats;
			if (force && leaving.force) await own.force(leaving.requestId, leaving.force);
			if (less && leaving.waits === 'LESS') await own.agree({ requestId: leaving.requestId, leastSats: leaving.now.leastSats });
		}
	}
	throw await own.vain();
}

/** Nothing is left behind, and at least what was agreed to has arrived. */
function emptied(own, least) {
	onlyOnce(own);
	const [arrived] = own.chain.paidTo(TO);
	assert.ok(arrived >= least, `${arrived} arrived of at least ${least}`);
	assert.deepEqual(coinsOn(own.chain), []);
	assert.deepEqual(own.disk().openings.filter(({ state }) => !state), []);
	assert.equal(own.record().leaving ?? null, null);
	return arrived;
}

/** Everything at most this often, in one state of the wallet, its daemon and the chain. */
const ALIKE = 4;

/** The same life again for everything that can go wrong at each different moment of it. Nothing goes wrong in what comes `first`. */
async function wherever(t, says, live, first = async () => {}) {
	const plain = bench(says);
	await first(plain);
	const from = plain.events.length;
	plain.tracing = true;
	await live(plain);
	const seen = new Map();
	let runs = 0;
	for (const [i, event] of plain.events.slice(from).entries()) {
		const moment = event.what + event.state;
		seen.set(moment, (seen.get(moment) ?? 0) + 1);
		if (seen.get(moment) > ALIKE) continue;
		for (const fault of plain.faultsOf(event)) {
			const own = bench(says);
			await first(own);
			own.faults.set(own.events.length + i + 1, fault);
			await live(own).catch((err) => {
				err.message = `${fault} at ${i + 1}, ${event.what} ${JSON.stringify(event.given)}: ${err.message}`;
				throw err;
			});
			runs++;
		}
	}
	t.diagnostic(`${runs} runs`);
}

/** Many things go wrong in one life, the same ones for the same seed. */
async function often(t, seeds, says, live) {
	for (let seed = 1; seed <= seeds; seed++) {
		const own = bench(says);
		let state = seed;
		const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
		own.faults = { get: (at) => {
			const roll = next();
			const pick = next();
			const all = own.faultsOf(own.events[at - 1]);
			return at < 1500 && roll < 0.03 ? all[Math.floor(pick * all.length)] : undefined;
		} };
		await live(own).catch((err) => {
			err.message = `seed ${seed}: ${err.message}`;
			throw err;
		});
	}
	t.diagnostic(`${seeds} runs`);
}

module.exports = { emptied, often, onlyOnce, takeOut, wherever };
