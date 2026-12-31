'use strict';

/**
 * Run with: npm test (from server/).
 *
 * The one channel of an asset wallet, against a daemon and a chain that lose
 * requests and answers, end, and change their minds: it opens once, pays its
 * reserve once, and every sat in it can be sent to an address again.
 */
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const { endOf } = require('./asset-close');
const { config } = require('./config');
const { PEER, TO, bench } = require('./fixtures/bench');
const { emptied, often, onlyOnce, takeOut, wherever } = require('./fixtures/lives');
const { box, until } = require('./fixtures/stand-in');
const { chainOf, coinsOn, inMemory, locked, numbered, ours, transaction } = require('./fixtures/stand-in-node');
const { ASSET } = require('./fixtures/stand-in-switch');

const MINUTE = 60000;
const OPEN = 'POST /channel/open-v2';
const DEPOSIT = 300000;
/** Mainnet's, and others whose most a channel of this app can reach. */
const LIMITS = { leastSats: 100000, mostSats: 1000000 };
const SMALLER = { leastSats: 100000, mostSats: 200000 };

const reserved = ({ channel }) => channel?.step === 'open' && channel.theirsSats > 0;

test("an asset wallet's channel", async (t) => {
	mock.timers.enable({ apis: ['Date'], now: 1e12 });
	t.after(() => mock.timers.reset());

	const plainly = async (own) => {
		own.chain.deposit(DEPOSIT);
		const least = await takeOut(own, reserved);
		emptied(own, least);
		const { openings, payments } = own.disk();
		assert.equal(openings.length, 1);
		assert.equal(payments.length, 1);
		assert.ok(own.chain.paidTo(TO)[0] > DEPOSIT * 0.98);
	};
	await t.test('whatever is lost or stops, one channel opens, is paid for once, and is emptied', (t) => wherever(t, {}, plainly));
	await t.test('and when much goes wrong', (t) => often(t, 300, {}, plainly));

	for (const opens of ['unsigned', 'talks']) {
		const hanging = async (own) => {
			own.chain.deposit(DEPOSIT);
			const least = await takeOut(own, ({ channel }) => {
				if (channel?.step !== 'opening') return false;
				own.says.primary = false;
				return true;
			});
			emptied(own, least);
			assert.deepEqual(own.disk().openings, []);
		};
		await t.test(`out of an opening that hangs (${opens}), and its primary is gone`, (t) => wherever(t, { opens }, hanging));
	}

	const alone = async (own) => {
		own.chain.deposit(DEPOSIT);
		const least = await takeOut(own, (page) => {
			if (!reserved(page)) return false;
			own.says.primary = false;
			return true;
		}, { ms: 5 * MINUTE, blocks: 4, force: true, less: true });
		emptied(own, least);
		assert.equal(own.calls('POST /channel/forceclose').length > 0, true);
	};
	await t.test('out of a channel whose primary is gone', (t) => wherever(t, {}, alone));
	await t.test('and when much goes wrong', (t) => often(t, 100, {}, alone));

	await t.test('the primary ends the channel by itself, at any moment', async () => {
		for (const ends of ['close', 'force']) for (let moment = 1; moment < 70; moment += 2) {
			const own = bench();
			own.chain.deposit(DEPOSIT);
			let steps = 0;
			const least = await takeOut(own, (page) => {
				if (++steps === moment) own.says.ends = ends;
				return reserved(page) || page.opening?.waits === 'ENDED';
			}, { less: true });
			assert.ok(emptied(own, least) > DEPOSIT * 0.98, `${ends} at ${moment}`);
			assert.equal(own.disk().openings.length, 1);
		}
	});
});

/** A wallet that has looked at the chain. */
async function started(says, record = {}) {
	const own = bench(says);
	own.writes(record);
	await own.step();
	return own;
}

