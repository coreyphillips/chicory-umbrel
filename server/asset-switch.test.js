'use strict';

/**
 * Run with: npm test (from server/).
 *
 * The switch of an asset wallet's channel between bitcoin and an asset, and the
 * way out from there, against a primary and an asset module that refuse, are
 * slow, lose requests and answers, and stop in the middle.
 */
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const { TO, bench } = require('./fixtures/bench');
const { emptied, often, onlyOnce, takeOut, wherever } = require('./fixtures/lives');
const { ASSET, BITCOIN, UNIT } = require('./fixtures/stand-in-switch');

const MINUTE = 60000;
const DEPOSIT = 300000;
const QUOTE = 'POST /x/assets/switch/quote';
const START = 'POST /x/assets/switch/start';
const STATUS = 'GET /x/assets/switch/status';
const CHECK = 'GET /x/assets/switch';
/** Mainnet's bounds, and a deposit from which a first switch fits them. */
const RULES = { limits: { leastSats: 100000, mostSats: 1000000 } };
const FITS = 200000;

const clock = (t) => {
	mock.timers.enable({ apis: ['Date'], now: 1e12 });
	t.after(() => mock.timers.reset());
};

/** A wallet whose channel is open, with the primary's reserve in it. */
async function opened(says = {}, sats = DEPOSIT) {
	const own = bench(says);
	await own.step();
	own.chain.deposit(sats);
	await own.block();
	await own.block(3);
	await own.until(({ channel }) => channel?.step === 'open' && channel.theirsSats > 0);
	return own;
}

/** The owner looks at an offer and agrees to it. */
async function agrees(own, to = ASSET) {
	const { switching } = await own.offer(to);
	await own.turn(switching.id);
	return switching;
}

/** The same with the asset in it. */
async function dollars(says, sats) {
	const own = await opened(says, sats);
	await agrees(own);
	await own.block(3);
	await own.until(({ channel }) => channel.asset && channel.step === 'open');
	return own;
}

/** The owner, who wants this in the channel, presses what the page shows. */
async function wants(own, to) {
	const pressed = own.pressed ??= new Set();
	for (let i = 1; i <= 300; i++) {
		await own.step(20000);
		const page = await own.page();
		onlyOnce(own);
		for (const { id } of own.disk().turns ?? []) assert.ok(pressed.has(id), 'a switch that nobody agreed to');
		if (i % 3 === 0) own.chain.mine();
		if (page.error || page.channel?.step !== 'open' || !page.channel.theirsSats || page.channel.reserve) continue;
		const { switching, channel } = page;
		if (!switching && (channel.asset ? ASSET : BITCOIN) === to) return page;
		if (!switching) await own.offer(to);
		else if (switching.status === 'offer') {
			pressed.add(switching.id);
			await own.turn(switching.id);
		} else if (switching.status !== 'agreed') await own.forget(switching.id);
	}
	throw await own.vain();
}

