'use strict';

/**
 * Run with: npm test (from server/).
 *
 * The coins of an asset wallet: an address only for a wallet whose words are
 * written down and that has a primary, what has arrived, and all of it sent
 * away in one transaction that is reviewed first and never becomes two,
 * whichever answer is lost.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { box, until } = require('./fixtures/stand-in');

const PRIMARY = '02' + '11'.repeat(32) + '@127.0.0.1:9735';
const TO = 'bcrt1qsomewhere';
const PREPARE = 'POST /onchain/sweep/prepare';
const code = (answer) => [answer.status, answer.body.error?.code];

/** An app whose asset wallet is ready and has these coins. */
async function holding(t, coins = [{ sats: 100000 }, { sats: 50000 }]) {
	const own = await (await box(t)).run();
	own.standIn.says({ coins });
	const { id } = (await own.make({ primary: PRIMARY })).body.result.wallet;
	await own.reaches(id, 'ready');
	const ask = (method, route, body) => own.ask(method, `/${id}${route}`, body);
	const wallet = {
		own, id, ask,
		says: (answers) => own.standIn.says({ coins, ...answers }),
		read: () => ask('GET', '/coins'),
		/** What it holds, once it can say it. */
		knows: () => until(async () => (await ask('GET', '/coins')).body.result, 'its coins'),
		review: (address = TO) => ask('POST', '/sending', { address }),
		send: (requestId) => ask('POST', '/sending/confirm', { requestId }),
		cancel: (requestId) => ask('POST', '/sending/cancel', { requestId }),
		sent: () => own.standIn.sent(id),
		prepared: () => own.standIn.asked(id).filter((line) => line === PREPARE).length,
		restart: async () => {
			await own.app.stop();
			await own.run();
			await own.reaches(id, 'ready');
		}
	};
	await wallet.knows();
	return wallet;
}