test('when the channel opens', async (t) => {
	mock.timers.enable({ apis: ['Date'], now: 1e12 });
	t.after(() => mock.timers.reset());
	/** A wallet with one confirmed deposit. */
	const funded = async (says, sats = DEPOSIT, record = {}) => {
		const own = await started(says, record);
		own.chain.deposit(sats);
		own.chain.mine();
		return own;
	};

	await t.test('only when all is there, and the page says what is missing', async () => {
		for (const [waits, says, record = {}, sats = DEPOSIT] of [
			['PRIMARY_AWAY', { primary: false }],
			['PRIMARY_CANNOT', { converts: false }],
			['PRIMARY_SILENT', { converts: null }],
			['PRIMARY_SILENT', { offers: null }],
			['NO_OFFERS', { offers: 0 }],
			['SERVER', { limits: LIMITS, failing: [{ step: 'offers', code: 'PEER_UNREACHABLE' }, { step: 'blocks', code: 'CHAIN_SILENT' }] }],
			['SERVER', { limits: LIMITS, failing: [{ step: 'payouts', code: 'CHAIN_NO_ANSWER' }] }],
			['NO_FEE', { estimated: 31 * MINUTE }],
			['NO_FEE', { rate: 0 }],
			['FEE_HIGH', { rate: 100 }],
			[undefined, {}, { phrasePending: true }],
			[undefined, {}, { primary: null }],
			[undefined, {}, {}, 99999]
		]) {
			const own = await funded(says, sats, record);
			const what = JSON.stringify([says, record, sats]);
			for (let i = 0; i < 20; i++) await own.step(MINUTE);
			assert.equal((await own.page()).opening?.waits, waits, what);
			assert.equal(own.calls(OPEN).length, 0, what);
			own.says = { primary: true };
			own.writes({ phrasePending: false, primary: PEER + '@127.0.0.1:9735' });
			await own.step();
			own.chain.deposit(1000);
			await own.block();
			assert.equal(own.calls(OPEN).length, 1, what);
		}
	});

	await t.test('what the module cannot do stops an opening only where a server without blocks makes the channel worthless', async () => {
		const failing = [{ step: 'blocks', code: 'CHAIN_SILENT' }];
		for (const says of [{ failing }, { limits: LIMITS, failing: [{ step: 'offers', code: 'PEER_UNREACHABLE' }] }]) {
			const own = await funded(says);
			await own.step();
			assert.equal(own.calls(OPEN).length, 1, JSON.stringify(says));
		}
	});

	await t.test('the primary is asked for its offers once a minute', async () => {
		for (const offers of [0, null]) {
			const own = await funded({ offers });
			for (let i = 0; i < 60; i++) {
				await own.step(5000);
				await own.page();
			}
			assert.ok(own.calls('GET /x/assets/assets').length <= 6);
		}
	});

	await t.test('all but the fee and the coin that stays goes in, at one feerate with two bounds', async () => {
		for (const [sats, rate, feerate, amountSats, feeSats] of [
			[100000, 2, 500, 74650, 350],
			[300000, 0.3, 253, 274822, 178],
			[1025500, 2, 500, 1000000, 350],
			[5000000, 2, 500, 1000000, 350],
			[5000000, 900, 100000, 1000000, 70000]
		]) {
			const own = await funded({ rate }, sats);
			await own.step();
			const [{ given }] = own.calls(OPEN);
			const { name, ...body } = given;
			assert.deepEqual(body, { pubkey: PEER, amountSats, finalTaproot: true, fundingFeeratePerkw: feerate, commitmentFeeratePerkw: feerate });
			assert.equal(own.record().opening.key, name, 'its name was written down');
			const { txid } = own.disk().openings[0];
			assert.equal(own.chain.feeOf(txid), feeSats);
			assert.deepEqual(own.chain.get(txid).tx.outs.map(({ value }) => value), [amountSats, sats - amountSats - feeSats]);
		}
	});

	await t.test("under mainnet's rules it fits a first switch, at two rates that the engine takes", async () => {
		for (const [limits, sats, rate, amountSats, feeSats, fundingFeeratePerkw, commitmentFeeratePerkw] of [
			[LIMITS, 153000, 0.3, 127822, 178, 253, 253],
			[LIMITS, 153000, 1, 127822, 178, 253, 253],
			[LIMITS, 153000, 5, 127125, 875, 1250, 1250],
			[LIMITS, 153000, 20, 124500, 3500, 5000, 2500],
			[LIMITS, 1025000, 1, 999822, 178, 253, 253],
			[LIMITS, 1025000, 50, 991250, 8750, 12500, 2500],
			[LIMITS, 1100000, 1, 1000000, 178, 253, 253],
			[LIMITS, 1100000, 50, 1000000, 8750, 12500, 2500],
			[SMALLER, 234000, 1, 208822, 178, 253, 253],
			[SMALLER, 234501, 1, 209323, 178, 253, 253],
			[SMALLER, 300000, 1, 209496, 178, 253, 253],
			[SMALLER, 300000, 50, 209496, 8750, 12500, 2500]
		]) {
			const own = await funded({ rate, limits }, sats);
			await own.step();
			const [{ given: { name, ...body } }] = own.calls(OPEN);
			assert.deepEqual(body, { pubkey: PEER, amountSats, finalTaproot: true, fundingFeeratePerkw, commitmentFeeratePerkw }, `${sats} at ${rate}`);
			assert.equal(own.chain.feeOf(own.disk().openings[0].txid), feeSats);
		}
		for (const [sats, rate, waits, more] of [
			[152999, 1, undefined],
			[153000, 50, 'FEE_HIGH', { feeSats: 8750, mostSats: 7650 }],
			[1025000, 300, 'FEE_HIGH', { feeSats: 52500, mostSats: 51250 }]
		]) {
			const own = await funded({ rate, limits: LIMITS }, sats);
			await own.step();
			const { opening, minSats, maxSats, keptSats } = await own.page();
			assert.deepEqual([minSats, maxSats, keptSats], [153000, 1025000, 25000]);
			assert.deepEqual(opening, waits ? { waits, tries: 0, ...more } : null, `${sats} at ${rate}`);
			assert.equal(own.calls(OPEN).length, 0);
		}
	});

	await t.test('the page says beforehand what will happen', async () => {
		const own = await started();
		own.chain.deposit(DEPOSIT);
		await own.step();
		const plan = { tries: 0, amountSats: 274650, feeSats: 350, keptSats: 25000, reserveSats: 2797, laterSats: 0 };
		assert.deepEqual((await own.page()).opening, { waits: 'BLOCK', ...plan });
		assert.equal((await own.block()).channel.sizeSats, plan.amountSats);
		assert.equal(own.calls(OPEN).length, 1);
	});

	await t.test('it waits for coins that are on their way, six blocks at most', async () => {
		for (const last of [0, 2]) {
			const own = await funded({ primary: false }, 150000);
			const late = own.chain.deposit(200000);
			own.chain.hold(late);
			own.says.primary = true;
			await own.step(MINUTE);
			for (let blocks = 5; blocks > last; blocks--) {
				const { opening } = await own.block();
				assert.deepEqual([opening.waits, opening.blocks, opening.amountSats], ['ARRIVING', blocks, 324490]);
			}
			if (last) own.chain.hold(late, false);
			await own.block();
			const [{ given }] = own.calls(OPEN);
			assert.equal(given.amountSats, last ? 324490 : 124490);
			const page = await own.page();
			assert.equal(page.arrivingSats - (last ? 0 : 200000), 25000 + (last ? 0 : 160));
			own.chain.hold(late, false);
			await own.block(3);
			assert.equal((await own.page()).freeSats, last ? 0 : 200000, 'what came late stays beside it');
		}
	});

	await t.test('it does not wait for coins that it cannot take', async () => {
		const own = await funded({}, 1025600);
		own.chain.hold(own.chain.deposit(200000));
		await own.step();
		assert.equal(own.calls(OPEN)[0].given.amountSats, 1000000);
		const [{ inputs }] = own.disk().openings;
		assert.equal(inputs.length, 1);
	});

	await t.test('a deposit in two parts, and one that is taken back', async () => {
		const own = await funded({}, 60000);
		await own.step();
		assert.equal((await own.page()).opening, null);
		const second = own.chain.deposit(70000);
		await own.step();
		assert.deepEqual([(await own.page()).opening.waits, (await own.page()).opening.amountSats], ['BLOCK', 104490]);
		own.chain.drop(second);
		await own.block();
		assert.equal((await own.page()).opening, null);
		assert.equal(own.calls(OPEN).length, 0);
		own.chain.deposit(70000);
		await own.block();
		assert.equal(own.calls(OPEN)[0].given.amountSats, 104490);
	});

	await t.test('three times by itself, and then when somebody asks', async () => {
		for (const opens of ['refused', 'fails', 'talks', 'unsigned']) {
			const own = await funded({ opens });
			const hangs = opens === 'talks' || opens === 'unsigned';
			for (let tries = 1; tries <= 3; tries++) {
				await own.until(() => own.calls(OPEN).length === tries, { steps: hangs ? 14 : 3 });
				assert.equal(own.record().opening.tries, tries);
				const names = own.calls(OPEN).map(({ given }) => given.name);
				assert.equal(new Set(names).size, tries, 'each try has a name of its own');
				if (hangs) assert.equal((await own.page()).channel.step, 'opening');
			}
			const page = await own.until(({ opening }) => opening?.waits === 'FAILED', { steps: 14 });
			assert.deepEqual([page.confirmedSats, page.channel], [DEPOSIT, null]);
			for (let i = 0; i < 30; i++) await own.step(MINUTE);
			assert.equal(own.calls(OPEN).length, 3, opens);
			assert.equal((await own.sendBack()).sending.status, 'review', 'the coins are free');
			assert.equal((await own.page()).opening.waits, 'FAILED');
			await own.ask(({ coins }) => coins.cancel('w', own.record().sending));
			delete own.says.opens;
			await own.again();
			assert.equal((await own.until(({ channel }) => channel)).channel.step, 'confirming');
			assert.equal(own.disk().openings.length, 1);
		}
	});

	await t.test('it waits while the engine keeps the coins for something else', async () => {
		const own = await funded({ frozen: true });
		await own.step(MINUTE);
		assert.deepEqual([(await own.page()).opening, own.calls(OPEN).length], [null, 0]);
		assert.deepEqual((await own.page()).held, { sats: DEPOSIT, by: 'FEES' });
		delete own.says.frozen;
		await own.step(MINUTE);
		assert.equal(own.calls(OPEN).length, 1);
	});

	await t.test('a new daemon has two minutes to take it up again', async () => {
		const own = await funded({ opens: 'unsigned' });
		for (let i = 0; i < 2; i++) await own.step();
		own.boot();
		for (let i = 0; i < 2; i++) await own.step(MINUTE);
		assert.deepEqual([own.calls(OPEN).length, own.calls('POST /channel/forceclose').length], [1, 0]);
		await own.step();
		await own.step(MINUTE);
		// This one lets the coins go by itself, and nothing is left to be waited for.
		assert.deepEqual([OPEN, 'POST /channel/forceclose', 'POST /utxo/unfreeze'].map((call) => own.calls(call).length), [2, 1, 0]);
	});

	await t.test('the coins of a try that came to nothing are free again', async () => {
		for (const opens of ['talks', 'leaks']) {
			const own = await funded({ opens });
			for (let tries = 1; tries <= 3; tries++) {
				// A new daemon keeps them from an opening for ten minutes, but from no sending.
				await own.until(({ opening }) => own.calls(OPEN).length === tries || assert.equal(opening?.waits ?? 'AGAIN', 'AGAIN'), { steps: 12 });
				// A daemon that ends in the middle of the talk knows of no opening, and the coins stay held.
				if (opens === 'talks') own.boot();
				await own.until(() => own.calls('POST /utxo/unfreeze').length === tries, { steps: 12 });
			}
			assert.ok(!own.log.some((line) => line.includes('INSUFFICIENT_FUNDS')), own.log.join('\n'));
			const { opening, confirmedSats } = await own.page();
			assert.deepEqual([opening.waits, confirmedSats], ['FAILED', DEPOSIT]);
			const { amountSats, feeSats } = (await own.sendBack()).sending;
			assert.equal(amountSats + feeSats, DEPOSIT, opens);
		}
	});

	await t.test('the smallest coins stay beside it, whichever its opening left, and all others can be sent back', async () => {
		const own = bench();
		await own.step();
		for (const sats of [25000, 600000, 500000]) own.chain.deposit(sats);
		await own.block();
		await own.block(3);
		const { channel, confirmedSats, freeSats } = await own.until((page) => page.channel?.step === 'open' && page.channel.theirsSats);
		assert.equal(channel.sizeSats, 1000000);
		assert.ok(freeSats > 95000 && confirmedSats === freeSats + 25000, JSON.stringify([confirmedSats, freeSats]));
		const { sending } = await own.sendBack();
		assert.equal(sending.amountSats + sending.feeSats, freeSats, 'the change of the opening goes');
		await own.send(sending.requestId);
		await own.block();
		// Two small ones do as well as the one, which can go then.
		for (const sats of [15000, 12000]) own.chain.deposit(sats);
		const page = await own.block();
		assert.deepEqual([page.confirmedSats, page.freeSats], [52000, 25000]);
	});

	await t.test('the next try waits for them, also when others would do', async () => {
		const own = await funded({ opens: 'leaks' });
		await own.step();
		own.chain.deposit(200000);
		own.chain.mine();
		delete own.says.opens;
		let page;
		for (let i = 0; i < 12 && !page?.channel; i++) {
			await own.step(MINUTE);
			page = await own.page();
			if (own.calls('POST /utxo/unfreeze').length) continue;
			assert.deepEqual([page.opening.waits, page.freeSats, own.calls(OPEN).length], ['AGAIN', 200000, 1]);
			assert.deepEqual(page.held, { sats: DEPOSIT, by: 'VAIN' });
		}
		assert.ok(page.channel.sizeSats > DEPOSIT + 200000 - 30000, 'none is left beside it');
	});

	await t.test('what the engine keeps for something else is not touched', async () => {
		const own = await funded({ opens: 'leaks' });
		await own.step();
		const other = own.chain.deposit(200000);
		own.chain.mine();
		own.holds(other);
		await own.until(({ opening }) => opening.waits === 'FAILED');
		for (let i = 0; i < 30; i++) await own.step(MINUTE);
		assert.deepEqual([own.calls(OPEN).length, own.calls('POST /utxo/unfreeze').some(({ given }) => given.txid === other)], [3, false]);
		assert.equal((await own.page()).freeSats, DEPOSIT);
	});

	await t.test('what an opening holds is still counted after an earlier sending', async () => {
		const own = bench({ opens: 'unsigned' });
		own.chain.deposit(50000);
		own.chain.mine();
		await own.step();
		await own.send((await own.sendBack()).sending.requestId);
		await own.block();
		assert.deepEqual([(await own.page()).sending.status, (await own.page()).confirmedSats], ['confirmed', 0]);
		own.chain.deposit(DEPOSIT);
		await own.block();
		const { channel, confirmedSats, held } = await own.page();
		assert.deepEqual([channel.step, confirmedSats, held], ['opening', DEPOSIT, { sats: DEPOSIT, by: 'OPENING' }]);
	});

	await t.test('one that is signed at the last moment is not given up', async () => {
		const own = await funded({ opens: 'unsigned' });
		own.before = (what) => { if (what === 'POST /peer/disconnect') delete own.says.opens; };
		await own.until(({ channel }) => channel?.step === 'confirming', { steps: 14 });
		assert.equal(own.calls('POST /channel/forceclose').length, 0);
	});

	await t.test('it is tried again when the primary is back', async () => {
		const own = await funded({ opens: 'talks' });
		await own.step();
		own.says.primary = false;
		const names = () => own.calls(OPEN).length;
		await own.until(({ opening }) => opening?.waits === 'PRIMARY_AWAY', { steps: 12 });
		assert.equal(names(), 1);
		for (let i = 0; i < 60; i++) await own.step(MINUTE);
		own.says = { primary: true };
		await own.step();
		await own.step();
		assert.equal(names(), 2);
	});

	await t.test('one whose answer is lost is asked for again by its name, and is not another try', async () => {
		const own = await funded({ primary: false });
		await own.step();
		own.says.primary = true;
		const asked = () => own.events.filter(({ what }) => what === OPEN).map(({ given }) => given.name);
		own.faults = { get: () => (asked().length < 5 && own.events.at(-1).what === OPEN ? 'lost' : undefined) };
		await own.until(({ channel }) => channel, { steps: 8 });
		assert.deepEqual([asked().length, new Set(asked()).size, own.record().opening.tries], [5, 1, 1]);
	});

	await t.test('not while a sending is looked at or on its way', async () => {
		const own = await funded({ primary: false });
		await own.step();
		const { sending } = await own.sendBack();
		own.says.primary = true;
		await own.step();
		assert.equal((await own.page()).opening.waits, 'REVIEW');
		own.chain.deposit(400000);
		await own.block();
		assert.equal((await own.send(sending.requestId)).sending.status, 'sent');
		await own.step();
		assert.deepEqual([(await own.page()).opening.waits, own.calls(OPEN).length], ['SENDING', 0]);
		await own.block();
		assert.equal(own.calls(OPEN)[0].given.amountSats, 374650);
	});

	await t.test('a review that nobody ends does not hold it back for ever', async () => {
		const own = await funded({ primary: false });
		await own.step();
		await own.sendBack();
		const looked = Date.now();
		own.says.primary = true;
		await own.until(() => own.calls(OPEN).length, { steps: 12 });
		assert.ok(Date.now() - looked > 10 * MINUTE, 'nothing changes under the eyes of somebody');
	});

	await t.test('money that came back goes into no other channel by itself', async () => {
		const own = await funded({});
		await own.step();
		own.says.ends = 'close';
		await own.block(3);
		await own.block();
		own.says.ends = undefined;
		for (let i = 0; i < 20; i++) await own.step(MINUTE);
		const page = await own.page();
		assert.deepEqual([page.opening.waits, page.channel, own.calls(OPEN).length], ['ENDED', null, 1]);
		await own.again();
		await own.step();
		assert.equal(own.calls(OPEN).length, 2);
		assert.equal((await own.block(3)).channel.step, 'open');
	});
});