test('a switch', async (t) => {
	clock(t);

	await t.test('goes to the asset and back, for what each offer said', async () => {
		const own = await opened();
		const before = await own.page();
		assert.deepEqual([before.offers, before.channel.asset, before.switching], [[UNIT], null, null]);
		const offer = (await own.offer()).switching;
		assert.deepEqual(offer, { status: 'offer', id: offer.id, to: ASSET, unit: UNIT,
			gives: { sats: before.channel.oursSats - 7800 }, gets: { assetId: ASSET, units: '25695' },
			feeSats: 4500, ownFeeSats: 0, keepsSats: 7800, receiveUnits: '12847', unpaid: 0, leftMs: 115000 });
		assert.equal(own.calls(START).length, 0, 'nothing is switched before somebody agrees');

		let page = await own.turn(offer.id);
		assert.deepEqual([page.channel.step, page.switching.status, page.switching.phase, page.switching.unit], ['switching', 'agreed', 'starting', UNIT]);
		page = await own.page();
		assert.deepEqual([page.channel.step, page.switching.phase, page.switching.confirmations, page.switching.needed], ['switching', 'confirming', 0, 3]);
		assert.deepEqual([(await own.block()).switching.confirmations, (await own.block()).switching.confirmations], [1, 2]);
		page = await own.block();
		assert.deepEqual([page.channel.step, page.channel.oursSats, page.channel.asset], ['open', 7800, { ...UNIT, units: '25695', receivableUnits: '12847' }]);
		assert.deepEqual([page.switching, page.offers, page.confirmedSats, page.freeSats], [null, [UNIT], before.confirmedSats, 0]);
		assert.equal(own.record().switching, null);

		const back = (await own.offer(BITCOIN)).switching;
		assert.deepEqual([back.gives, back.gets, back.unit, back.receiveUnits], [{ assetId: ASSET, units: '25695' }, { sats: 249880 }, UNIT, null]);
		await own.turn(back.id);
		page = await own.block(3);
		assert.deepEqual([page.channel.step, page.channel.asset, page.channel.oursSats], ['open', null, 7800 + 249880]);
		assert.deepEqual(own.calls(START).map(({ given }) => given.quoteId), [offer.id, back.id]);
	});

	await t.test('is not offered before the channel can make one, and the page says why', async () => {
		const paying = await opened();
		const { id } = paying.disk().openings[0];
		const fresh = bench();
		await fresh.step();
		for (const [code, own, to = ASSET] of [
			['NOT_OPEN', fresh],
			['NOT_OFFERED', paying, 'bb'.repeat(32)],
			['NOT_OFFERED', paying, BITCOIN],
			['NOT_OFFERED', paying, null]
		]) assert.equal((await own.offer(to)).error, code);
		paying.says.primary = false;
		assert.equal((await paying.offer()).error, 'NOT_OPEN');
		paying.says.primary = true;

		paying.pays(id, 1000, 'PENDING');
		paying.says.pays = 'PENDING';
		assert.equal((await paying.offer()).error, 'PAYMENT_FIRST');
		delete paying.says.pays;

		const due = bench({ pays: 'FAILED' });
		await due.step();
		due.chain.deposit(DEPOSIT);
		await due.block();
		await due.block(3);
		assert.equal((await due.offer()).error, 'RESERVE_FIRST');

		await paying.step();
		await paying.leave();
		assert.equal((await paying.offer()).error, 'ALREADY_LEAVING');
		assert.equal(paying.calls(QUOTE).length, 0, 'the primary counts how often it is asked');
	});

	await t.test('says why there is no offer, and forgets that when it is over', async () => {
		const own = await opened({ quotes: 'PRIMARY_SHORT' });
		const { switching } = await own.offer();
		assert.deepEqual(switching, { status: 'refused', id: null, to: ASSET, unit: UNIT, code: 'PRIMARY_SHORT', shortSats: null, retryMs: null });
		await own.step(9 * MINUTE);
		assert.ok((await own.page()).switching);
		await own.step(MINUTE + 1);
		await own.step();
		assert.equal((await own.page()).switching, null);

		own.says.quotes = 'PRIMARY_DAILY_LIMIT';
		const { retryMs } = (await own.offer()).switching;
		assert.ok(retryMs > 60 * MINUTE && retryMs <= 1440 * MINUTE, String(retryMs));
		await own.step(retryMs - MINUTE);
		assert.equal((await own.page()).switching.retryMs, MINUTE);
		await own.step(MINUTE + 1);
		await own.step();
		assert.equal((await own.page()).switching, null, 'the reason is gone');

		delete own.says.quotes;
		await own.offer();
		assert.equal((await own.forget((await own.page()).switching.id)).switching, null);
		assert.deepEqual([(await own.offer('bitcoin')).error, (await own.page()).switching], ['NOT_OFFERED', null]);
	});

	await t.test('starts nothing from an offer that ran out while somebody read it', async () => {
		const own = await opened();
		const { id } = (await own.offer()).switching;
		await own.step(114000);
		assert.equal((await own.page()).switching.leftMs, 1000);
		await own.step(1000);
		assert.equal((await own.page()).switching.leftMs, 0);
		assert.deepEqual([(await own.turn(id)).error, own.calls(START).length], ['OFFER_OVER', 0]);
		assert.equal((await own.turn('cc'.repeat(32))).error, 'REVIEW_GONE');
		const { status, code, retryMs } = (await own.offer()).switching;
		assert.deepEqual([status, code, retryMs], ['refused', 'OFFER_RUNS', 5000], 'the primary still holds to that one');
		await own.step(5000);
		const next = (await own.offer()).switching;
		assert.notEqual(next.id, id);
		assert.equal((await own.turn(id)).error, 'REVIEW_GONE', 'the press of another window');
	});

	await t.test('that would give another amount than the offer said does not begin', async () => {
		const own = await opened();
		const { id } = (await own.offer()).switching;
		own.pays(own.disk().openings[0].id, 1000);
		await own.turn(id);
		const { switching, channel } = await own.page();
		assert.deepEqual([switching.status, switching.code, channel.step], ['over', 'SWITCH_CHANGED', 'open']);
		for (let i = 0; i < 5; i++) await own.step(MINUTE);
		assert.equal(own.calls(START).length, 1, 'what was refused is not started again');
		assert.ok((await own.page()).switching, 'somebody agreed to it, so it is said until it was read');
		assert.equal((await own.forget(id)).switching, null);
	});

	await t.test('that came to nothing says why, and that the channel is as it was', async () => {
		for (const [says, code] of [[{ turns: 'returns' }, 'PRIMARY_DECLINED'], [{ starts: 'refused' }, 'PRIMARY_DECLINED']]) {
			const own = await opened(says);
			const { oursSats } = (await own.page()).channel;
			await agrees(own);
			await own.step();
			const { switching, channel } = await own.page();
			assert.deepEqual([switching.status, switching.code, channel.step, channel.oursSats, channel.asset], ['over', code, 'open', oursSats, null]);
		}
	});

	await t.test('whose start is refused without a word on whether it began is followed', async () => {
		const own = await opened({ starts: 'unsaid' });
		await agrees(own);
		assert.equal((await own.page()).switching.status, 'agreed');
		const { switching, channel } = await own.block(3);
		assert.deepEqual([switching, channel.asset.units, own.calls(START).length], [null, '25695', 1], 'nothing is left that says it came to nothing');
	});

	await t.test('of which nothing is known has not failed', async () => {
		const own = await opened();
		await agrees(own);
		own.says.knows = false;
		for (let i = 0; i < 30; i++) {
			await own.step(MINUTE);
			const { switching, channel } = await own.page();
			assert.deepEqual([switching.status, switching.phase, channel.step], ['agreed', 'uncertain', 'switching']);
		}
		delete own.says.knows;
		assert.equal((await own.block(3)).channel.asset.units, '25695');
	});

	// An answer that was under way when the offer ended says nothing of a start that arrived meanwhile.
	await t.test('whose start arrives in the last second of the offer is not given up', async () => {
		const own = await opened();
		const { id, leftMs } = (await own.offer()).switching;
		await own.step(leftMs - 1000);
		own.faults = { get: (at) => (own.events[at - 1].what === START ? 'lost' : undefined) };
		await own.turn(id);
		assert.deepEqual([own.calls(START).length, (await own.page()).switching.phase], [0, 'starting']);
		mock.timers.tick(4000);
		let arrives = true;
		own.after = (what) => {
			if (what !== STATUS || !arrives) return;
			arrives = false;
			own.other(START, { quoteId: id });
			mock.timers.tick(3000);
		};
		await own.step(0);
		assert.equal(arrives, false);
		for (let i = 0; i < 3; i++) assert.equal((await own.page()).switching.status, 'agreed');
		assert.equal((await own.block(3)).channel.asset.units, '25695');
	});

	await t.test('whose start never arrives is over when the offer is', async () => {
		const own = await opened();
		own.faults = { get: (at) => (own.events[at - 1].what === START ? 'lost' : undefined) };
		const { id } = await agrees(own);
		const starts = () => own.events.filter(({ what }) => what === START).map(({ given }) => given.quoteId);
		for (let i = 0; i < 10; i++) await own.step(10000);
		assert.ok(starts().length > 3 && starts().every((one) => one === id), 'the same one again');
		assert.equal((await own.page()).switching.status, 'agreed');
		const count = starts().length;
		await own.step(16000);
		await own.step(5000);
		const { switching } = await own.page();
		assert.deepEqual([switching.status, switching.code], ['over', 'QUOTE_EXPIRED']);
		assert.ok(starts().length <= count + 1);
	});

	await t.test('says what it waits for beside its blocks, and for how long by now', async () => {
		const own = await opened();
		await agrees(own);
		await own.block();
		const waits = async (stalls) => {
			own.says.stalls = stalls;
			return (await own.page()).switching.waits;
		};
		assert.equal(await waits(), undefined);
		assert.deepEqual(await waits({ reason: 'CHAIN_NO_ANSWER', since: Date.now() - 5 * MINUTE }), { code: 'CHAIN_NO_ANSWER', sinceMs: 5 * MINUTE });
		assert.equal(await waits({ reason: 'CHAIN_NO_ANSWER' }), undefined, 'an older module names no time');
	});

	await t.test('that somebody else began is shown, and nothing else begins beside it', async () => {
		const own = await opened();
		const { quoteId } = own.other(QUOTE, { to: ASSET });
		own.other(START, { quoteId });
		const { switching, channel } = await own.page();
		assert.deepEqual([switching.status, switching.phase, switching.to, switching.unit, channel.step], ['agreed', 'confirming', ASSET, UNIT, 'switching']);
		assert.equal((await own.offer()).error, 'SWITCHING');
		assert.equal((await own.block(3)).channel.asset.units, '25695');
	});

	await t.test('that can never end is shown as a channel that is held', async () => {
		const own = await opened({ turns: 'stuck' });
		await agrees(own);
		await own.step();
		const { switching, channel } = await own.block();
		assert.deepEqual([switching.phase, channel.step], ['stuck', 'held']);
		assert.equal((await own.offer()).error, 'CHANNEL_HELD');
	});

	await t.test('is not called refused by the primary while an earlier offer still runs', async () => {
		const own = await dollars();
		await own.offer(BITCOIN);
		own.spends(20000);
		const { switching } = await own.offer(BITCOIN);
		assert.deepEqual([switching.status, switching.code, switching.retryMs > 0], ['refused', 'OFFER_RUNS', true]);
		await own.step(3 * MINUTE);
		assert.equal((await own.offer(BITCOIN)).switching.gives.units, '20000');
	});

	await t.test('says what the channel lacks for it, where that is known', async () => {
		const own = await opened({ quotes: 'SWITCH_BELOW_RESERVE', lacks: { side: 'wallet', sats: 1200 } });
		assert.equal((await own.offer()).switching.shortSats, 1200);
		own.says.lacks = { side: 'primary', sats: 1200 };
		await own.step(11 * MINUTE);
		await own.step();
		assert.equal((await own.offer()).switching.shortSats, null, 'nobody here can add that');
	});

	await t.test('that is of less or of more than the primary takes is refused with its bounds, and with what this one would give', async () => {
		const own = await opened(RULES, FITS);
		const [{ id }] = own.disk().openings;
		const asked = (await own.offer()).switching;
		assert.deepEqual([asked.status, asked.facts], ['offer', undefined]);
		own.pays(id, 80000);
		await own.step(3 * MINUTE);
		const givesSats = asked.gives.sats - 80000;
		const { switching } = await own.offer();
		assert.deepEqual([switching.status, switching.code, switching.shortSats, switching.facts],
			['refused', 'SWITCH_BELOW_LIMIT', 100000 - givesSats, { ...RULES.limits, givesSats }]);
		own.boot();
		await own.until(({ channel }) => channel.step === 'open');
		assert.deepEqual((await own.page()).switching.facts, { ...RULES.limits, givesSats }, 'also after a new start');

		own.says.limits = { leastSats: 1000, mostSats: 50000 };
		const more = (await own.offer()).switching;
		assert.deepEqual([more.code, more.shortSats, more.facts], ['SWITCH_ABOVE_LIMIT', null, { ...own.says.limits, givesSats }]);
		own.faults = { get: (at) => (own.events[at - 1].what === CHECK ? 'lost' : undefined) };
		const alone = (await own.offer()).switching;
		assert.deepEqual([alone.code, 'facts' in alone], ['SWITCH_ABOVE_LIMIT', false], 'without the figures there is still the reason');
	});

	await t.test('whose fee is much for the amount is not offered before somebody names its rate', async () => {
		const own = await opened(RULES, FITS);
		Object.assign(own.says, { fee: 30000, rate: 20 });
		const { switching } = await own.offer();
		assert.deepEqual([switching.status, switching.code, switching.facts], ['refused', 'SWITCH_FEE_HIGH', { feeSats: 30000, satPerVbyte: 60 }]);
		assert.equal((await own.offer()).switching.code, 'SWITCH_FEE_HIGH', 'to ask once more changes nothing');
		assert.equal(own.calls(START).length, 0);
		const offer = (await own.offer(ASSET, 60)).switching;
		assert.deepEqual([offer.status, offer.feeSats], ['offer', 30000]);
		assert.deepEqual(own.calls(QUOTE).map(({ given }) => given), [{ to: ASSET }, { to: ASSET }, { to: ASSET, satPerVbyte: 60 }]);
		await own.turn(offer.id);
		assert.equal((await own.block(3)).channel.asset.units, offer.gets.units);

		const back = (await own.offer(BITCOIN)).switching;
		assert.deepEqual([back.code, back.facts], ['SWITCH_FEE_HIGH', { feeSats: 30000, satPerVbyte: 60 }]);
		assert.equal((await own.offer(BITCOIN, 60)).switching.gets.sats > 0, true);
	});

	await t.test('is refused at a rate below what the wallet takes', async () => {
		const own = await opened(RULES, FITS);
		assert.equal((await own.offer(ASSET, 1)).switching.code, 'SWITCH_FEERATE');
	});

	await t.test('back from where the asset is spent takes its fee from the bitcoin in the channel', async () => {
		const own = await dollars();
		own.spends();
		const { switching, channel } = await own.offer(BITCOIN);
		assert.deepEqual([channel.asset.units, switching.gives.units, switching.gets.sats, switching.feeSats, switching.ownFeeSats, switching.keepsSats], ['0', '0', 0, 4500, 4500, 3300]);
		await own.turn(switching.id);
		assert.equal((await own.page()).switching.ownFeeSats, 4500);
		await own.block(3);
		const { channel: after } = await own.until(({ channel: now }) => now.step === 'open' && !now.asset);
		assert.equal(after.oursSats, 3300);
	});

	await t.test('from one asset to another is not asked for', async () => {
		const own = await dollars();
		const asked = own.calls(QUOTE).length;
		for (const to of [ASSET, 'b6'.repeat(32)]) assert.equal((await own.offer(to)).error, 'NOT_OFFERED');
		assert.equal(own.calls(QUOTE).length, asked);
	});

	await t.test('frees no coin that the engine keeps', async () => {
		const own = await opened();
		const kept = own.chain.deposit(40000);
		await own.block();
		own.holds(kept);
		await agrees(own);
		for (let i = 0; i < 30; i++) await own.step(MINUTE);
		await own.block(3);
		for (let i = 0; i < 30; i++) await own.step(MINUTE);
		const { channel, freeSats } = await own.page();
		assert.deepEqual([!!channel.asset, freeSats, own.calls('POST /utxo/unfreeze').length], [true, 25000, 0], 'what is kept stays, so the other coin need not');
	});

	await t.test('leaves the coin that pays for an end alone, and lets later ones go', async () => {
		const own = await dollars();
		assert.deepEqual([(await own.page()).freeSats, (await own.sendBack()).error], [0, 'NO_COINS']);
		own.chain.deposit(50000);
		await own.block();
		assert.equal((await own.page()).freeSats, 50000);
		const { sending } = await own.sendBack();
		assert.equal(sending.amountSats + sending.feeSats, 50000);
	});

	const both = async (own) => {
		own.chain.deposit(DEPOSIT);
		own.chain.mine();
		await wants(own, ASSET);
		const { channel, confirmedSats } = await wants(own, BITCOIN);
		const done = own.disk().turns.filter(({ phase }) => phase === 'done');
		assert.equal(done.length, 2, 'one there and one back');
		assert.ok(channel.oursSats > 255000 && confirmedSats === 25000, JSON.stringify([channel.oursSats, confirmedSats]));
	};

	await t.test('is made once each way, whatever is lost or stops', (t) => wherever(t, {}, both));
	await t.test('is made once each way, when much goes wrong', (t) => often(t, 150, {}, both));
});