test("an asset wallet's coins", { concurrency: 8 }, async (t) => {
	t.test('no address before the words are written down and a primary is named', async (t) => {
		const own = await (await box(t)).run();
		const { id } = (await own.make()).body.result.wallet;
		await own.reaches(id, 'ready');
		const address = () => own.ask('POST', `/${id}/deposit-address`);
		assert.deepEqual(code(await address()), [409, 'WORDS_FIRST']);
		await own.ask('PATCH', '/' + id, { primary: PRIMARY });
		await own.reaches(id, 'ready');
		assert.deepEqual(code(await address()), [409, 'WORDS_FIRST'], 'a primary does not stand in for the words');
		await own.ask('PATCH', '/' + id, { primary: null });
		await own.reaches(id, 'ready');
		await own.ask('POST', `/${id}/phrase-saved`);
		assert.deepEqual(code(await address()), [409, 'PRIMARY_FIRST']);
		assert.equal(own.standIn.asked(id).includes('POST /address/new'), false);
		await own.ask('PATCH', '/' + id, { primary: PRIMARY });
		assert.deepEqual(code(await address()), [503, 'NOT_READY'], 'nor from a wallet that does not run');
		await own.reaches(id, 'ready');
		assert.deepEqual((await address()).body.result, { address: 'bcrt1qdeposit0' });
		own.standIn.says({ 'POST /address/new': { status: 502, error: { code: 'ADDRESS_FAILED', message: 'x' } } });
		assert.deepEqual(code(await address()), [502, 'NO_ANSWER']);
	});

	t.test('what has arrived, once its daemon has seen the chain', async (t) => {
		const wallet = await holding(t, [{ sats: 100000 }, { sats: 50000, height: 0 }, { sats: 20000, height: 7 }]);
		assert.deepEqual((await wallet.read()).body.result,
			{ confirmedSats: 120000, arrivingSats: 50000, freeSats: 120000, held: null, minSats: 100000, maxSats: 1025000, keptSats: 25000, sending: null,
				channel: null, opening: null, leaving: null, switching: null, offers: [], onChain: [] });
		wallet.says({ 'POST /wallet/refresh': 'silence' });
		await wallet.restart();
		assert.deepEqual(code(await wallet.read()), [503, 'NOT_SYNCED'], 'an engine that has not looked says that there is nothing');
		wallet.says({ 'POST /wallet/refresh': { status: 502, error: { code: 'REFRESH_FAILED', message: 'x' } } });
		await wallet.restart();
		assert.deepEqual(code(await wallet.read()), [503, 'NOT_SYNCED']);
		assert.deepEqual(code(await wallet.read()), [503, 'NOT_SYNCED']);
		wallet.says({});
		assert.equal((await wallet.knows()).confirmedSats, 120000);
		wallet.says({ 'GET /health': { electrumConnected: false } });
		assert.deepEqual(code(await wallet.read()), [503, 'SERVER_AWAY'], 'what it said before is old once it sees the chain no more');
		wallet.says({ 'POST /wallet/refresh': { status: 502, error: { code: 'REFRESH_FAILED', message: 'x' } } });
		assert.deepEqual(code(await wallet.read()), [503, 'NOT_SYNCED'], 'and until it has looked again');
		wallet.says({});
		assert.equal((await wallet.knows()).confirmedSats, 120000);
		wallet.says({ 'GET /utxos': { status: 500, error: { code: 'X', message: 'x' } } });
		assert.deepEqual(code(await wallet.read()), [502, 'NO_ANSWER']);
		await wallet.ask('POST', '/stop');
		assert.deepEqual(code(await wallet.read()), [503, 'NOT_READY']);
	});

	t.test('all confirmed coins are sent, as they were reviewed and once', async (t) => {
		const wallet = await holding(t, [{ sats: 100000 }, { sats: 50000 }, { sats: 30000, height: 0 }]);
		const { requestId, txid, ...sending } = (await wallet.review()).body.result.sending;
		assert.deepEqual(sending, { address: TO, amountSats: 149780, feeSats: 220, status: 'review' });
		const reviewed = (await wallet.read()).body.result;
		assert.deepEqual([reviewed.confirmedSats, reviewed.arrivingSats, reviewed.sending], [150000, 30000, { ...sending, requestId, txid }],
			'nothing has left, and every window sees the review');
		assert.deepEqual(wallet.sent(), []);

		const later = [{ sats: 100000 }, { sats: 50000 }, { sats: 30000 }, { sats: 70000 }];
		wallet.own.standIn.says({ coins: later });
		assert.deepEqual((await wallet.send(requestId)).body.result,
			{ ...reviewed, confirmedSats: 100000, arrivingSats: 0, freeSats: 100000, sending: { ...sending, requestId, txid, status: 'sent' } },
			'what arrived after the review stays');
		assert.equal((await wallet.send(requestId)).status, 200);
		assert.deepEqual([...new Set(wallet.sent())], [txid]);
		assert.deepEqual(code(await wallet.cancel(requestId)), [409, 'ALREADY_SENDING']);
		assert.deepEqual(code(await wallet.review()), [409, 'ALREADY_SENDING']);
		assert.deepEqual(code(await wallet.own.remove(wallet.id)), [409, 'STILL_SENDING']);

		wallet.own.standIn.says({ coins: later, mined: true });
		assert.equal((await wallet.read()).body.result.sending.status, 'confirmed');
		const next = (await wallet.review()).body.result.sending;
		assert.notEqual(next.requestId, requestId);
		assert.equal(next.amountSats, 99780);
		assert.equal((await wallet.own.remove(wallet.id)).status, 200, 'the stand-in says that its balance is nothing');
	});

	for (const [lost, answer] of [['request', 'silence'], ['request, and the daemon ends', 'exit'],
		['answer', { then: 'silence' }], ['answer, and the daemon ends', { then: 'exit' }]]) {
		t.test(`a lost ${lost}: what became of it is read, and it is sent once`, { timeout: 120000 }, async (t) => {
			const wallet = await holding(t);
			const { id, own, says } = wallet;
			says({ [PREPARE]: answer });
			assert.deepEqual(code(await wallet.review()), [502, 'NO_ANSWER']);
			says({});
			await own.reaches(id, 'ready');
			const kept = await wallet.knows();
			assert.equal(kept.sending?.status, answer.then && 'review');
			const { requestId, txid } = kept.sending ?? (await wallet.review()).body.result.sending;

			says({ 'POST /onchain/sweep/submit': answer });
			assert.deepEqual(code(await wallet.send(requestId)), [502, 'NO_ANSWER']);
			says({});
			await own.reaches(id, 'ready');
			const { sending } = await wallet.knows();
			assert.deepEqual([sending.requestId, sending.status], [requestId, answer.then ? 'sent' : 'review']);
			await wallet.restart();
			assert.equal((await wallet.knows()).sending.requestId, requestId, 'the server remembers it, not the page');
			assert.equal((await wallet.send(requestId)).body.result.sending.status, 'sent');
			assert.deepEqual([...new Set(wallet.sent())], [txid]);
		});
	}

	t.test('an act that is done is never refused, also when what it left cannot be read', async (t) => {
		const wallet = await holding(t);
		const blind = { 'GET /health': { electrumConnected: false } };
		wallet.says(blind);
		assert.deepEqual(code(await wallet.review()), [502, 'NO_ANSWER']);
		wallet.says({});
		const first = (await wallet.knows()).sending;
		wallet.says(blind);
		assert.deepEqual(code(await wallet.cancel(first.requestId)), [502, 'NO_ANSWER']);
		wallet.says({});
		assert.equal((await wallet.knows()).sending, null);

		const { requestId, txid } = (await wallet.review()).body.result.sending;
		wallet.says(blind);
		assert.deepEqual(code(await wallet.send(requestId)), [502, 'NO_ANSWER']);
		assert.deepEqual(wallet.sent(), [txid]);
		wallet.says({});
		assert.equal((await wallet.knows()).sending.status, 'sent');
	});

	t.test('nothing is signed under a name that could not be written down', async (t) => {
		const wallet = await holding(t);
		const inTheWay = path.join(wallet.own.data, 'registry.json.tmp');
		fs.mkdirSync(inTheWay);
		assert.equal((await wallet.review()).status, 500);
		assert.equal(wallet.prepared(), 0);
		fs.rmdirSync(inTheWay);
		assert.equal((await wallet.review()).body.result.sending.amountSats, 149780);
	});

	t.test('a review from another window takes the place of the one before', async (t) => {
		const wallet = await holding(t);
		const first = (await wallet.review()).body.result.sending;
		const second = (await wallet.review('bcrt1qelsewhere')).body.result.sending;
		assert.deepEqual([second.address, second.amountSats], ['bcrt1qelsewhere', first.amountSats]);
		assert.deepEqual(code(await wallet.send(first.requestId)), [409, 'REVIEW_GONE']);
		assert.deepEqual(code(await wallet.cancel(first.requestId)), [409, 'REVIEW_GONE']);
		assert.equal((await wallet.cancel(second.requestId)).body.result.sending, null);
		assert.deepEqual(code(await wallet.send(second.requestId)), [409, 'REVIEW_GONE']);
		assert.deepEqual(code(await wallet.send(undefined)), [409, 'REVIEW_GONE']);
		assert.deepEqual(wallet.sent(), []);
		assert.equal((await wallet.review()).body.result.sending.amountSats, first.amountSats, 'the coins are free again');
	});

	t.test('an old review is not sent', async (t) => {
		const wallet = await holding(t);
		wallet.says({ age: 11 * 60000 });
		const { requestId } = (await wallet.review()).body.result.sending;
		assert.deepEqual(code(await wallet.send(requestId)), [409, 'REVIEW_OLD']);
		assert.equal((await wallet.read()).body.result.sending, null);
		assert.deepEqual(wallet.sent(), []);
	});

	t.test('nothing is signed for what cannot be sent', async (t) => {
		const wallet = await holding(t);
		const held = { unit: null, channel: null, onChain: { assets: [], reason: null }, othersClosing: 0 };
		const no = { status: 500, error: { code: 'X', message: 'x' } };
		for (const [expected, answers, address] of [
			[[400, 'BAD_ADDRESS'], {}, 'bc1qmainnet'],
			[[400, 'BAD_ADDRESS'], {}, ''],
			[[400, 'BAD_ADDRESS'], {}, { a: 1 }],
			[[409, 'NO_COINS'], { coins: [{ sats: 100000, height: 0 }] }],
			[[409, 'NO_COINS'], { coins: [] }],
			[[502, 'NO_FEE'], { 'GET /fees/estimates': { normal: 0, timestamp: Date.now() } }],
			[[502, 'NO_FEE'], { 'GET /fees/estimates': { normal: 3, timestamp: Date.now() - 31 * 60000 } }],
			[[502, 'NO_FEE'], { 'GET /fees/estimates': no }],
			[[409, 'CHANNEL_OPENING'], { 'GET /channels': [{ state: 'DUAL_FUNDING_V2' }] }],
			[[409, 'WALLET_HAS_CHANNELS'], { 'GET /x/assets/state': { ...held, unit: 'bitcoin', channel: { state: 'open' } } }],
			[[409, 'CHANNELS_UNKNOWN'], { 'GET /channels': {} }],
			[[409, 'CHANNELS_UNKNOWN'], { 'GET /channels': no }],
			[[409, 'WALLET_HAS_CHANNELS'], { 'GET /x/assets/state': { ...held, othersClosing: 1 } }],
			[[409, 'CHANNELS_UNKNOWN'], { 'GET /x/assets/state': { ...held, onChain: { assets: null, reason: 'x' } } }],
			[[502, 'NO_ANSWER'], { 'POST /wallet/refresh': no }]
		]) {
			wallet.says(answers);
			assert.deepEqual(code(await wallet.review(address)), expected, JSON.stringify([answers, address]));
		}
		assert.equal(wallet.prepared(), 0);
		wallet.says({ coins: [{ sats: 400 }] });
		assert.deepEqual(code(await wallet.review()), [409, 'SEND_REFUSED'], 'less than its fee');
		wallet.says({});
		assert.equal((await wallet.read()).body.result.sending, null);
		const { requestId } = (await wallet.review()).body.result.sending;
		wallet.says({ 'POST /onchain/sweep/submit': no });
		assert.deepEqual(code(await wallet.send(requestId)), [409, 'SEND_REFUSED'], 'refused before it was sent');
		const again = (await wallet.review()).body.result.sending;
		assert.equal(again.amountSats, 149780, 'and no coin stays behind for it');
		wallet.says({ 'POST /onchain/sweep/submit': { then: no } });
		assert.equal((await wallet.send(again.requestId)).body.result.sending.status, 'sent', 'refused after it was sent');
	});

	t.test('coins that are held are not called missing', async (t) => {
		const wallet = await holding(t, [{ sats: 100000 }, { sats: 50000, height: 0 }]);
		assert.equal((await wallet.read()).body.result.held, null);
		wallet.says({ frozen: true });
		const { confirmedSats, freeSats, held } = (await wallet.read()).body.result;
		assert.deepEqual([confirmedSats, freeSats, held], [100000, 0, { sats: 100000, by: 'FEES' }], 'and what no block has yet is not among them');
		assert.deepEqual(code(await wallet.review()), [409, 'COINS_HELD']);
		assert.equal(wallet.prepared(), 0);
		wallet.says({});
		const { sending, held: none } = (await wallet.review()).body.result;
		assert.deepEqual([sending.status, none], ['review', null], 'a sending holds its own coins, and says so itself');
	});

	t.test('what the network has not taken is offered again, and is no second one', async (t) => {
		const wallet = await holding(t);
		const { requestId, txid } = (await wallet.review()).body.result.sending;
		wallet.says({ network: false });
		const { confirmedSats, sending } = (await wallet.send(requestId)).body.result;
		assert.deepEqual([confirmedSats, sending.status], [0, 'waiting'], 'its coins are listed, and are not held any more');
		assert.deepEqual(wallet.sent(), []);
		await wallet.restart();
		assert.equal((await wallet.knows()).sending.status, 'waiting');
		wallet.says({});
		await wallet.restart();
		await until(async () => (await wallet.knows()).sending.status === 'sent', 'the network to take it');
		assert.deepEqual([...new Set(wallet.sent())], [txid]);
	});
});