test('the reserve', async (t) => {
	mock.timers.enable({ apis: ['Date'], now: 1e12 });
	t.after(() => mock.timers.reset());
	const PAY = 'POST /keysend';
	const opened = async (says) => {
		const own = await started(says);
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		return own;
	};

	await t.test('one payment of a hundredth and a little more, once the channel takes payments', async () => {
		const own = await started();
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(2);
		assert.equal(own.calls(PAY).length, 0);
		await own.block();
		const [{ id: channelId }] = own.disk().openings;
		assert.deepEqual(own.calls(PAY).map(({ given }) => given),
			[{ pubkey: PEER, amountSats: 2797, metadata: { chicory_reserve_of: channelId }, name: channelId + ':0' }]);
		for (let i = 0; i < 20; i++) await own.step(MINUTE);
		assert.equal(own.calls(PAY).length, 1);
		const { channel } = await own.page();
		assert.deepEqual([channel.reserve, channel.theirsSats, channel.oursSats], [null, 2797, 271853]);
	});

	await t.test('what fails is tried again later and later, five times, and then when somebody asks', async () => {
		for (const pays of ['FAILED', 'refused']) {
			const own = await opened({ pays });
			const minutes = [];
			for (let minute = 0; minute < 60; minute++) {
				if (own.calls(PAY).length > minutes.length) minutes.push(minute);
				const { reserve } = (await own.page()).channel;
				assert.deepEqual(reserve, { sats: 2797, status: minutes.length === 5 ? 'asks' : 'failed' });
				await own.step(MINUTE);
			}
			assert.deepEqual(minutes, [0, 1, 3, 7, 15], pays);
			await own.again();
			await own.step(1000);
			assert.equal(own.calls(PAY).length, 6);
			assert.equal((await own.page()).channel.reserve.status, 'failed');
			delete own.says.pays;
			await own.until(({ channel }) => channel.theirsSats === 2797, { steps: 3 });
			assert.equal(new Set(own.calls(PAY).map(({ given }) => given.name)).size, own.calls(PAY).length, 'each has a name of its own');
		}
	});

	await t.test('one that is on its way is waited for', async () => {
		const own = await opened({ pays: 'PENDING' });
		for (let i = 0; i < 30; i++) await own.step(MINUTE);
		const { channel } = await own.page();
		assert.deepEqual([own.calls(PAY).length, channel.reserve, channel.payments], [1, { sats: 2797, status: 'paying' }, 1]);
		delete own.says.pays;
		await own.step();
		assert.equal((await own.page()).channel.theirsSats, 2797);
		assert.equal(own.calls(PAY).length, 1);
	});

	await t.test('none is paid into a channel that is left or ends', async () => {
		for (const closes of ['refused', 'hangs']) {
			const own = await opened({ pays: 'FAILED', closes });
			await own.agree((await own.review()).leaving);
			delete own.says.pays;
			for (let i = 0; i < 30; i++) await own.step(MINUTE);
			assert.equal(own.calls(PAY).length, 1);
		}
	});
});