test('the way out from an asset', async (t) => {
	clock(t);
	const FORCE = 'POST /channel/forceclose';

	await t.test('says what the asset brings, and goes back to bitcoin, closes and sends', async () => {
		const own = await dollars();
		const { leaving, switching } = await own.review();
		const { requestId, address, ...sums } = leaving;
		assert.deepEqual(sums, { status: 'review', heldSats: 25000 + 7800 + 249880, openSats: 0, closeSats: 360, sendSats: 380,
			units: '25695', assetSats: 249880, switchSats: 4500, unpaid: 0,
			aboutSats: 281940, leastSats: 281940 - 4500 - 740 - 4998 });
		assert.equal(switching, null, 'one review at a time');
		const asked = own.calls(QUOTE).length;
		let page = await own.agree(leaving);
		assert.equal(page.leaving.waits, 'SWITCHING');
		page = await own.page();
		assert.deepEqual([page.channel.step, page.switching.phase, page.switching.to, page.leaving.leastSats], ['switching', 'confirming', BITCOIN, leaving.leastSats]);
		assert.equal(own.calls(QUOTE).length, asked, 'the offer that was shown is the one that is used');
		page = await own.block(3);
		assert.deepEqual([page.leaving.waits, page.channel.step], ['CLOSED', 'closed']);
		page = await own.block();
		assert.equal(page.leaving.waits, 'SENT');
		await own.block();
		const [arrived] = own.chain.paidTo('bcrt1qowner');
		assert.ok(Math.abs(arrived - leaving.aboutSats) < 100, String([arrived, leaving.aboutSats]));
		emptied(own, leaving.leastSats);
	});

	await t.test('a fee that is much for the amount stops nobody there: the review says it with what arrives', async () => {
		const own = await dollars(RULES, FITS);
		own.says.fee = 30000;
		const { leaving } = await own.review();
		assert.deepEqual([leaving.status, leaving.switchSats, leaving.highFee], ['review', 30000, true]);
		assert.deepEqual(own.calls(QUOTE).slice(-2).map(({ given }) => given), [{ to: BITCOIN }, { to: BITCOIN, satPerVbyte: 6 }]);
		assert.ok(leaving.aboutSats > 140000 && leaving.leastSats < leaving.aboutSats - 30000, JSON.stringify(leaving));
		// The one that it saw runs out, so the wallet asks for the next by itself, and again names what it is told.
		await own.step(3 * MINUTE);
		await own.agree(leaving);
		await own.until(({ channel }) => channel.step === 'switching');
		assert.equal(own.disk().turns.at(-1).feeSats, 30000);
		await own.block(3);
		await own.block();
		await own.block();
		emptied(own, leaving.leastSats);
		// Where it is not much nothing is said.
		const plain = await dollars(RULES, FITS);
		assert.equal('highFee' in (await plain.review()).leaving, false);
	});

	await t.test('begun without an amount it says the same of the offer that it then asks about', async () => {
		for (const [fee, highFee] of [[30000, true], [4500, undefined]]) {
			const own = await dollars(RULES, FITS);
			own.says.fee = fee;
			own.says.primary = false;
			const { leaving } = await own.review();
			assert.equal(leaving.leastSats, null);
			await own.agree(leaving);
			own.says.primary = true;
			const page = await own.until(({ leaving: now }) => now.waits === 'LESS', { ms: MINUTE });
			assert.deepEqual([page.leaving.why, page.leaving.highFee], ['FIRST', highFee], String(fee));
			assert.equal(own.disk().turns.length, 1, 'nothing moves before somebody agrees');
		}
	});

	await t.test('more fee than was agreed to is asked for, however it was named', async () => {
		const own = await dollars(RULES, FITS);
		const { leaving } = await own.review();
		assert.equal(leaving.switchSats, 4500);
		own.says.fee = 60000;
		await own.step(3 * MINUTE);
		await own.agree(leaving);
		await own.step();
		const page = await own.page();
		assert.deepEqual([page.leaving.waits, page.leaving.why, page.leaving.now.aboutSats < leaving.leastSats, page.channel.step], ['LESS', 'FEE', true, 'open']);
	});

	await t.test('a wallet that was not made for assets has bitcoin alone, and it comes out without any offer', async () => {
		const own = await opened({ ...RULES, quotes: 'WALLET_UNSUPPORTED' }, FITS);
		const { switching } = await own.offer();
		assert.deepEqual([switching.status, switching.code], ['refused', 'WALLET_UNSUPPORTED']);
		const asked = own.calls(QUOTE).length;
		const { leaving } = await own.review();
		assert.ok(leaving.leastSats > 160000, JSON.stringify(leaving));
		await own.agree(leaving);
		let steps = 0;
		while (own.record().leaving) {
			await own.block();
			assert.ok(++steps < 10, 'it waits for something');
		}
		emptied(own, leaving.leastSats);
		assert.equal(own.calls(QUOTE).length, asked);
	});

	const out = async (own) => {
		own.chain.deposit(DEPOSIT);
		own.chain.mine();
		await wants(own, ASSET);
		const least = await takeOut(own, () => true, { ms: 20000, blocks: 3, less: true });
		const arrived = emptied(own, least);
		assert.ok(arrived > 270000, String(arrived));
		assert.deepEqual(own.disk().turns.map(({ to, phase }) => [to, phase]).filter(([, phase]) => phase === 'done'), [[ASSET, 'done'], [BITCOIN, 'done']]);
	};
	await t.test('ends with everything at the address, whatever is lost or stops', (t) => wherever(t, {}, out));
	await t.test('ends with everything at the address, when much goes wrong', (t) => often(t, 200, {}, out));

	await t.test('without its primary: after an hour alone, and the asset stays on the chain', async () => {
		const own = await dollars();
		own.says.primary = false;
		const { leaving } = await own.review();
		assert.deepEqual([leaving.aboutSats, leaving.leastSats, leaving.code], [undefined, null, null], 'nobody knows now what arrives');
		assert.equal((await own.agree(leaving)).leaving.waits, 'PRIMARY');
		for (let i = 0; i < 59; i++) await own.step(MINUTE);
		assert.equal((await own.page()).leaving.force, undefined);
		await own.step(MINUTE);
		const { force } = (await own.page()).leaving;
		assert.deepEqual([force.why, force.units], ['HOLDS', true]);
		assert.ok(force.aboutSats < 25000 && force.leastSats > 20000, JSON.stringify(force));
		const page = await own.force(leaving.requestId, force);
		const { step, units, asset, owedSats } = page.channel;
		assert.deepEqual([step, units, asset?.units, owedSats, page.leaving.waits], ['forced', true, '25695', null, 'FORCED']);
		assert.equal((await own.sendBack()).error, 'ALREADY_LEAVING');
		await own.block(8);
		assert.deepEqual([(await own.page()).onChain, own.chain.paidTo('bcrt1qowner')], [[], []], 'the coins stay until the asset is home: they pay for its way');
		await own.until(({ leaving }) => !leaving, { steps: 20 }).catch(async () => { await own.block(8); });
		await own.until(({ leaving: now }) => { own.chain.mine(); return !now; }, { steps: 20 });
		const { onChain, channel } = await own.page();
		assert.deepEqual([onChain, channel], [[{ ...UNIT, units: '25695' }], null]);
		const [arrived] = own.chain.paidTo('bcrt1qowner');
		assert.ok(arrived >= force.leastSats && arrived < 25000, String(arrived));
		assert.equal(own.calls(FORCE).length, 1);
	});

	await t.test('asks for an offer ever later, and offers the way without the primary after two days', async () => {
		for (const quotes of ['PRIMARY_SHORT', 'PRIMARY_DAILY_LIMIT']) {
			const own = await dollars();
			own.says.quotes = quotes;
			const { leaving } = await own.review();
			assert.deepEqual([leaving.leastSats, leaving.code], [null, quotes]);
			const { waits, code, nextMs } = (await own.agree(leaving)).leaving;
			assert.deepEqual([waits, code], ['OFFER', quotes]);
			assert.ok(nextMs > 0);
			const began = own.calls(QUOTE).length;
			let hours = 0;
			while (!(await own.page()).leaving.force) {
				for (let i = 0; i < 60; i++) await own.step(MINUTE);
				assert.ok(++hours < 60, 'it is never offered');
				if (hours === 24) assert.ok(own.calls(QUOTE).length - began <= 20, 'a primary gives 24 a day');
			}
			assert.ok(hours >= 47 && hours <= 49, `${quotes}: ${hours}`);
			// The time is kept over a new start.
			own.boot();
			await own.step(MINUTE);
			await own.step(MINUTE);
			assert.equal((await own.page()).leaving.force.why, 'OFFERS');
		}
	});

	await t.test('the two days lead to an end alone only while an offer is missing', async () => {
		const own = await dollars();
		own.says.quotes = 'PRIMARY_SHORT';
		const { leaving: { requestId }, leaving } = await own.review();
		await own.agree(leaving);
		for (let i = 0; i < 49 * 6; i++) await own.step(10 * MINUTE);
		assert.equal((await own.page()).leaving.force.why, 'OFFERS');
		delete own.says.quotes;
		const { leaving: { now } } = await own.until((page) => page.leaving.waits === 'LESS', { ms: 10 * MINUTE });
		await own.agree({ requestId, leastSats: now.leastSats });
		own.says.closes = 'hangs';
		await own.until(({ channel }) => channel.step === 'switching');
		own.chain.mine(3);
		const seen = new Set();
		for (let i = 0; i < 10; i++) {
			await own.step();
			const { channel, leaving } = await own.page();
			seen.add(channel.step);
			assert.equal(leaving.force, undefined, channel.step);
		}
		assert.ok(seen.has('closing') && !seen.has('switching'), [...seen].join());
	});

	await t.test('while the module does not run neither clock goes on', async () => {
		for (const says of [{ quotes: 'PRIMARY_SHORT' }, { primary: false }]) {
			const own = await dollars();
			Object.assign(own.says, says);
			const { leaving } = await own.review();
			await own.agree(leaving);
			for (let i = 0; i < 300; i++) {
				own.says.runs = false;
				await own.step(5 * MINUTE);
				delete own.says.runs;
				await own.step(5 * MINUTE);
			}
			assert.equal((await own.page()).leaving.force, undefined, JSON.stringify(says));
		}
	});

	await t.test('while a switch waits for blocks that the Bitcoin server does not give, the hour does not count, whoever asked for the money', async () => {
		for (const leaves of [true, false]) {
			const own = await dollars();
			if (leaves) await own.leave();
			else await agrees(own, BITCOIN);
			await own.until(({ channel }) => channel.step === 'switching');
			Object.assign(own.says, { primary: false, stalls: { reason: 'CHAIN_SILENT', since: Date.now() } });
			for (let i = 0; i < 300; i++) await own.step(MINUTE);
			if (!leaves) await own.leave();
			assert.equal((await own.page()).leaving.force, undefined);
			delete own.says.stalls;
			for (let i = 0; i < 59; i++) await own.step(MINUTE);
			assert.equal((await own.page()).leaving.force, undefined);
			assert.equal((await own.until(({ leaving }) => leaving.force, { steps: 4 })).leaving.force.why, 'HOLDS');
		}
	});

	await t.test("under mainnet's rules the least of an end alone counts what the wallet may pay for a block", async () => {
		for (const [says, aboutSats, leastSats] of [[RULES, 24360, 0], [{}, 23320, 21640]]) {
			const own = await dollars(says, FITS);
			own.says.primary = false;
			await own.leave();
			const { leaving: { force } } = await own.until((page) => page.leaving.force, { steps: 70 });
			assert.deepEqual(force, { why: 'HOLDS', units: true, aboutSats, leastSats }, JSON.stringify(says));
		}
	});

	await t.test('the end of a channel with an asset waits for what the module says, and else for what the engine does', async () => {
		const own = await dollars();
		own.says.ends = 'force';
		await own.step();
		own.says.row = { exit: { waitsFor: 'fee', since: Date.now() - 2 * MINUTE } };
		own.says.stalls = { reason: 'EXIT_COIN_SHORT', since: Date.now() - MINUTE };
		assert.deepEqual((await own.page()).channel.waits, { code: 'EXIT_COIN_SHORT', sinceMs: MINUTE, helpSats: 5000 });
		delete own.says.stalls;
		assert.deepEqual((await own.page()).channel.waits, { code: 'EXIT_FEES_HIGH', sinceMs: 2 * MINUTE });
	});

	/** One with an asset in it that went further than this disk, while its money was on its way out. */
	const older = async (spent) => {
		const own = await dollars();
		if (spent) own.spends();
		// Without an offer no switch back has begun.
		own.says.quotes = 'PRIMARY_SHORT';
		const { leaving } = await own.review();
		await own.agree(leaving);
		own.says.lost = true;
		await own.step();
		return { own, leaving };
	};
	const told = ({ channel, leaving }) => [channel.step, channel.lost, channel.untold, channel.oursSats, channel.owedSats, leaving.waits, leaving.force];

	await t.test('of a channel that went further than this disk nothing comes back while an asset is in it, and nobody waits for that', async () => {
		const { own, leaving } = await older();
		assert.deepEqual(told(await own.page()), ['trouble', 'asset', undefined, null, undefined, 'TROUBLE', undefined]);
		// Its primary does not end it by itself, and the wallet cannot. Nobody waits less for that.
		for (let i = 0; i < 49 * 6; i++) await own.step(10 * MINUTE);
		assert.deepEqual(told(await own.page()), ['trouble', 'asset', undefined, null, undefined, 'TROUBLE', undefined]);

		own.says.ends = 'force';
		await own.step();
		const { channel, onChain } = await own.page();
		assert.deepEqual([told(await own.page()), channel.units, onChain], [['forced', 'asset', true, null, null, 'UNSURE', undefined], false, []]);
		await own.stay(leaving);
		assert.equal((await own.review()).error, 'CHANNEL_TROUBLE');
		assert.equal((await own.sendBack()).error, 'CHANNEL_CLOSING', 'before it is in a block');

		// One block, and what lay beside it is free. The next channel waits for somebody who wants one.
		await own.block();
		const { channel: after, opening, freeSats } = await own.page();
		assert.deepEqual([after, opening, freeSats], [null, { waits: 'ENDED', tries: 1, untold: true }, 25000]);
		await own.send((await own.sendBack()).sending.requestId);
		await own.block(6);
		assert.equal(own.chain.paidTo(TO).length, 1);
		assert.equal((await own.remove()).error, 'END_UNDECIDED');
		assert.deepEqual(await own.remove({ giveUp: true }), {});

		own.says.lost = false;
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.again();
		await own.until((page) => page.channel?.step === 'confirming');
	});

	await t.test('after one of which nothing came back the next channel is as any other, however the engine lists them', async () => {
		for (const ids of [['1', '2', '3'], ['3', '2', '1']]) {
			const own = await opened({ tells: true, idFrom: ids[0] });
			const next = async (idFrom) => {
				Object.assign(own.says, { idFrom, lost: false, ends: undefined });
				own.chain.deposit(DEPOSIT);
				await own.block();
				await own.again();
				await own.block(3);
				await own.until(({ channel }) => channel?.step === 'open' && channel.theirsSats > 0);
			};
			const leaves = async () => {
				const { leaving: { requestId, leastSats } } = await own.leave();
				const before = own.chain.paidTo(TO).length;
				const { opening } = await own.until((page) => { own.chain.mine(); return !page.leaving; }, { steps: 30 });
				assert.deepEqual([own.chain.paidTo(TO).length, own.chain.paidTo(TO).at(-1) >= leastSats, !!requestId], [before + 1, true, true]);
				return opening;
			};
			assert.deepEqual(await leaves(), { waits: 'ENDED', tries: 1 }, 'a first one, that came home');

			await next(ids[1]);
			await agrees(own);
			await own.block(3);
			await own.until(({ channel }) => channel.asset && channel.step === 'open');
			Object.assign(own.says, { lost: true, ends: 'force' });
			await own.step();
			assert.deepEqual((await own.block()).opening, { waits: 'ENDED', tries: 1, untold: true }, 'the second is the last one now');

			await next(ids[2]);
			assert.deepEqual(await leaves(), { waits: 'ENDED', tries: 1 }, 'and the third came home');
		}
	});

	await t.test('and the bitcoin does once all of the asset was spent', async () => {
		const { own, leaving: { requestId } } = await older(true);
		assert.deepEqual(told(await own.page()), ['trouble', 'asset', undefined, null, undefined, 'TROUBLE', undefined]);
		own.says.ends = 'force';
		await own.step();
		assert.deepEqual(told(await own.page()), ['forced', 'asset', undefined, null, null, 'FORCED', undefined]);
		const { leaving: { now } } = await own.until((page) => { own.chain.mine(); return page.leaving.waits === 'LESS'; }, { steps: 10 });
		assert.ok(now.aboutSats > 25000, 'with what was in the channel');
		await own.agree({ requestId, leastSats: now.leastSats });
		await own.block();
		await own.block();
		emptied(own, now.leastSats);
	});

	await t.test('a clock that is set back takes no time from either', async () => {
		for (const [says, half, why] of [[{ primary: false }, 31, 'HOLDS'], [{ quotes: 'PRIMARY_SHORT' }, 25 * 60, 'OFFERS']]) {
			const own = await dollars();
			Object.assign(own.says, says);
			const { leaving } = await own.review();
			await own.agree(leaving);
			for (let i = 0; i < half; i++) await own.step(MINUTE);
			mock.timers.setTime(Date.now() - 24 * 60 * MINUTE);
			for (let i = 0; i < half; i++) await own.step(MINUTE);
			assert.equal((await own.page()).leaving.force?.why, why);
		}
	});

	for (const [what, turns, why] of [['on hold', 'held', 'HOLDS'], ['only waits for its blocks']])
		await t.test(`a switch that ${what === 'on hold' ? 'is ' : ''}${what} beside a primary that is there can ${why ? '' : 'not '}be ended alone after an hour`, async () => {
			const own = await dollars();
			own.says.turns = turns;
			const { leaving: { requestId } } = await own.leave();
			await own.until(({ channel }) => channel.step === 'switching');
			for (let i = 0; i < 40; i++) await own.step(MINUTE);
			own.says.turns = undefined;
			await own.step();
			own.says.turns = turns;
			for (let i = 0; i < 58; i++) await own.step(MINUTE);
			assert.equal((await own.page()).leaving.force, undefined);
			for (let i = 0; i < 5; i++) await own.step(MINUTE);
			const { waits, force } = (await own.page()).leaving;
			assert.deepEqual([waits, force?.why, force?.units], ['SWITCHING', why, why && null]);
			if (why) assert.equal((await own.force(requestId, force)).channel.step, 'forced');
		});

	await t.test('the hour of a hold counts from before anybody asks for the money', async () => {
		const own = await opened({ turns: 'held' });
		await agrees(own);
		for (let i = 0; i < 63; i++) await own.step(MINUTE);
		const { leaving } = await own.review();
		assert.equal((await own.agree(leaving)).leaving.force?.why, 'HOLDS');
	});

	await t.test('no reason of our own leads to the way without the primary', async () => {
		for (const [says, waits] of [
			[{ estimated: 31 * MINUTE }, 'NO_FEE'],
			[{ estimated: 31 * MINUTE, primary: false }, 'NO_FEE'],
			[{ quotes: 'WALLET_ERROR' }, 'OFFER'],
			[{ quotes: 'SWITCH_BUSY', againMs: 2 * MINUTE }, 'OFFER'],
			[{ quotes: 'CHAIN_NO_ANSWER' }, 'OFFER'],
			[{ quotes: 'CHAIN_SILENT' }, 'OFFER'],
			[{ sees: false }, 'SERVER_AWAY']
		]) {
			const own = await dollars();
			own.says.quotes = 'PRIMARY_SHORT';
			const { leaving } = await own.review();
			await own.agree(leaving);
			delete own.says.quotes;
			Object.assign(own.says, says);
			for (let hour = 0; hour < 60; hour++) for (let i = 0; i < 6; i++) await own.step(10 * MINUTE);
			const page = await own.page();
			assert.equal(page.error ?? page.leaving.waits, waits, JSON.stringify(says));
			assert.equal(page.leaving?.force, undefined, JSON.stringify(says));
			if (says.sees === false) {
				own.says = { quotes: 'PRIMARY_SHORT', primary: true };
				await own.step();
				await own.step();
				assert.equal((await own.page()).leaving.force, undefined, 'the time that its server was away does not count');
			}
		}
	});

	await t.test('nothing is switched for less than was agreed to, until that is agreed to', async () => {
		const own = await dollars();
		const { leaving } = await own.review();
		own.says.price = 0.8;
		await own.step(3 * MINUTE);
		await own.agree(leaving);
		let page = await own.page();
		assert.deepEqual([page.leaving.waits, page.leaving.why, page.leaving.now.aboutSats < leaving.leastSats], ['LESS', 'PRICE', true]);
		for (let i = 0; i < 30; i++) await own.step(MINUTE);
		page = await own.page();
		assert.deepEqual([page.leaving.waits, own.disk().turns.length], ['LESS', 1], 'it still says how much');
		page = await own.agree({ requestId: leaving.requestId, leastSats: page.leaving.now.leastSats });
		await own.step();
		assert.equal((await own.page()).channel.step, 'switching');
		await own.block(3);
		await own.block();
		await own.block();
		emptied(own, page.leaving.leastSats);
	});

	/** Agreed to at what the review said, when the offer of it has run out and its primary is away. */
	const agreedLate = async (own, spent) => {
		if (spent) own.spends();
		const { leaving } = await own.review();
		own.says.primary = false;
		await own.step(3 * MINUTE);
		await own.agree(leaving);
		await own.step(MINUTE);
		return leaving;
	};
	const back = (own, says) => Object.assign(own.says, { primary: true, ...says });
	/** The page has asked once more, and its owner agrees to what it says. Then this happens. */
	const agreedAgain = async (own, says) => {
		const { leaving: { requestId, now } } = await own.until((page) => page.leaving.waits === 'LESS');
		own.says.primary = false;
		await own.step(3 * MINUTE);
		await own.agree({ requestId, leastSats: now.leastSats });
		back(own, says);
	};
	for (const [happened, why, live] of [
		['the fees rose', 'FEE', async (own) => {
			await agreedLate(own);
			back(own, { rate: 60 });
		}],
		['two thirds of the asset were spent', 'SPENT', async (own) => {
			await agreedLate(own);
			own.spends(8000);
			back(own);
		}],
		['all of the asset was spent before, and the fees rose', 'FEE', async (own) => {
			await agreedLate(own, true);
			back(own, { rate: 60 });
		}],
		['the primary gives less', 'PRICE', async (own) => {
			await agreedLate(own);
			back(own, { price: 0.8 });
		}],
		['it was switched back for a little less, and then the fees rose', 'CHANGED', async (own) => {
			await agreedLate(own);
			back(own, { price: 0.985 });
			await own.until(({ channel }) => channel.step === 'switching');
			own.says.rate = 20;
			own.chain.mine(3);
		}],
		...[{ rate: 60 }, { price: 0.8 }].map((says) => [`it began without an amount, one was agreed to, and then ${JSON.stringify(says)}`, 'CHANGED', async (own) => {
			own.says.primary = false;
			await agreedLate(own);
			back(own);
			await agreedAgain(own, says);
		}]),
		['some was spent, that was agreed to, and then the fees rose', 'CHANGED', async (own) => {
			await agreedLate(own);
			own.spends(8000);
			back(own);
			await agreedAgain(own, { rate: 60 });
		}],
		['the primary gave less, that was agreed to, and then the fees rose', 'CHANGED', async (own) => {
			await agreedLate(own);
			back(own, { price: 0.8 });
			await agreedAgain(own, { rate: 60 });
		}],
		['all of the asset was spent, the primary ended the channel alone, and the fees rose', 'CHANGED', async (own) => {
			await agreedLate(own, true);
			own.says.ends = 'force';
			await own.step();
			delete own.says.ends;
			// So high that less arrives, and low enough that a little of the channel still comes home.
			own.says.rate = 28;
			await own.until(({ leaving }) => { own.chain.mine(); return leaving.waits !== 'FORCED'; });
			assert.ok((await own.page()).confirmedSats > 25000);
		}]
	]) await t.test(`says why less arrives than was agreed to: ${happened}`, async () => {
		const own = await dollars();
		await live(own);
		for (let i = 0; i < 3; i++) await own.step(MINUTE);
		const { leaving } = await own.page();
		assert.deepEqual([leaving.waits, leaving.why], ['LESS', why]);
	});

	await t.test('says why less arrives than was agreed to: somebody else has switched it into an asset since', async () => {
		const own = await opened();
		own.says.primary = false;
		const { leaving } = await own.review();
		await own.agree(leaving);
		back(own, { rate: 60 });
		own.other(START, { quoteId: own.other(QUOTE, { to: ASSET }).quoteId });
		const { leaving: asks } = await own.until((page) => { own.chain.mine(); return page.leaving.waits === 'LESS'; });
		assert.deepEqual([asks.why, asks.leastSats], ['CHANGED', leaving.leastSats]);
	});

	/** After an hour without its primary the owner presses for the end alone, and this goes wrong with it. */
	const pressed = async (fault, where = FORCE) => {
		const own = await dollars();
		const leaving = await agreedLate(own);
		const { force } = (await own.until((page) => page.leaving.force)).leaving;
		assert.ok(force.leastSats < leaving.leastSats);
		own.faults = { get: (at) => (own.events[at - 1].what === where ? fault : undefined) };
		const { error } = await own.force(leaving.requestId, force);
		own.faults = new Map();
		return { own, leaving, force, error };
	};
	for (const fault of ['lost', 'stops before', 'daemon ends before']) await t.test(`a press for the end alone that never arrived sells no asset for less (${fault})`, async () => {
		const { own, leaving } = await pressed(fault);
		back(own, { price: 0.2 });
		let page;
		for (let i = 0; i < 12 && !['LESS', 'SWITCHING'].includes(page?.leaving?.waits); i++) {
			await own.step(MINUTE);
			page = await own.page();
		}
		assert.deepEqual([page.leaving.waits, page.leaving.why, page.leaving.leastSats, own.disk().turns.length], ['LESS', 'PRICE', leaving.leastSats, 1]);
	});
	for (const [fault, where] of [['no answer'], ['stops after'], ['daemon ends after'], ['fails', 'write']]) await t.test(`one that arrived and was not written down asks again before the bitcoin goes (${fault})`, async () => {
		const { own, leaving, force, error } = await pressed(fault, where);
		if (where) assert.equal(error, undefined, 'it is done, so this is no refusal');
		own.boot();
		const { leaving: asks } = await own.until(({ leaving: now }) => { own.chain.mine(); return !now || now.waits === 'LESS'; }, { steps: 200 });
		assert.deepEqual([asks?.why, asks?.leastSats, own.chain.paidTo('bcrt1qowner')], ['UNITS', leaving.leastSats, []]);
		await own.agree({ requestId: leaving.requestId, leastSats: asks.now.leastSats });
		await own.until(({ leaving: after }) => { own.chain.mine(); return !after; }, { steps: 20 });
		const [arrived] = own.chain.paidTo('bcrt1qowner');
		assert.ok(arrived >= force.leastSats, String([arrived, force.leastSats]));
		assert.deepEqual([own.calls(FORCE).length, own.disk().turns.length], [1, 1]);
	});

	await t.test('once the primary has ended the channel alone, the review says what arrives beside the asset, and asks for no offer', async () => {
		const own = await dollars();
		own.says.ends = 'force';
		await own.step();
		delete own.says.ends;
		const asked = own.calls(QUOTE).length;
		const { channel, leaving } = await own.review();
		assert.deepEqual([channel.step, channel.units, leaving.heldSats, leaving.closeSats, leaving.aboutSats, leaving.switchSats, own.calls(QUOTE).length],
			['forced', true, 25000, 0, 24620, undefined, asked]);
		await own.agree(leaving);
		await own.until(({ leaving: now }) => { own.chain.mine(); return !now; }, { steps: 30 });
		const [arrived] = own.chain.paidTo('bcrt1qowner');
		assert.ok(arrived >= leaving.leastSats && arrived <= 25000, String(arrived));
		assert.deepEqual((await own.page()).onChain, [{ ...UNIT, units: '25695' }]);
	});

	/** From a payment in units on the engine keeps the coin beside the channel, for the fee of claiming that on the chain. */
	const keeps = (own) => {
		const [{ txid, vout }] = own.other('GET /utxos');
		own.holds(txid, vout);
		return () => own.lets(txid, vout);
	};
	const mined = (says) => (own) => own.until((page) => { own.chain.mine(); return says(page); }, { steps: 30 });
	const isOver = mined(({ leaving }) => !leaving);

	for (const [inside, wallet] of [['bitcoin', opened], ['an asset', dollars]])
		await t.test(`the review counts a coin that the engine keeps for fees, beside ${inside}`, async () => {
			const own = await wallet();
			const { leaving: { requestId, ...free } } = await own.review();
			keeps(own);
			const { leaving: { requestId: other, ...kept } } = await own.review();
			assert.deepEqual(kept, free);
		});

	await t.test('the last sending waits for a coin that the engine keeps, and takes it once that is let go', async () => {
		const own = await dollars();
		const lets = keeps(own);
		const { leaving } = await own.leave();
		const page = await mined((now) => now.leaving.waits === 'KEPT')(own);
		assert.deepEqual([page.leaving.keptSats, page.leaving.now.aboutSats < leaving.leastSats], [25000, true]);
		for (let i = 0; i < 30; i++) await own.step(MINUTE);
		assert.deepEqual([(await own.page()).leaving.waits, own.chain.paidTo(TO)], ['KEPT', []]);
		lets();
		await isOver(own);
		emptied(own, leaving.leastSats);
		assert.equal(own.calls('POST /utxo/unfreeze').length, 0);
	});

	await t.test('it waits for that coin too where the fees leave nothing else, and there is nothing to agree to then', async () => {
		const own = await dollars({ rate: 16 });
		own.spends();
		const lets = keeps(own);
		const { leaving } = await own.leave();
		const page = await mined(({ leaving: now }) => !now || now.waits === 'KEPT')(own);
		assert.deepEqual([page.leaving?.waits, page.leaving?.keptSats, page.leaving?.now], ['KEPT', 25000, undefined]);
		lets();
		await isOver(own);
		emptied(own, leaving.leastSats);
	});

	await t.test('whoever does not wait for that coin agrees to less, and it stays', async () => {
		const own = await dollars();
		keeps(own);
		await own.leave();
		const { leaving: { requestId, now } } = await mined(({ leaving }) => leaving.waits === 'KEPT')(own);
		await own.agree({ requestId, leastSats: now.leastSats });
		const { confirmedSats } = await isOver(own);
		assert.deepEqual([confirmedSats, own.chain.paidTo(TO)], [25000, [now.aboutSats]]);
	});

	for (const [out, waits] of [[0, 'KEPT'], [1000, 'LESS']])
		await t.test(`once one side has ended the channel, the last sending ${out ? 'asks at once while a payment is still out, whose claim needs' : 'waits for'} such a coin`, async () => {
			const own = await opened();
			keeps(own);
			if (out) {
				own.says.pays = 'PENDING';
				own.pays(own.disk().openings[0].id, out, 'PENDING');
			}
			const { leaving } = await own.review();
			own.says.ends = 'force';
			await own.agree({ requestId: leaving.requestId, leastSats: leaving.leastSats - 10000 });
			await own.step();
			delete own.says.ends;
			const page = await mined((now) => ['KEPT', 'LESS'].includes(now.leaving.waits))(own);
			assert.equal(page.leaving.waits, waits);
		});

	await t.test('what was agreed to while such a coin was not counted still goes out', async () => {
		const own = await dollars();
		keeps(own);
		const { leaving } = await own.review();
		const leastSats = leaving.leastSats - 25000;
		own.writes({ leaving: { ...own.record().leaving, heldSats: leaving.heldSats - 25000, aboutSats: leaving.aboutSats - 25000, leastSats } });
		await own.agree({ requestId: leaving.requestId, leastSats });
		const seen = new Set();
		await mined((page) => { seen.add(page.leaving?.waits); return !page.leaving; })(own);
		assert.ok(!seen.has('LESS') && !seen.has('KEPT'), [...seen].join());
		assert.ok(own.chain.paidTo(TO)[0] >= leastSats);
	});

	await t.test('higher fees are still told apart from such a coin', async () => {
		const own = await opened();
		const { leaving } = await own.leave();
		keeps(own);
		own.says.rate = 60;
		const page = await mined((now) => now.leaving.waits === 'LESS' || now.leaving.waits === 'KEPT')(own);
		assert.deepEqual([page.leaving.waits, page.leaving.why, page.leaving.leastSats], ['LESS', 'FEE', leaving.leastSats]);
		assert.ok(page.leaving.now.aboutSats > page.confirmedSats - 25000, 'the figure to agree to counts it');
	});

	await t.test('the first figure that is asked for at the end counts such a coin too', async () => {
		const asks = async (begin) => {
			const own = await dollars();
			begin(own);
			own.says.primary = false;
			await own.agree((await own.review()).leaving);
			own.says.ends = 'force';
			await own.step();
			delete own.says.ends;
			return (await mined(({ leaving }) => leaving.waits === 'LESS')(own)).leaving;
		};
		const [free, kept] = [await asks(() => {}), await asks(keeps)];
		assert.deepEqual([kept.why, kept.now], ['FIRST', free.now]);
	});

	const MODULES = [['a module that names such a channel', false], ['an older one that does not', true]];
	for (const [module, older] of MODULES)
		for (const [who, ends, step, owedSats, arrivingSats, claimSats] of [['one side', 'force', 'forced', 7800 - 484 - 660, 0, 1300], ['both sides', 'close', 'closed', 0, 7800, 0]])
			await t.test(`with the asset spent, a channel that ${who} ended brings back its bitcoin and no asset, by the word of ${module}`, async () => {
				const own = await dollars({ older });
				own.spends();
				own.says.ends = ends;
				await own.step();
				delete own.says.ends;
				const { channel, leaving, ...page } = await own.review();
				assert.deepEqual([channel.step, channel.units, channel.oursSats, channel.owedSats, page.arrivingSats], [step, false, 7800, owedSats, arrivingSats]);
				const heldSats = 25000 + owedSats + arrivingSats;
				assert.deepEqual([leaving.heldSats, leaving.closeSats], [heldSats, claimSats]);
				await own.agree(leaving);
				await own.until(({ leaving: now }) => { own.chain.mine(); return !now; }, { steps: 30 });
				assert.deepEqual([own.chain.paidTo('bcrt1qowner'), (await own.page()).onChain], [[heldSats - claimSats - 380], []]);
			});

	for (const [module, older] of MODULES)
		await t.test(`an asset that comes home while the module answers is not taken for spent, by the word of ${module}`, async () => {
			const own = await dollars({ older, between: true });
			await agreedLate(own);
			own.says.ends = 'close';
			await own.step();
			let page;
			for (let i = 0; i < 8; i++) page = await own.block();
			assert.deepEqual([page.leaving.waits, page.leaving.why, page.onChain], ['LESS', 'UNITS', [{ ...UNIT, units: '25695' }]]);
		});

	await t.test('says before the press that the fees may take everything', async () => {
		const own = await dollars({ rate: 2 });
		own.says.rate = 80;
		const { leaving } = await own.review();
		assert.ok(leaving.aboutSats > 0);
		own.says.price = 0.1;
		await own.step(3 * MINUTE);
		const { leaving: poor } = await own.review();
		assert.deepEqual([poor.leastSats, poor.aboutSats > 1000], [0, true]);
	});

	await t.test('begun without an amount it stops until one is agreed to', async () => {
		const own = await dollars();
		own.says.primary = false;
		const { leaving } = await own.review();
		assert.equal((await own.agree({ ...leaving, leastSats: 100000 })).error, undefined, 'an amount is as good');
		await own.stay(leaving);
		const again = (await own.review()).leaving;
		await own.agree(again);
		own.says.primary = true;
		for (let i = 0; i < 10; i++) await own.step(MINUTE);
		const page = await own.page();
		assert.deepEqual([page.leaving.waits, page.leaving.why, page.leaving.leastSats, own.disk().turns.length], ['LESS', 'FIRST', null, 1]);
		assert.equal((await own.agree({ requestId: again.requestId, leastSats: null })).leaving.waits, 'LESS', 'that agrees to nothing');
		await own.agree({ requestId: again.requestId, leastSats: page.leaving.now.leastSats });
		await own.block(3);
		await own.block();
		await own.block();
		emptied(own, page.leaving.now.leastSats);
	});

	await t.test('waits for a switch that is under way, and asks before it goes back', async () => {
		const own = await opened();
		await agrees(own);
		const { leaving } = await own.review();
		assert.equal(leaving.leastSats, null);
		assert.deepEqual([(await own.agree(leaving)).leaving.waits, own.record().switching.status], ['SWITCHING', 'agreed']);
		await own.block(3);
		await own.step();
		const page = await own.page();
		assert.deepEqual([page.leaving.waits, page.leaving.why, page.channel.asset.units], ['LESS', 'FIRST', '25695']);
		assert.equal((await own.stay(leaving)).channel.asset.units, '25695', 'it can be left there');
	});

	for (const [units, costSats] of [[0, 4500], [200, 2520]]) await t.test(`with ${units} units left the bitcoin in the channel pays ${costSats} sats of the switch back`, async () => {
		const own = await dollars();
		own.spends(units);
		const { leaving } = await own.review();
		const { heldSats, assetSats, switchSats, aboutSats, leastSats } = leaving;
		assert.deepEqual([heldSats, assetSats, switchSats, aboutSats, leastSats],
			[25000 + 7800 - costSats, -costSats, 4500, 32800 - costSats - 740, 32800 - costSats - 1480 - 4500]);
		await own.agree(leaving);
		await own.until(({ leaving: now }) => { own.chain.mine(); return !now; }, { steps: 20 });
		const arrived = emptied(own, leastSats);
		assert.ok(Math.abs(arrived - aboutSats) < 100, String([arrived, aboutSats]));
		assert.equal(own.calls(FORCE).length, 0);
	});

	await t.test('where that bitcoin does not pay for it, the channel can be ended alone after two days, and what is in it comes home', async () => {
		const own = await dollars();
		own.spends();
		Object.assign(own.says, { quotes: 'SWITCH_FEE_SHORT', lacks: { side: 'wallet', sats: 700 } });
		const { leaving } = await own.review();
		assert.deepEqual([leaving.leastSats, leaving.code], [null, 'SWITCH_FEE_SHORT']);
		await own.agree(leaving);
		let { waits, code, shortSats, force } = (await own.page()).leaving;
		assert.deepEqual([waits, code, shortSats, force], ['OFFER', 'SWITCH_FEE_SHORT', 700, undefined], 'the fee can fall');
		for (let hour = 0; hour < 49; hour++) for (let i = 0; i < 6; i++) await own.step(10 * MINUTE);
		({ force } = (await own.page()).leaving);
		assert.deepEqual([force.why, force.units], ['SHORT', false], 'no asset comes back');

		// The asset module waits for nothing then. The bitcoin that was beside the units comes a day later.
		const { channel, leaving: after } = await own.force(leaving.requestId, force);
		assert.deepEqual([channel.step, channel.units, channel.owedSats > 5000, after.waits], ['forced', false, true, 'FORCED']);
		const page = await own.block(5);
		assert.deepEqual([page.channel?.step, own.chain.paidTo('bcrt1qowner')], ['forced', []]);
		assert.equal((await own.remove()).error, 'CHANNEL_CLOSING');
		await own.until(({ leaving: now }) => { own.chain.mine(); return !now; }, { steps: 20 });
		const arrived = emptied(own, force.leastSats);
		assert.ok(Math.abs(arrived - force.aboutSats) < 100, String([arrived, force.aboutSats]));
	});

	/** The primary ends the channel once the way back has begun, before or after its transaction is in a block. */
	const endedOnTheWay = async (inBlock) => {
		const own = await dollars();
		const { leaving } = await own.review();
		await own.agree(leaving);
		await own.page();
		if (inBlock) await own.block();
		else own.chain.drop(own.disk().turns.at(-1).txid);
		own.says.ends = 'force';
		await own.step();
		own.says.ends = undefined;
		const { channel } = await own.page();
		assert.deepEqual([channel.step, channel.oursSats, channel.owedSats], ['forced', null, null], 'the engine knows only what was there before');
		return { own, leaving };
	};

	await t.test('ended by the primary once the switch is in a block, it goes on with the bitcoin', async () => {
		const { own, leaving } = await endedOnTheWay(true);
		await own.until(({ leaving: now }) => { own.chain.mine(); return !now; }, { steps: 30 });
		assert.deepEqual((await own.page()).onChain, []);
		emptied(own, leaving.leastSats);
	});

	await t.test('ended by the primary before that, the asset comes home, and nobody agreed to the rest alone', async () => {
		const { own, leaving } = await endedOnTheWay(false);
		let page;
		for (let i = 0; i < 12; i++) page = await own.block();
		assert.deepEqual([page.leaving.waits, page.leaving.why, page.onChain], ['LESS', 'UNITS', [{ ...UNIT, units: '25695' }]]);
		assert.ok(page.leaving.now.aboutSats < 25000, JSON.stringify(page.leaving));
		await own.agree({ requestId: leaving.requestId, leastSats: page.leaving.now.leastSats });
		await own.block();
		await own.block();
		emptied(own, page.leaving.now.leastSats);
	});

	await t.test('what nobody can tell the end of is not waited for beyond a week', async () => {
		const own = await opened({ decides: false });
		await agrees(own);
		await own.page();
		own.says.ends = 'force';
		await own.block();
		own.says.ends = undefined;
		const { leaving } = await own.review();
		await own.agree(leaving);
		await own.block(900);
		assert.equal((await own.page()).leaving.waits, 'FORCED');
		assert.equal((await own.remove()).error, 'CHANNEL_CLOSING');
		await own.block(200);
		await own.step(11 * MINUTE);
		assert.deepEqual([(await own.page()).leaving.waits, own.chain.paidTo('bcrt1qowner')], ['UNSURE', []], 'nothing goes by itself');
		await own.stay(leaving);
		await own.send((await own.sendBack()).sending.requestId);
		await own.block();
		assert.equal(own.chain.paidTo('bcrt1qowner').length, 1);
		assert.equal((await own.remove()).error, 'END_UNDECIDED');
		assert.equal((await own.remove({ giveUp: true })).error, undefined);
	});

	await t.test('bitcoin that came back is free after six blocks, also when the module never says which side it was', async () => {
		const own = await opened({ decides: false });
		await agrees(own);
		await own.page();
		own.chain.drop(own.disk().turns.at(-1).txid);
		own.says.ends = 'force';
		await own.step();
		delete own.says.ends;
		await own.until(({ channel }) => { own.chain.mine(); return !channel; });
		const depth = () => own.chain.height() - own.chain.all().at(-1).height + 1;
		while (depth() < 5) await own.block();
		const { channel } = own.other('GET /x/assets/state');
		assert.deepEqual([depth(), channel.closing, (await own.sendBack()).error, (await own.remove()).error], [5, true, 'WALLET_HAS_CHANNELS', 'CHANNEL_CLOSING']);
		await own.block();
		assert.deepEqual([depth(), (await own.remove()).error], [6, 'WALLET_HAS_COINS']);
		const { sending, error } = await own.sendBack();
		assert.equal(error, undefined);
		await own.send(sending.requestId);
		await own.block();
		assert.ok(own.chain.paidTo('bcrt1qowner')[0] > 290000);
		assert.equal((await own.remove()).error, undefined);
	});

	await t.test('of two that ended in the middle of a switch the module shows none, and the asset of the second is waited for', async () => {
		const own = await opened({ decides: false });
		const ended = async () => {
			own.says.ends = 'force';
			await own.block();
			delete own.says.ends;
		};
		// The first is ended before its switch is out, and its bitcoin comes home.
		own.says.turns = 'hangs';
		await agrees(own);
		await ended();
		delete own.says.turns;
		await own.until(({ channel }) => { own.chain.mine(); return !channel; }, { steps: 20 });
		await own.again();
		await own.until(({ channel }) => { own.chain.mine(); return channel?.step === 'open' && channel.theirsSats > 0; }, { steps: 40 });
		await agrees(own);
		await own.page();
		await ended();
		for (let i = 0; i < 4; i++) await own.block(5);
		const { channel, othersClosing, send } = own.other('GET /x/assets/state');
		assert.deepEqual([channel, othersClosing, send.reason], [null, 0, 'SEVERAL_CHANNELS']);
		assert.equal((await own.remove()).error, 'CHANNEL_CLOSING');
	});
});