test('the way out', async (t) => {
	mock.timers.enable({ apis: ['Date'], now: 1e12 });
	t.after(() => mock.timers.reset());
	const CLOSE = 'POST /channel/close';
	const FORCE = 'POST /channel/forceclose';
	const PREPARE = 'POST /onchain/sweep/prepare';
	const acts = (own) => [CLOSE, FORCE, PREPARE, 'POST /onchain/sweep/submit', 'POST /channel/open-v2', 'POST /keysend'].map((route) => own.calls(route).length);
	/** A wallet with an open channel whose reserve is paid. */
	const opened = async (says) => {
		const own = await started(says);
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		return own;
	};
	/** One with the least that a channel is opened for. */
	const poor = async () => {
		const own = await started();
		own.chain.deposit(100000);
		await own.block();
		await own.block(3);
		return own;
	};
	const agreed = async (own) => (await own.agree((await own.review()).leaving)).leaving;
	const HELD = 271853 + 25000;

	await t.test('the review says what each step costs, and its sum holds', async () => {
		const own = await opened();
		const before = acts(own);
		const { leaving: { requestId, ...review } } = await own.review();
		assert.deepEqual(review, { status: 'review', address: TO, heldSats: HELD, openSats: 0, closeSats: 360, sendSats: 380,
			aboutSats: HELD - 740, leastSats: HELD - 1480 });
		for (let i = 0; i < 9; i++) await own.step(MINUTE);
		assert.equal((await own.page()).leaving.requestId, requestId);
		assert.deepEqual(acts(own), before, 'and it does nothing');
		await own.step(2 * MINUTE);
		assert.equal((await own.page()).leaving, null, 'an old one goes away');
		assert.deepEqual(await own.agree({ requestId, leastSats: 1 }), { error: 'REVIEW_GONE' });
	});

	await t.test('one that is too old is not agreed to', async () => {
		const own = await opened();
		const { leaving } = await own.review();
		mock.timers.tick(11 * MINUTE);
		assert.deepEqual(await own.agree(leaving), { error: 'REVIEW_OLD' });
		assert.equal((await own.page()).leaving, null);
	});

	await t.test('two windows: the last review counts, and what is agreed to stands', async () => {
		const own = await opened();
		const first = (await own.review()).leaving;
		const second = (await own.review('bcrt1qelsewhere')).leaving;
		assert.deepEqual(await own.agree(first), { error: 'REVIEW_GONE' });
		assert.deepEqual(await own.stay(first), { error: 'REVIEW_GONE' });
		assert.equal((await own.agree(second)).leaving.address, 'bcrt1qelsewhere');
		for (const press of [own.review(), own.sendBack()]) assert.deepEqual(await press, { error: 'ALREADY_LEAVING' });
	});

	await t.test('it is refused for what cannot be done', async () => {
		const own = await opened();
		for (const to of ['bc1qmainnet', '', undefined, { a: 1 }]) assert.deepEqual(await own.review(to ?? null), { error: 'BAD_ADDRESS' });
		const { leaving } = await own.review();
		for (const leastSats of [-1, 1.5, '1', null, undefined]) assert.deepEqual(await own.agree({ ...leaving, leastSats }), { error: 'BAD_AMOUNT' });
		for (const [code, says] of [['NO_FEE', { estimated: 31 * MINUTE }], ['CHANNEL_TROUBLE', { trouble: true }]]) {
			own.says = { primary: true, ...says };
			assert.deepEqual(await own.review(), { error: code });
		}
		const small = await poor();
		small.says.rate = 400;
		assert.deepEqual(await small.review(), { error: 'NOT_WORTH' });
		const none = await started();
		assert.deepEqual(await none.review(), { error: 'NO_CHANNEL' });
	});

	await t.test('while a payment of an ended channel is still out, no coin is taken from its claim', async () => {
		const own = await opened({ pays: 'PENDING' });
		own.pays(own.disk().openings[0].id, 1000, 'PENDING');
		own.says.ends = 'force';
		await own.step();
		await own.until(({ channel }) => { own.chain.mine(); return !channel; }, { steps: 10 });
		own.says.opens = 'leaks';
		await own.again();
		assert.equal(own.calls(OPEN).length, 2);
		// The engine picks its coins anew at each block, also one that this opening had taken.
		for (let i = 0; i < 30; i++) await own.step(MINUTE);
		assert.equal(own.calls('POST /utxo/unfreeze').length, 0);
	});

	await t.test('a coin that pays for claiming a payment is not taken from the engine, and whoever does not wait for it goes on without it', async () => {
		const own = await started({ closes: 'refused' });
		// It is there when the channel opens, which has enough without it.
		const claims = own.chain.deposit(20000);
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		await agreed(own);
		own.says.ends = 'force';
		await own.step();
		own.holds(claims);
		for (let i = 0; i < 4; i++) await own.block();
		for (const waits of ['LESS', 'KEPT']) {
			const { leaving } = await own.page();
			assert.equal(leaving.waits, waits);
			await own.agree({ requestId: leaving.requestId, leastSats: leaving.now.leastSats });
			for (let i = 0; i < 20; i++) await own.step(MINUTE);
		}
		await own.block();
		const page = await own.page();
		assert.deepEqual([page.leaving, page.confirmedSats, own.calls('POST /utxo/unfreeze').length], [null, 20000, 0]);
		// Another channel, once it is asked for, does not take it either.
		await own.again();
		for (let i = 0; i < 20; i++) await own.step(MINUTE);
		assert.equal(own.calls('POST /utxo/unfreeze').length, 0);
	});

	await t.test('no review counts the same money twice', async () => {
		const own = await started({ opens: 'unsent' });
		own.chain.deposit(DEPOSIT);
		await own.block();
		const { channel, leaving } = await own.review();
		assert.equal(channel.step, 'confirming');
		assert.equal(leaving.heldSats, channel.sizeSats, 'what the opening spends is still listed');

		// An end is read as on its way, and all of it is here a moment later.
		const other = await opened({ ends: 'force' });
		assert.equal((await other.page()).channel.step, 'forced');
		for (let i = 0; i < 2; i++) {
			other.chain.mine(1);
			await other.page();
		}
		assert.deepEqual(await other.review(), { error: 'NO_CHANNEL' });
	});

	await t.test('with fees that may take all of it, what they leave still arrives', async () => {
		const own = await poor();
		own.says.rate = 180;
		const { leaving } = await own.review();
		assert.equal(leaving.leastSats, 0);
		assert.ok(leaving.aboutSats > 30000, String(leaving.aboutSats));
		await own.agree(leaving);
		for (let i = 0; i < 4; i++) await own.block();
		assert.equal((await own.page()).leaving, null);
		assert.ok(emptied(own, 0) >= leaving.aboutSats);
		assert.equal(own.calls(PREPARE).length, 1);
	});

	await t.test('a last transaction that can never be made is not tried again and again', async () => {
		const own = await opened({ unfit: true });
		const { requestId } = await agreed(own);
		for (let i = 0; i < 3; i++) await own.block();
		for (let i = 0; i < 90; i++) await own.step(MINUTE);
		assert.deepEqual([(await own.page()).leaving.waits, own.calls(PREPARE).length], ['REFUSED', 1]);
		own.boot();
		for (let i = 0; i < 90; i++) await own.step(MINUTE);
		assert.deepEqual([(await own.page()).leaving.waits, own.calls(PREPARE).length], ['REFUSED', 2], 'a new start is another try');
		// The way that is left.
		delete own.says.unfit;
		await own.stay({ requestId });
		const { sending } = await own.sendBack();
		await own.send(sending.requestId);
		await own.block();
		emptied(own, HELD - 1000);
	});

	await t.test('a coin that falls out of its block at the last moment is waited for', async () => {
		const own = await opened();
		await agreed(own);
		await own.step();
		const { end } = own.disk().openings[0];
		// The first look finds the money home, and the second one is for the last transaction.
		let looks = 0;
		own.after = (what) => {
			if (what === 'POST /wallet/refresh' && ++looks === 2) own.chain.hold(end);
		};
		await own.block();
		await own.step(MINUTE);
		assert.deepEqual([looks, own.calls(PREPARE).length, (await own.page()).leaving.waits], [2, 0, 'CLOSED']);
		own.chain.hold(end, false);
		await own.block();
		await own.block();
		emptied(own, HELD - 1000);
		assert.equal(own.calls(PREPARE).length, 1);
	});

	await t.test('a channel that has gone further than this disk is left alone, and holds back no coins', async () => {
		const own = await opened({ closes: 'refused' });
		const { channel: { sizeSats }, freeSats } = await own.page();
		assert.equal(freeSats, 0);
		const { requestId } = await agreed(own);
		own.says.trouble = true;
		await own.step();
		let page = await own.page();
		assert.deepEqual([page.channel.step, page.channel.sizeSats], ['trouble', sizeSats]);
		assert.deepEqual([page.leaving.waits, page.freeSats, page.confirmedSats], ['TROUBLE', 25000, 25000]);
		await own.stay({ requestId });
		const { sending } = await own.sendBack();
		await own.send(sending.requestId);
		// The primary ends it. The engine goes on saying what it said, and our part lies on the chain.
		own.says.ends = 'force';
		await own.block();
		own.says.ends = undefined;
		await own.block(200);
		page = await own.page();
		assert.deepEqual([page.channel.step, page.confirmedSats, own.chain.paidTo(TO)], ['trouble', 0, [25000 - sending.feeSats]]);
		assert.deepEqual([await own.remove(), own.calls('POST /channel/open-v2').length, own.calls(FORCE).length], [{ error: 'WALLET_HAS_CHANNELS' }, 1, 0]);
	});

	await t.test('of one that the engine says so of no figure is told, and its bitcoin goes out once the primary has ended it', async () => {
		const own = await opened({ closes: 'refused' });
		const { channel: { sizeSats } } = await own.page();
		assert.equal((await agreed(own)).waits, 'CLOSING');
		own.says.lost = true;
		await own.step();
		let page = await own.page();
		const nothing = { sizeSats, oursSats: null, lost: 'bitcoin' };
		const told = ({ channel }) => ({ sizeSats: channel.sizeSats, oursSats: channel.oursSats, lost: channel.lost });
		assert.deepEqual([page.channel.step, told(page), page.channel.theirsSats, page.leaving.waits], ['trouble', nothing, null, 'TROUBLE']);
		// It is not closed from here, and needs no coin beside it.
		for (let i = 0; i < 90; i++) await own.step(MINUTE);
		page = await own.page();
		assert.deepEqual([page.leaving.force, page.confirmedSats, page.freeSats, own.calls(CLOSE).length], [undefined, 25000, 25000, 1]);

		own.says.ends = 'force';
		await own.step();
		page = await own.page();
		assert.deepEqual([page.channel.step, told(page), page.channel.owedSats, page.channel.units, page.leaving.waits], ['forced', nothing, null, false, 'FORCED']);
		await own.until(({ leaving }) => { own.chain.mine(); return !leaving || leaving.waits === 'LESS'; }, { steps: 10 });
		const { leaving } = await own.page();
		if (leaving) await own.agree({ requestId: leaving.requestId, leastSats: leaving.now.leastSats });
		await own.block();
		await own.block();
		assert.ok(emptied(own, 1) > HELD - 5000, String(own.chain.paidTo(TO)));
		await own.block(6);
		assert.deepEqual(await own.remove(), {});
	});

	await t.test('it is not opened, reviewed or removed while nobody knows what is in it', async () => {
		const own = await opened({ lost: true });
		assert.deepEqual([await own.review(), await own.remove()], [{ error: 'CHANNEL_TROUBLE' }, { error: 'WALLET_HAS_CHANNELS' }]);
		await own.again();
		for (let i = 0; i < 20; i++) await own.step(MINUTE);
		assert.equal(own.calls(OPEN).length, 1);
	});

	await t.test('nothing goes out when less would arrive than was agreed to, until that is agreed to', async () => {
		const own = await opened({ closes: 'refused' });
		const { requestId, leastSats } = await agreed(own);
		delete own.says.closes;
		own.says.rate = 5;
		await own.step(MINUTE);
		let { leaving } = await own.page();
		assert.deepEqual(leaving, { status: 'agreed', requestId, address: TO, leastSats, waits: 'LESS', why: 'FEE', now: { aboutSats: HELD - 1850, leastSats: HELD - 3700 } });
		const closes = own.calls(CLOSE).length;
		for (let i = 0; i < 90; i++) await own.step(MINUTE);
		assert.equal(own.calls(CLOSE).length, closes);
		assert.equal((await own.page()).leaving.force, undefined, 'a fee is no reason to end it alone');
		({ leaving } = await own.agree({ requestId, leastSats: leaving.now.leastSats }));
		assert.equal(leaving.leastSats, HELD - 3700);
		await own.step();
		assert.equal((await own.page()).channel.step, 'closed');

		own.says.rate = 20;
		for (let i = 0; i < 3; i++) await own.block();
		({ leaving } = await own.page());
		assert.deepEqual([leaving.waits, leaving.why, own.calls(PREPARE).length], ['LESS', 'FEE', 0], 'nor the last transaction');
		own.says.rate = 5;
		await own.step(MINUTE);
		await own.step(MINUTE);
		assert.ok(own.chain.paidTo(TO)[0] >= HELD - 3700);
		assert.equal((await own.block()).leaving, null);
		const { confirmedSats, opening, sending } = await own.page();
		assert.deepEqual([confirmedSats, opening.waits, sending.status], [0, 'ENDED', 'confirmed']);
	});

	await t.test('it says that less arrives because the channel was ended alone, or something was paid', async () => {
		const own = await opened({ closes: 'refused' });
		await agreed(own);
		own.says.ends = 'force';
		await own.step();
		assert.deepEqual([(await own.page()).channel.step, (await own.page()).leaving.waits], ['forced', 'FORCED']);
		await own.block();
		const { leaving } = await own.block();
		assert.deepEqual([leaving.waits, leaving.why], ['LESS', 'FORCED']);
		assert.equal(leaving.now.aboutSats, HELD - 484 - 660 - 1300 - 380);
		assert.equal(own.calls(PREPARE).length, 0);
		await own.block(100);
		own.boot();
		await own.step();
		assert.equal((await own.page()).leaving.why, 'FORCED');

		// Of a channel from before it, whose end was read longer ago, nothing counts.
		const twice = await opened();
		await agreed(twice);
		for (let i = 0; i < 3; i++) await twice.block();
		assert.equal((await twice.page()).leaving, null);
		twice.chain.deposit(DEPOSIT);
		await twice.block(8);
		await twice.again();
		await twice.block(3);
		twice.says.closes = 'refused';
		await agreed(twice);
		twice.says.ends = 'force';
		await twice.step();
		await twice.block();
		await twice.block(30);
		assert.equal((await twice.page()).leaving.why, 'FORCED');

		const other = await opened({ closes: 'refused' });
		const { requestId } = await agreed(other);
		const [{ id }] = other.disk().openings;
		other.pays(id, 5000);
		await other.step(MINUTE);
		assert.deepEqual([(await other.page()).leaving.waits, (await other.page()).leaving.why], ['LESS', 'SPENT']);
		await other.stay({ requestId });
		assert.equal((await other.page()).leaving, null);
	});

	await t.test('what brings our part home after an end by one side costs too, and the review says so before', async () => {
		const own = await opened();
		own.says.ends = 'force';
		await own.step();
		const { leaving } = await own.review();
		const { heldSats, closeSats, sendSats, aboutSats, leastSats } = leaving;
		assert.deepEqual([heldSats, closeSats, sendSats], [HELD - 484 - 660, 1300, 380]);
		assert.deepEqual([aboutSats, leastSats], [heldSats - 1680, heldSats - 3360]);
		await own.agree(leaving);
		await own.block();
		await own.block();
		assert.deepEqual([(await own.page()).leaving.waits, own.chain.paidTo(TO)], ['SENT', [aboutSats]]);
	});

	await t.test('a payment on its way is not cut', async () => {
		const own = await opened({ pays: 'PENDING' });
		await agreed(own);
		for (let i = 0; i < 90; i++) await own.step(MINUTE);
		const { leaving } = await own.page();
		assert.deepEqual([leaving.waits, leaving.force, own.calls(CLOSE).length], ['PAYMENT', undefined, 0]);
		delete own.says.pays;
		await own.step();
		assert.equal((await own.page()).channel.step, 'closed');
	});

	await t.test('it can be left at each step until the last coins have left', async () => {
		for (const [says, meets, blocks] of [
			[{ opens: 'talks' }, 'OPENING', 0], [{}, 'BLOCKS', 1], [{ pays: 'PENDING' }, 'PAYMENT', 3], [{ closes: 'refused' }, 'CLOSING', 3],
			[{ closes: 'hangs' }, 'CLOSING', 3], [{}, 'CLOSED', 3], [{ network: false }, 'SENT', 4]
		]) {
			const own = await started(says);
			own.chain.deposit(DEPOSIT);
			await own.block();
			if (blocks) await own.block(Math.min(blocks, 3));
			await agreed(own);
			await own.step(MINUTE);
			if (blocks > 3) await own.block();
			if (blocks > 3) await own.step(MINUTE);
			const { leaving, channel } = await own.page();
			assert.equal(leaving.waits, meets);
			const left = await own.stay(leaving);
			if (meets === 'SENT') {
				assert.deepEqual(left, { error: 'ALREADY_SENDING' });
				continue;
			}
			assert.equal(left.leaving, null);
			delete own.says.opens;
			const before = acts(own);
			for (let i = 0; i < 90; i++) await own.step(MINUTE);
			const after = acts(own).slice(0, 4);
			if (meets !== 'OPENING') assert.deepEqual(after, before.slice(0, 4), meets);
			if (meets === 'CLOSED') {
				const { opening, freeSats } = await own.block();
				assert.deepEqual([opening.waits, freeSats > 0], ['ENDED', true], 'the money is here, and nothing more happens by itself');
			} else if (channel.step === 'open') assert.equal((await own.page()).channel.step, 'open');
		}
	});

	await t.test('what was sent before goes on, and the last coins wait for it', async () => {
		const own = await opened();
		own.chain.deposit(50000);
		await own.block();
		const { sending } = await own.sendBack('bcrt1qelsewhere');
		assert.equal(sending.amountSats + sending.feeSats, 50000, 'what stays for the channel stays');
		own.says.network = false;
		await own.send(sending.requestId);
		await agreed(own);
		await own.step(MINUTE);
		await own.block();
		await own.step(MINUTE);
		assert.deepEqual([(await own.page()).leaving.waits, own.calls(PREPARE).length], ['EARLIER', 1]);
		delete own.says.network;
		await own.assets.coins.keep(own.record(), own.rt);
		await own.block();
		await own.step(MINUTE);
		await own.block();
		assert.equal((await own.page()).leaving, null);
		assert.ok(own.chain.paidTo(TO)[0] > HELD - 1480);
		assert.deepEqual(own.chain.paidTo('bcrt1qelsewhere'), [sending.amountSats]);
	});

	await t.test('without an estimate nothing is closed or sent', async () => {
		const own = await opened({ closes: 'refused' });
		await agreed(own);
		own.says = { primary: true, estimated: 31 * MINUTE };
		await own.step(MINUTE);
		const closes = own.calls(CLOSE).length;
		for (let i = 0; i < 5; i++) await own.step(MINUTE);
		assert.deepEqual([(await own.page()).leaving.waits, own.calls(CLOSE).length], ['NO_FEE', closes]);
		own.says = { primary: true };
		await own.step(MINUTE);
		own.says = { primary: true, estimated: 31 * MINUTE };
		await own.block();
		await own.block();
		assert.deepEqual([(await own.page()).leaving.waits, own.calls(PREPARE).length], ['NO_FEE', 0]);
	});

	await t.test('while nobody knows what became of the channel, nothing is sent', async () => {
		const own = await opened();
		await agreed(own);
		own.says.server = false;
		for (let i = 0; i < 5; i++) await own.block();
		assert.deepEqual([(await own.page()).leaving.waits, own.calls(PREPARE).length], ['UNKNOWN', 0]);
		assert.deepEqual([(await own.page()).channel.step, (await own.page()).channel.owedSats], ['closed', null]);
		delete own.says.server;
		await own.step(MINUTE);
		assert.equal(own.calls(PREPARE).length, 1);
	});

	await t.test('that nobody knows it is said only once the server was asked', async () => {
		const own = await opened();
		own.says.ends = 'close';
		const said = async () => {
			const { channel: { step, looks, owedSats }, leaving } = await own.page();
			return [step, looks, owedSats, leaving?.waits];
		};
		assert.deepEqual(await said(), ['closed', true, null, undefined]);
		await own.step();
		assert.deepEqual(await said(), ['closed', undefined, 0, undefined]);
		await agreed(own);
		own.says.server = false;
		// As after a new start of the app.
		own.rt.asset.ends.clear();
		assert.deepEqual(await said(), ['closed', true, null, 'LOOKING']);
		await own.step();
		assert.deepEqual(await said(), ['closed', undefined, null, 'UNKNOWN']);
	});

	await t.test('it is ended alone only when nothing else has worked for an hour', async () => {
		const own = await opened();
		const { requestId, leastSats } = await agreed(await (async () => {
			own.says.primary = false;
			await own.step();
			return own;
		})());
		const none = async (why) => {
			assert.equal((await own.page()).leaving.force, undefined, why);
			assert.deepEqual(await own.force(requestId, { leastSats }), { error: 'FORCE_NOT_NOW' }, why);
		};
		const minutes = async (count) => {
			for (let i = 0; i < count; i++) await own.step(MINUTE);
		};
		await minutes(29);
		own.says = { primary: true, closes: 'hangs' };
		await own.step();
		own.says = { primary: false, closes: 'hangs' };
		await minutes(27);
		await none('not before an hour');
		// Trouble on our side stops the clock, and does not set it back.
		own.says.sees = false;
		await minutes(90);
		assert.deepEqual(await own.page(), { error: 'SERVER_AWAY' });
		own.says.sees = true;
		own.says.estimated = 31 * MINUTE;
		await minutes(90);
		await none('a fee that nobody knows');
		delete own.says.estimated;
		await own.step(MINUTE);
		await own.step(600 * MINUTE);
		await none('a machine that slept');
		const { leaving, channel } = await own.until((page) => page.leaving.force, { steps: 6 });
		assert.equal(channel.step, 'closing');
		assert.deepEqual(leaving.force, { why: 'HOLDS', units: false, aboutSats: HELD - 484 - 660 - 1300 - 380, leastSats: HELD - 484 - 660 - 2600 - 760 });
		assert.deepEqual(await own.force(requestId, { leastSats: leaving.force.aboutSats + 1 }), { error: 'FEE_CHANGED' });
		assert.equal(own.calls(FORCE).length, 0);
		const after = (await own.force(requestId, leaving.force)).leaving;
		assert.deepEqual([after.waits, after.leastSats, own.calls(FORCE).length], ['FORCED', leaving.force.leastSats, 1]);
		for (let i = 0; i < 6; i++) assert.equal((await own.block()).leaving.waits, 'FORCED');
		await own.block();
		await own.block();
		assert.ok(own.chain.paidTo(TO)[0] >= leaving.force.leastSats);
	});

	await t.test("under mainnet's rules an end alone counts the channel's own rate, and what the wallet may add to it", async () => {
		// A tenth of what comes back, where the coins beside the channel have as much.
		for (const [limits, most] of [[LIMITS, 'coins'], [SMALLER, 'tenth']]) {
			const own = await opened({ limits });
			own.says.primary = false;
			await agreed(own);
			const { channel: { oursSats }, confirmedSats, leaving } = await own.until((page) => page.leaving.force, { steps: 70 });
			const claims = 260 + 380;
			const left = oursSats + confirmedSats - 660;
			const adds = { coins: confirmedSats, tenth: Math.ceil(oursSats / 10) };
			assert.equal(Math.min(...Object.values(adds)), adds[most]);
			assert.deepEqual(leaving.force, { why: 'HOLDS', units: false, aboutSats: left - 484 - claims, leastSats: left - 484 - 2 * claims - adds[most] });
			// The engine raises that rate, and says what it is.
			own.says.row = { feeratePerKw: 2500 };
			const { force } = (await own.page()).leaving;
			assert.deepEqual([force.aboutSats, force.leastSats], [left - 2420 - claims, left - 2420 - 2 * claims - adds[most]]);
			const { channel } = await own.force(leaving.requestId, force);
			assert.equal(channel.step, 'forced');
		}
	});

	await t.test('no figure is told by other rules while the module, which says them, has just stopped to answer', async () => {
		const own = await opened({ limits: SMALLER });
		const { minSats, maxSats } = await own.page();
		assert.deepEqual([minSats, maxSats], [153000, 234000]);
		for (const asks of [own.page, own.review]) {
			own.before = (what) => { if (what === 'GET /channels') Object.assign(own.rt.asset, { info: null, ready: false }); };
			assert.deepEqual(await asks(), { error: 'NOT_READY' });
			own.before = undefined;
			await own.step();
			assert.equal((await own.page()).maxSats, 234000);
		}
		assert.equal(own.record().leaving, undefined);
	});

	await t.test('while a switch of the channel is still being signed it does not close, and the wallet asks again by itself', async () => {
		const own = await opened({ closes: 'busy' });
		await agreed(own);
		await own.step();
		assert.deepEqual([(await own.page()).leaving.waits, (await own.page()).channel.step, own.calls(CLOSE).length], ['BUSY', 'open', 1]);
		await own.until(() => own.calls(CLOSE).length === 2, { steps: 6 });
		assert.equal((await own.page()).leaving.waits, 'BUSY');
		own.says.closes = 'refused';
		await own.until(() => own.calls(CLOSE).length === 3, { steps: 6 });
		assert.equal((await own.page()).leaving.waits, 'CLOSING', 'any other refusal is none of that');
		delete own.says.closes;
		await own.until(({ leaving }) => { own.chain.mine(); return !leaving; }, { steps: 10 });
		emptied(own, HELD - 1500);
	});

	await t.test('while the engine only waits for the primary before an end that a payment may need, nothing new is said', async () => {
		const own = await started({ limits: LIMITS });
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		for (const [primary, step] of [[true, 'open'], [false, 'waiting']]) {
			own.says.primary = primary;
			await own.step();
			const plain = await own.page();
			assert.deepEqual([plain.channel.step, plain.channel.waits], [step, undefined]);
			own.says.row = { exit: { waitsFor: 'peer', since: Date.now() - 20 * MINUTE, untilHeight: 999 } };
			assert.deepEqual(await own.page(), plain);
			delete own.says.row;
		}
	});

	await t.test('a new daemon has an hour of its own to find the primary', async () => {
		const own = await opened();
		own.says.primary = false;
		await agreed(own);
		await own.until((page) => page.leaving.force);
		own.boot();
		for (let i = 0; i < 59; i++) await own.step(MINUTE);
		assert.equal((await own.page()).leaving.force, undefined);
		await own.until((page) => page.leaving.force, { steps: 4 });
	});

	await t.test('one that holds bitcoin is not ended alone for want of an offer, however long its primary was away', async () => {
		const own = await opened();
		own.says.primary = false;
		await agreed(own);
		for (let i = 0; i < 49 * 6; i++) await own.step(10 * MINUTE);
		assert.equal((await own.page()).leaving.force.why, 'HOLDS');
		own.boot();
		for (let i = 0; i < 3; i++) await own.step();
		assert.equal((await own.page()).leaving.force, undefined, 'the hour begins anew');
	});

	await t.test('for a run on regtest a setting can shorten that hour, and for no other network', async (t) => {
		config.regtestForceMs = 5 * MINUTE;
		t.after(() => { config.regtestForceMs = 0; });
		for (const [network, offered] of [['regtest', true], ['mainnet', false]]) {
			const own = await opened();
			own.assets.manager.registry.asset().network = network;
			own.says.primary = false;
			await agreed(own);
			for (let i = 0; i < 8; i++) await own.step(MINUTE);
			assert.equal(!!(await own.page()).leaving.force, offered, network);
		}
	});

	await t.test('an ending that is refused changes nothing', async () => {
		const own = await opened();
		own.says.primary = false;
		const { requestId, leastSats } = await agreed(own);
		const { leaving } = await own.until((page) => page.leaving.force);
		own.says.forces = 'refused';
		assert.deepEqual(await own.force(requestId, leaving.force), { error: 'FORCE_REFUSED' });
		assert.equal((await own.page()).leaving.leastSats, leastSats);
		own.says.forces = 'refused, but done';
		assert.equal((await own.force(requestId, leaving.force)).leaving.waits, 'FORCED');
	});

	await t.test('not a channel whose opening waits for blocks', async () => {
		const own = await started();
		own.chain.deposit(DEPOSIT);
		await own.block();
		own.says.primary = false;
		const { requestId } = await agreed(own);
		for (let i = 0; i < 90; i++) await own.step(MINUTE);
		assert.deepEqual((await own.page()).leaving.waits, 'BLOCKS');
		assert.deepEqual(await own.force(requestId, { leastSats: 0 }), { error: 'FORCE_NOT_NOW' });
	});

	await t.test('what is done is not called refused when it cannot be read', async () => {
		const own = await opened({ closes: 'refused' });
		const { leaving } = await own.review();
		own.says.sees = false;
		assert.deepEqual(await own.agree(leaving), { error: 'NO_ANSWER' });
		assert.equal(own.record().leaving.agreed, true);
		assert.deepEqual(await own.stay(leaving), { error: 'NO_ANSWER' });
		assert.equal(own.record().leaving, null);
	});
});

test('a channel that is over', async (t) => {
	mock.timers.enable({ apis: ['Date'], now: 1e12 });
	t.after(() => mock.timers.reset());
	const may = (own, what = 'removed') => own.ask(({ channel }) => channel.refuseUnlessOver(own.record(), what).then(() => undefined));
	const ended = async (ends, says) => {
		const own = await started(says);
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		own.says.ends = ends;
		await own.step();
		return own;
	};

	await t.test('lets the wallet go when its end is six blocks deep, by what its server says now', async () => {
		const own = await started();
		assert.equal(await may(own), undefined);
		own.chain.deposit(DEPOSIT);
		await own.block();
		assert.deepEqual(await may(own), { error: 'WALLET_HAS_CHANNELS' });
		const closed = await ended('close');
		for (let blocks = 0; blocks < 6; blocks++) {
			assert.deepEqual(await may(closed), { error: 'CHANNEL_CLOSING' }, String(blocks));
			closed.chain.mine();
		}
		assert.equal(await may(closed), undefined);
		closed.says.server = false;
		assert.deepEqual(await may(closed), { error: 'CHANNELS_UNKNOWN' }, 'what was known before does not count');
		delete closed.says.server;
		const { end } = closed.disk().openings[0];
		const { tx } = closed.chain.get(end);
		closed.chain.drop(end);
		assert.deepEqual(await may(closed), { error: 'CHANNEL_CLOSING' }, 'taken back');
		closed.chain.send(tx);
		closed.chain.mine(5);
		assert.deepEqual(await may(closed), { error: 'CHANNEL_CLOSING' }, 'and begun again');
		closed.chain.mine();
		assert.equal(await may(closed), undefined);
	});

	await t.test('and when what one side alone left to us is six blocks deep too', async () => {
		const own = await ended('force', { sweeps: false });
		await own.block(20);
		assert.deepEqual(await may(own), { error: 'CHANNEL_CLOSING' });
		assert.deepEqual([(await own.page()).channel.step, (await own.page()).channel.owedSats], ['forced', 271853 - 484 - 660]);
		delete own.says.sweeps;
		await own.step();
		await own.block(5);
		assert.deepEqual(await may(own), { error: 'CHANNEL_CLOSING' });
		assert.equal((await own.page()).channel, null, 'the money is here before that');
		await own.block();
		assert.equal(await may(own), undefined);
		await own.block(100);
		assert.equal(await may(own), undefined, 'the engine calls it closed by now');
	});

	await t.test('says what its end waits for beside blocks, for how long by now, and how much a coin for that has to have', async () => {
		const own = await ended('force', { limits: LIMITS, sweeps: false });
		const waits = async (row) => {
			own.says.row = row;
			return (await own.page()).channel.waits;
		};
		const exit = (waitsFor, ms) => ({ exit: { waitsFor, since: Date.now() - ms } });
		assert.equal(await waits(), undefined);
		assert.deepEqual(await waits(exit('coin', MINUTE)), { code: 'EXIT_COIN_SHORT', sinceMs: MINUTE, helpSats: 5000 });
		assert.deepEqual(await waits(exit('package', 90 * MINUTE)), { code: 'EXIT_FEES_HIGH', sinceMs: 90 * MINUTE });
		assert.equal(await waits(exit('server', 9 * MINUTE)), undefined);
		assert.deepEqual(await waits(exit('server', 10 * MINUTE)), { code: 'CHAIN_NO_ANSWER', sinceMs: 10 * MINUTE });
		own.says.rate = 20;
		await own.step(MINUTE);
		assert.equal((await waits(exit('coin', 0))).helpSats, 14000);

		// Once the end is in a block the engine says it of each output, and not since when.
		await own.block();
		const output = (waitsFor) => ({ closeStatus: { over: false, outputs: [{ kind: 'balance', waitsFor }] } });
		assert.equal(await waits(output('server')), undefined);
		for (let i = 0; i < 9; i++) await own.step(MINUTE);
		assert.equal(await waits(output('server')), undefined);
		await own.step(MINUTE);
		assert.deepEqual(await waits(output('server')), { code: 'CHAIN_NO_ANSWER', sinceMs: 10 * MINUTE });
		assert.deepEqual(await waits(output('coin')), { code: 'EXIT_COIN_SHORT', sinceMs: 0, helpSats: 14000 });
		assert.equal(await waits(output('time')), undefined);
		assert.equal(await waits(output('server')), undefined, 'and it counts anew');
	});

	await t.test('needs no second coin once one that is enough for its end is on its way', async () => {
		const own = await ended('force', { limits: LIMITS, sweeps: false });
		await own.block();
		own.says.row = { closeStatus: { over: false, outputs: [{ kind: 'balance', waitsFor: 'coin' }] } };
		const comes = async () => {
			const { code, helpSats, ...waits } = (await own.page()).channel.waits;
			assert.deepEqual([code, helpSats], ['EXIT_COIN_SHORT', 5000]);
			return waits.comes;
		};
		assert.equal(await comes(), undefined, 'what lies beside the channel is confirmed, and the engine did not take it');
		const first = own.chain.deposit(3000);
		own.chain.deposit(1999);
		assert.equal(await comes(), undefined, 'a sat too little');
		own.chain.deposit(1000);
		assert.equal(await comes(), true, 'together they are enough');
		own.holds(first);
		assert.equal(await comes(), undefined, 'the engine keeps that one for something else');
		own.lets(first);
		assert.equal(await comes(), true);
		await own.block();
		assert.equal(await comes(), undefined, 'a block has it, and still the engine says that none pays');
	});

	await t.test('is not over while something of it still needs a coin of the wallet, and its coins do not go away', async () => {
		const own = await started();
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		const { leaving } = await own.review();
		own.says.closes = 'refused';
		await own.agree(leaving);
		own.says.ends = 'force';
		await own.step();
		own.says.row = { closeStatus: { over: false, outputs: [{ kind: 'balance' }, { kind: 'htlc', waitsFor: 'coin' }] } };
		for (let i = 0; i < 5; i++) await own.block();
		let page = await own.page();
		assert.deepEqual([page.channel.step, page.channel.owedSats, page.channel.waits.code, page.leaving.waits], ['forced', 0, 'EXIT_COIN_SHORT', 'FORCED']);
		assert.equal(own.calls('POST /onchain/sweep/prepare').length, 0);
		own.says.row = undefined;
		await own.step(MINUTE);
		page = await own.page();
		assert.notEqual(page.leaving.waits, 'FORCED');
		assert.equal(page.channel, null);
	});

	await t.test('a payment that was on its way can come back late, but not once the engine has nothing more to wait for', async () => {
		const own = await started({ pays: 'PENDING' });
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		own.says.ends = 'force';
		await own.step();
		await own.block();
		await own.block(20);
		assert.deepEqual(await may(own), { error: 'PAYMENT_LATE' });
		own.says.row = { closeStatus: { over: true, outputs: [] } };
		assert.equal(await may(own), undefined);
		own.says.row = { closeStatus: { over: false, outputs: [] } };
		assert.deepEqual(await may(own), { error: 'PAYMENT_LATE' });
		own.chain.mine(4320);
		assert.equal(await may(own), undefined);
	});

	await t.test('its coins can be sent after one block', async () => {
		const own = await ended('close');
		assert.deepEqual(await own.sendBack(), { error: 'CHANNEL_CLOSING' });
		await own.block();
		const { sending } = await own.sendBack();
		assert.equal(sending.amountSats + sending.feeSats, 271853 + 25000);
	});

	await t.test('what is held after it is held for its end under the rules of mainnet, and else for a fee', async () => {
		for (const [limits, by] of [[{ leastSats: 1, mostSats: 2 }, 'END'], [undefined, 'FEES']]) {
			const own = await ended('close', { limits });
			await own.block();
			const [{ txid, vout }, other] = coinsOn(own.chain).sort((a, b) => a.valueSats - b.valueSats);
			assert.equal((await own.page()).held, null);
			own.holds(txid, vout);
			const { held, freeSats, confirmedSats } = await own.page();
			assert.deepEqual([held, freeSats], [{ sats: confirmedSats - other.valueSats, by }, other.valueSats]);
			own.holds(other.txid, other.vout);
			assert.deepEqual((await own.page()).held, { sats: confirmedSats, by });
			assert.deepEqual(await own.sendBack(), { error: 'COINS_HELD' });
			assert.equal(own.calls('POST /onchain/sweep/prepare').length, 0);
			await own.block(5);
			assert.equal((await own.page()).held.by, 'FEES', 'six blocks are the end of it');
		}
	});

	await t.test('the coin that stays beside a channel is not called held', async () => {
		const own = await started();
		own.chain.deposit(DEPOSIT);
		await own.block();
		await own.block(3);
		const [{ txid, vout }] = coinsOn(own.chain);
		own.holds(txid, vout);
		const { held, freeSats, confirmedSats } = await own.page();
		assert.deepEqual([held, freeSats, confirmedSats], [null, 0, 25000]);
		assert.deepEqual(await own.sendBack(), { error: 'NO_COINS' });
	});

	await t.test('beside one that opens nothing is sent', async () => {
		const own = await started({ opens: 'talks' });
		own.chain.deposit(DEPOSIT);
		await own.block();
		assert.deepEqual(await own.sendBack(), { error: 'CHANNEL_OPENING' });
	});
});

test('what the chain says of an end', async (t) => {
	/** A channel of 100,000 sats on a chain, and what is asked about it. */
	const channel = (localBalanceSats, state) => {
		const chain = chainOf(inMemory());
		const funding = transaction([{ txid: chain.deposit(200000), vout: 0 }], [[ours('change'), 90000], [locked('channel'), 100000]]);
		chain.send(funding);
		const spend = (from, vout, ...outputs) => {
			const tx = transaction([{ txid: from.getId(), vout }], outputs);
			assert.ok(chain.send(tx));
			return tx;
		};
		const row = { state, fundingTxid: funding.getId(), fundingOutputIndex: 1, localBalanceSats };
		const ask = async (questions) => questions.map(([method, ...params]) => chain.answer(method, params));
		const read = (own) => endOf(ask, row, new Set(own.map((tx) => tx.getId())), row.module);
		return { chain, funding, spend, row, end: async (...own) => { const { height, ...rest } = await read(own); return rest; }, at: async (...own) => (await read(own)).height };
	};
	const plain = { units: false, turned: false, unsure: false };
	const none = { ...plain, depth: 0, owedSats: 50000, txids: [], alone: null };
	const together = { ...plain, alone: false, owedSats: 0 };

	await t.test('closed together, it is home when the wallet has the transaction that spends it', async () => {
		const { chain, funding, spend, end } = channel(50000, 'CLOSED');
		assert.deepEqual(await end(), none);
		const change = spend(funding, 0, [ours('elsewhere'), 89000]);
		assert.deepEqual(await end(change), none, 'another output of the same transaction is no end');
		const close = spend(funding, 1, [ours('back'), 49800], [locked('primary'), 50000]);
		assert.deepEqual(await end(close), { ...together, depth: 0, txids: [close.getId()] });
		chain.mine(3);
		assert.deepEqual(await end(close), { ...together, depth: 3, txids: [close.getId()] });
		assert.deepEqual(await end(), { ...together, depth: 0, owedSats: 50000, txids: [close.getId()] }, 'a transaction that the wallet does not have');
	});

	await t.test('without anything of ours in it, the block is enough', async () => {
		const { chain, funding, spend, end } = channel(999, 'CLOSED');
		spend(funding, 1, [locked('primary'), 99000]);
		chain.mine();
		assert.equal((await end()).depth, 1);
	});

	// It is judged by the chain, whatever word the engine has for it.
	for (const state of ['FORCE_CLOSED', 'CLOSED']) await t.test('ended alone, it is home when all that is ours has come, and as deep as the last of it: ' + state, async () => {
		const { chain, funding, end, at } = channel(50000, state);
		assert.equal(await at(), undefined);
		const send = (from, vout, ...outputs) => transaction([{ txid: from.getId(), vout }], outputs);
		const commitment = numbered(send(funding, 1, [locked('a'), 330], [locked('b'), 330], [locked('late'), 20000], [locked('ours'), 28840], [locked('primary'), 50000]));
		const first = send(commitment, 2, [ours('first'), 19000]);
		const second = send(commitment, 3, [ours('second'), 28000]);
		const alone = (depth, owedSats, ...txs) => ({ ...plain, alone: true, depth, owedSats, txids: txs.map((tx) => tx.getId()) });
		chain.send(commitment);
		chain.mine(2);
		assert.deepEqual(await end(), alone(0, 48840, commitment));
		chain.send(send(commitment, 4, [locked('away'), 49000]));
		chain.send(first);
		chain.mine();
		assert.deepEqual(await end(first), alone(0, 28840, commitment, first));
		chain.send(second);
		assert.deepEqual(await end(first, second), alone(0, 0, commitment, second, first));
		chain.mine(4);
		assert.equal((await end(first, second)).depth, 4);
		assert.equal((await end(second)).depth, 0);
		assert.equal(await at(first, second), chain.get(commitment.getId()).height, 'the block of the end itself, whenever our part came');
	});

	for (const [localSats, payment] of [[20000, 45000], [50000, 20000]]) await t.test(`a payment of ${payment} sats that comes back before our part is not taken for it`, async () => {
		const { chain, funding, end } = channel(localSats, 'FORCE_CLOSED');
		const send = (from, vout, ...outputs) => transaction([{ txid: from.getId(), vout }], outputs);
		const owedSats = localSats - 500 - 660;
		const commitment = numbered(send(funding, 1, [locked('a'), 330], [locked('b'), 330], [locked('payment'), payment], [locked('ours'), owedSats],
			[locked('primary'), 98840 - payment - owedSats]));
		const claim = send(commitment, 2, [ours('payment'), payment - 1000]);
		const part = send(commitment, 3, [ours('ours'), owedSats - 1000]);
		chain.send(commitment);
		chain.send(claim);
		chain.mine(5);
		const alone = (depth, still, ...txs) => ({ ...plain, alone: true, depth, owedSats: still, txids: txs.map((tx) => tx.getId()) });
		assert.deepEqual(await end(claim), alone(0, owedSats, commitment));
		chain.send(part);
		assert.deepEqual(await end(claim, part), alone(0, 0, commitment, part), 'it is not in a block yet');
		chain.mine(2);
		assert.deepEqual(await end(claim, part), alone(2, 0, commitment, part));
	});

	/** One side's own ending of a channel in this transaction: two small outputs, ours and the other one's. */
	const ending = (from, vout = 0) => numbered(transaction([{ txid: from.getId(), vout }], [[locked('a'), 330], [locked('b'), 330], [locked('ours'), 40000], [locked('primary'), 58000]]));

	await t.test('units are home when the asset module waits for nothing more, or after a week without its word', async () => {
		const { chain, funding, row, end } = channel(7800, 'FORCE_CLOSED');
		Object.assign(row, { auxiliary: true, module: { settled: false } });
		const units = (depth, more) => ({ units: true, turned: false, unsure: false, alone: true, depth, owedSats: null, ...more });
		assert.deepEqual(await end(), { ...units(0), alone: null, txids: [] });
		const over = ending(funding, 1);
		chain.send(over);
		chain.mine(1007);
		assert.deepEqual(await end(), units(0, { txids: [over.getId()] }));
		row.module = { settled: true, lies: true };
		assert.deepEqual(await end(), units(1007, { txids: [over.getId()], owedSats: 0 }));
		row.module = { settled: false };
		chain.mine();
		assert.deepEqual(await end(), units(1008, { txids: [over.getId()], owedSats: 0, unsure: true }));
	});

	await t.test('of a channel whose units are spent the bitcoin still has to come, whatever the asset module says', async () => {
		const { chain, funding, row, end } = channel(7106, 'FORCE_CLOSED');
		Object.assign(row, { auxiliary: true, module: { settled: true, lies: false } });
		const over = numbered(transaction([{ txid: funding.getId(), vout: 1 }], [[locked('a'), 330], [locked('b'), 330], [locked('ours'), 5720], [locked('primary'), 92893]]));
		const bitcoin = (depth, owedSats, ...txs) => ({ ...plain, alone: true, depth, owedSats, txids: txs.map((tx) => tx.getId()) });
		chain.send(over);
		chain.mine(140);
		assert.deepEqual(await end(), bitcoin(0, 5719, over));
		const claim = transaction([{ txid: over.getId(), vout: 2 }], [[ours('claim'), 4250]]);
		chain.send(claim);
		chain.mine(2);
		assert.deepEqual(await end(claim), bitcoin(2, 0, over, claim));
		row.localBalanceSats = 1500;
		assert.deepEqual(await end(), bitcoin(142, 0, over), 'what is worth nothing is not waited for');
		Object.assign(row, { localBalanceSats: 7106, module: { settled: true, lies: true } });
		assert.deepEqual(await end(), { ...bitcoin(142, 0, over), units: true }, 'the wallet does not list what brings units home');
	});

	await t.test('closed together it brings units while the asset module waits for them, has them or cannot say, and else bitcoin', async () => {
		const { chain, funding, spend, row, end } = channel(7106, 'CLOSED');
		row.auxiliary = true;
		const close = spend(funding, 1, [ours('back'), 7100], [locked('primary'), 92000]);
		chain.mine(2);
		const says = async (module, ...own) => {
			row.module = module;
			const { units, depth, owedSats } = await end(...own);
			return [units, depth, owedSats];
		};
		assert.deepEqual(await says({ settled: false, lies: false }), [true, 0, null]);
		assert.deepEqual(await says({ settled: true, lies: true }), [true, 2, 0]);
		assert.deepEqual(await says({ settled: true, lies: null }), [true, 2, 0]);
		assert.deepEqual(await says({ settled: true, lies: false }), [false, 0, 7106]);
		assert.deepEqual(await says({ settled: true, lies: false }, close), [false, 2, 0]);
	});

	for (const [direction, turned, units] of [['to-asset', true, true], ['to-asset', false, false], ['to-plain', true, false], ['to-plain', false, true]]) {
		await t.test(`in the middle of a switch ${direction} the chain decides what comes back: ${turned ? 'what it brought' : 'what was there'}`, async () => {
			const { chain, funding, row, end } = channel(42000, 'FORCE_CLOSED');
			const turn = transaction([{ txid: funding.getId(), vout: 1 }], [[locked('turned'), 100000], [locked('change'), 5000]]);
			Object.assign(row, { auxiliary: direction === 'to-plain', module: { settled: false }, conversion: { state: 'funded', direction, candidateTxid: turn.getId() } });
			assert.deepEqual([(await end()).units, (await end()).depth], [null, 0], 'nothing is decided');
			if (turned) {
				chain.send(turn);
				assert.deepEqual([(await end()).alone, (await end()).owedSats], [null, null], 'the switch itself is no end, and brings what the engine does not say');
			}
			const over = turned ? ending(turn) : ending(funding, 1);
			chain.send(over);
			chain.mine(2);
			const came = transaction([{ txid: over.getId(), vout: 2 }], [[units ? locked('home') : ours('home'), 39000]]);
			assert.deepEqual([(await end()).units, (await end()).depth], [units, 0], 'our part is not here yet');
			chain.send(came);
			chain.mine(3);
			const { depth, alone, owedSats } = await end(...(units ? [] : [came]));
			assert.deepEqual([depth, alone, owedSats], units ? [0, true, null] : [3, true, 0]);
			row.module = { settled: true, lies: units };
			assert.equal((await end(...(units ? [] : [came]))).depth, units ? 5 : 3);
			row.module = { settled: false };
			chain.mine(1003);
			const late = await end();
			assert.deepEqual([late.depth >= 1008, late.unsure], [true, true], 'nobody waits for ever');
		});
	}

	for (const auxiliary of [false, true]) await t.test(`of one that went further than this disk nobody knows what comes back until it is here, ${auxiliary ? 'and no units do' : 'in bitcoin'}`, async () => {
		const lost = () => {
			const made = channel(0, 'FORCE_CLOSED');
			Object.assign(made.row, { auxiliary, localDataLoss: true, module: { settled: false, lies: null } });
			return made;
		};
		const { chain, funding, row, end } = lost();
		assert.deepEqual(await end(), { ...none, owedSats: null });
		const over = ending(funding, 1);
		chain.send(over);
		chain.mine(1007);
		const told = (depth, owedSats, ...txs) => ({ ...plain, alone: true, depth, owedSats, txids: txs.map((tx) => tx.getId()) });
		assert.deepEqual(await end(), told(0, null, over));
		const claim = transaction([{ txid: over.getId(), vout: 2 }], [[ours('claim'), 39000]]);
		chain.send(claim);
		assert.deepEqual(await end(claim), told(0, 0, over, claim), 'it is not in a block yet');
		chain.mine(3);
		assert.deepEqual(await end(claim), told(3, 0, over, claim));
		// Without it nobody waits for ever, and not at all once the engine says that nothing is left.
		assert.deepEqual(await end(), { ...told(1010, 0, over), unsure: true });
		row.closeStatus = { over: true, outputs: [] };
		assert.deepEqual(await end(), told(1010, 0, over));

		// Nor does anybody wait where the engine sees the end and cannot tell what of it is ours.
		const { chain: another, funding: gone, row: untold, end: seen } = lost();
		const alone = ending(gone, 1);
		another.send(alone);
		untold.closeStatus = { over: false, outputs: [{ kind: 'balance' }] };
		assert.deepEqual(await seen(), told(0, null, alone));
		untold.closeStatus = { over: false };
		assert.deepEqual(await seen(), { ...told(0, 0, alone), unsure: true });
		another.mine(2);
		assert.deepEqual(await seen(), { ...told(2, 0, alone), unsure: true });

		const { chain: other, funding: from, spend, end: closed } = lost();
		const close = spend(from, 1, [ours('back'), 49800], [locked('primary'), 50000]);
		other.mine(2);
		assert.deepEqual(await closed(), { ...together, depth: 0, owedSats: null, txids: [close.getId()] });
		assert.deepEqual(await closed(close), { ...together, depth: 2, txids: [close.getId()] });
	});

	await t.test('a server that is wrong or says nothing is not believed', async () => {
		const { funding } = channel(50000, 'CLOSED');
		const row = { state: 'CLOSED', fundingTxid: 'ab'.repeat(32), fundingOutputIndex: 1, localBalanceSats: 50000 };
		await assert.rejects(endOf(async () => [{ height: 100 }, funding.toHex()], row, new Set()), /Another transaction/);
		await assert.rejects(endOf(async () => { throw new Error('no answer'); }, row, new Set()));
	});
});

test('through the server, with a new start in the middle', { timeout: 240000 }, async (t) => {
	const own = await (await box(t)).run();
	const { chain, standIn } = own;
	standIn.says({ chain: true, primary: true });
	const { id } = (await own.make({ primary: PEER + '@127.0.0.1:9735' })).body.result.wallet;
	await own.reaches(id, 'ready');
	const ask = (method, route, body) => own.ask(method, `/${id}${route}`, body);
	const page = (what, says) => until(async () => {
		const { result } = (await ask('GET', '/coins')).body;
		return result && says(result) && result;
	}, what);
	const restart = async () => {
		await own.app.stop();
		await own.run();
		await own.reaches(id, 'ready');
	};
	chain.deposit(DEPOSIT);
	chain.mine();
	await page('its coins', ({ confirmedSats }) => confirmedSats === DEPOSIT);
	await new Promise((resolve) => setTimeout(resolve, 6000));
	assert.equal(standIn.asked(id).includes('POST /channel/open-v2'), false, 'the words are not written down');
	await ask('POST', '/phrase-saved');
	await page('its channel', ({ channel }) => channel?.step === 'confirming');
	await restart();
	chain.mine(3);
	await page('its reserve', ({ channel }) => channel?.theirsSats === 2797);
	assert.deepEqual((await ask('POST', '/stop')).body.error.code, 'WALLET_HAS_CHANNELS');
	assert.deepEqual((await own.remove(id)).body.error.code, 'WALLET_HAS_CHANNELS');

	// Into an asset, and from there all the way out.
	const { switching } = (await ask('POST', '/switch', { to: ASSET })).body.result;
	assert.equal((await ask('POST', '/switch/confirm', switching)).status, 200);
	await page('its switch', ({ channel }) => channel?.step === 'switching');
	await restart();
	chain.mine(3);
	const { channel: { asset } } = await page('its asset', ({ channel }) => channel?.step === 'open' && channel.asset);
	assert.equal(asset.units, switching.gets.units);
	const { leaving } = (await ask('POST', '/leaving', { address: TO })).body.result;
	assert.ok(leaving.assetSats > 0 && leaving.leastSats > 0);
	assert.equal((await ask('POST', '/leaving/confirm', leaving)).body.result.leaving.status, 'agreed');
	await page('its way back', ({ channel, leaving: { waits } }) => channel?.step === 'switching' && waits === 'SWITCHING');
	await restart();
	chain.mine(3);
	await page('its end', ({ channel }) => channel?.step === 'closed');
	await restart();
	chain.mine();
	await page('its last transaction', ({ sending }) => sending?.status === 'sent');
	await restart();
	chain.mine();
	const { sending, channel, confirmedSats } = await page('the end of it all', (now) => !now.leaving);
	assert.deepEqual([sending.status, channel, confirmedSats], ['confirmed', null, 0]);
	assert.deepEqual(chain.paidTo(TO), [sending.amountSats]);
	assert.ok(sending.amountSats >= leaving.leastSats);
	assert.deepEqual((await own.remove(id)).body.error.code, 'CHANNEL_CLOSING');
	chain.mine(5);
	assert.equal((await own.remove(id)).status, 200);
	const times = (line) => standIn.asked(id).filter((one) => one === line).length;
	assert.deepEqual([times('POST /channel/open-v2'), times('POST /x/assets/switch/start')], [1, 2]);
});
