'use strict';

/**
 * An asset wallet from a paired phone. The phone asks wallet-core's client, which
 * runs here, and that client asks the wallet through the door below. What is not
 * on these two lists is refused. A switch goes through the steps of
 * asset-switch.js, as one from the page does: both show the same one, and neither
 * begins while the money is being taken out.
 */
const path = require('node:path');
const { assetMessage } = require('@beignet/wallet-core');
const { BITCOIN, LAST_MS, goesOn } = require('./asset-switch');
const { REASONS } = require('./asset-wallets');
const { BrowserWallet, nameDebits } = require('./browser-wallet');
const { parseNodeUri } = require('./lfbw');

// The primary has a part in these answers, and a payment takes as long as its way.
const PRICED_MS = 25000;
const PAID_MS = 120000;
// A price that is over so soon is not given any more. The next one is waited for, and a second longer, for the primary's clock.
const SOON_OVER_MS = 15000;
const CLOCKS_MS = 1000;
const LONGEST = 12000;

const like = (form) => (value) => typeof value === 'string' && form.test(value);
const whole = (least, most) => (value) => Number.isSafeInteger(value) && value >= least && value <= most;
const upTo = (most) => (value) => typeof value === 'string' && value.length <= most;
const orNull = (form) => (value) => value === null || form(value);
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isHash = like(/^[a-f0-9]{64}$/);
const isId = like(/^[A-Za-z0-9_-]{8,128}$/);
const isMsat = like(/^(0|[1-9][0-9]{0,18})$/);
const isSats = whole(0, 2100000000000000);
const isUnits = (value) => like(/^(0|[1-9][0-9]{0,19})$/)(value) && BigInt(value) < 2n ** 64n;
const isInvoice = (value) => upTo(LONGEST)(value) && /^ln[a-z0-9]+$/i.test(value);
const isTarget = (value) => value === BITCOIN || isHash(value);
const isRate = (value) => Number.isFinite(value) && value >= 1 && value <= 250;

/** An object with all that it needs and nothing that is not named, each in its form. */
function fields(needs, may = {}) {
	const forms = new Map(Object.entries({ ...needs, ...may }));
	return (value) => isObject(value) && Object.keys(needs).every((name) => Object.hasOwn(value, name))
		&& Object.entries(value).every(([name, one]) => forms.get(name)?.(one));
}
/** What the client answered before and compares with that, so that only what it is found by has a form here. */
const known = (name, form) => (value) => isObject(value) && form(value[name]);

const AMOUNTS = { amountSats: orNull(isSats), amountUnits: orNull(isUnits) };
const TO_SEND = { request: upTo(LONGEST) };
const RATE = { feeRate: whole(1, 400) };
/**
 * What a phone may do, and with what. `spend` takes that right, a price too. What
 * `moves` is refused at once while the money is taken out or switched.
 */
const ACTIONS = new Map(Object.entries({
	snapshot: { args: [] },
	listAssets: { args: [] },
	canConvert: { args: [orNull(isHash)] },
	getConversion: { args: [isId] },
	getReceiveStatus: { args: [known('paymentHash', isHash)] },
	quoteReceive: { moves: true, args: [fields({}, { ...AMOUNTS, description: upTo(LONGEST) })] },
	receive: { args: [known('id', isId)] },
	quoteMax: { spend: true, moves: true, args: [fields(TO_SEND, RATE)] },
	prepareSend: { spend: true, moves: true, args: [fields(TO_SEND, { ...AMOUNTS, ...RATE, max: (value) => typeof value === 'boolean' })] },
	send: { spend: true, args: [known('id', isId)] },
	quoteConversion: { spend: true, args: [fields({ to: orNull(isHash) }, { satPerVbyte: orNull(isRate) })] },
	convert: { spend: true, args: [known('id', isId)] }
}));

const PLAIN = ['/info', '/balance', '/liquidity', '/channels', '/utxos', '/peers', '/payments', '/invoices', '/transactions', '/receive/requests',
	'/x/assets/state', '/x/assets/assets'];
const HASH = { paymentHash: isHash };
const INVOICE = { bolt11: isInvoice };
/** What the client may ask for that. What is paid in `coin` leaves only a wallet that holds bitcoin. */
const ROUTES = new Map(Object.entries({
	...Object.fromEntries(PLAIN.map((route) => ['GET ' + route, { form: fields({}) }])),
	'GET /payment': { form: fields(HASH) },
	'GET /x/assets/receive': { form: fields(HASH) },
	'GET /x/assets/send': { form: fields(HASH) },
	'GET /x/assets/history': { form: fields({}, { before: like(/^[A-Za-z0-9._~:+/=-]{1,256}$/), limit: like(/^([1-9][0-9]?|100)$/) }) },
	'GET /x/assets/switch': { form: fields({ to: isTarget }) },
	'GET /x/assets/switch/status': { form: fields({ id: isId }) },
	'POST /invoice/decode': { form: fields(INVOICE) },
	'POST /invoice/create': { moves: true, form: fields({}, { amountSats: isSats, description: upTo(256), expirySecs: whole(1, 86400) }) },
	'POST /receive/requests': { form: fields({ request: isObject }) },
	'POST /x/assets/receive/quote': { moves: true, ms: PRICED_MS, form: fields({ assetId: isHash, amountUnits: isUnits }) },
	'POST /x/assets/receive': { moves: true, ms: PRICED_MS, form: fields({ quoteId: isId }, { description: upTo(256) }) },
	'POST /payment/estimate': { spend: true, moves: true, form: fields(INVOICE, { amountSats: isSats }) },
	'POST /invoice/pay-all/quote': { spend: true, moves: true, form: fields({ ...INVOICE, maxFeeMsat: isMsat }) },
	'POST /invoice/pay-safe': { spend: true, moves: true, coin: true, ms: PAID_MS, form: fields({ ...INVOICE, maxFeeSats: isSats }, { amountSats: isSats }) },
	'POST /invoice/pay-all': { spend: true, moves: true, coin: true, ms: PAID_MS, form: fields({ ...INVOICE, debitMsat: isMsat, maxFeeMsat: isMsat }) },
	'POST /x/assets/send/quote': { spend: true, moves: true, ms: PRICED_MS, form: fields({ request: isInvoice }, { amountUnits: isUnits }) },
	'POST /x/assets/send': { spend: true, moves: true, form: fields({ quoteId: isId, maxUnits: isUnits }) },
	'POST /x/assets/switch/quote': { spend: true, form: fields({ to: isTarget }, { satPerVbyte: isRate }) },
	'POST /x/assets/switch/start': { spend: true, form: fields({ quoteId: isId }) }
}));

/** What wallet-core says of a code that it has no words for. */
const UNKNOWN = assetMessage(null);
const GENERAL = 'The wallet could not do this. Try again later, or look at it in Chicory on Umbrel.';
const ENGINE = {
	INVALID_INVOICE: 'BAD_INVOICE',
	INSUFFICIENT_FUNDS: 'INSUFFICIENT_OUTBOUND',
	INSUFFICIENT_BALANCE: 'INSUFFICIENT_OUTBOUND',
	FEE_EXCEEDS_MAX: 'NO_ROUTE',
	CLTV_EXCEEDS_MAX: 'NO_ROUTE',
	PAYMENT_FAILED: 'PAYMENT_NOT_SENT',
	SPENDING_LIMIT_EXCEEDED: 'SPENDING_LIMIT',
	DUPLICATE_PAYMENT: 'ALREADY_PAID',
	CHANNEL_NOT_READY: 'CHANNEL_SETTLING',
	PEER_NOT_CONNECTED: 'PEER_UNREACHABLE',
	PAY_ALL_REVIEW_EXPIRED: 'QUOTE_CHANGED',
	PAY_ALL_BUDGET_MISMATCH: 'QUOTE_CHANGED'
};
/** The words for what wallet-core has none for, or has them under another code. */
const WORDS = new Map(Object.entries({
	ALREADY_LEAVING: 'The money of this wallet is being taken out on Umbrel. Until that ends, it cannot pay, be paid or switch from here.',
	CHANNEL_TROUBLE: 'The data of this wallet is older than its channel, so what is in the channel is not known now. Open this wallet in Chicory on Umbrel to see what to do.',
	NOT_READY: 'This wallet did not start. Open it in Chicory on Umbrel to see why.',
	NOT_IN_BITCOIN: 'This wallet cannot pay in bitcoin now. Nothing was sent.',
	OFFER_RUNS: 'Your primary node gives one price at a time, and the last one has not run out yet. Ask again in two minutes.',
	NO_ANSWER: 'This wallet did not answer. Try again in a minute.',
	SERVER_AWAY: 'The Bitcoin server of this wallet does not answer now. Try again in a minute.',
	UNSUPPORTED_ACTION: 'This action is unavailable on a paired phone.',
	PAY_ALL_REMAINDER: 'This wallet cannot send all of it to this recipient now. Enter an amount instead.',
	RESULT_UNCERTAIN: assetMessage('uncertain'),
	NOT_FOUND: GENERAL,
	WALLET_ERROR: GENERAL,
	...Object.fromEntries(Object.entries(ENGINE).map(([code, same]) => [code, assetMessage(same)]))
}));
/** What the steps of the page say of why not, as wallet-core says it. */
const STEPS = new Map(Object.entries({
	SWITCHING: 'SWITCH_IN_PROGRESS',
	PAYMENT_FIRST: 'SWITCH_BUSY',
	RESERVE_FIRST: 'CHANNEL_SETTLING',
	NOT_OPEN: 'CHANNEL_SETTLING',
	NOT_SYNCED: 'CHANNEL_SETTLING',
	NOT_OFFERED: 'SWITCH_NOT_OFFERED',
	OFFER_OVER: 'QUOTE_EXPIRED',
	REVIEW_GONE: 'QUOTE_EXPIRED'
}));
const STARTS_AGAIN = 'This wallet does not run right now. Chicory on Umbrel is starting it again.';
const isKnown = (code) => WORDS.has(code) || assetMessage(code) !== UNKNOWN;
const wordsOf = (code) => WORDS.get(code) ?? assetMessage(code);

/**
 * Why not, with a code and a sentence that are known here. `sure` says that
 * nothing was done: so does every refusal of this app, before anything is asked,
 * and one of the module. The client takes any other for an answer that is lost.
 */
function refusal(code, { message, status = 403, sure = true, details } = {}) {
	const why = isKnown(code) ? code : 'WALLET_ERROR';
	return Object.assign(new Error(message ?? wordsOf(why)), { code: why, status, sure, details, public: true });
}
const refusedStep = ({ code }) => refusal(STEPS.get(code) ?? code);

/** A switch as the module tells it. What it leaves out, and what the asset is called, is in the record of the one that was agreed to here. */
function filled(turn, { to, unit, gives, gets, feeSats, ownFeeSats }) {
	const side = (one) => (one?.assetId && one.assetId === unit?.assetId ? { ...one, unit } : one);
	return { ...turn, to: turn.to ?? to, gives: side(turn.gives ?? gives), gets: side(turn.gets ?? gets),
		feeSats: turn.feeSats ?? feeSats, feeFromBalanceSats: turn.feeFromBalanceSats ?? ownFeeSats };
}
const begun = (switching) => filled({ id: switching.id, phase: 'starting', at: switching.at }, switching);

/** The fields of a query, none of them twice. */
function fromQuery(query) {
	const pairs = [...new URLSearchParams(query)];
	const given = Object.fromEntries(pairs);
	return Object.keys(given).length === pairs.length ? given : null;
}

function createAssetPhones(assets) {
	const { channel, manager, registry, switches } = assets;
	const stores = new Map();

	const unready = (walletId) => {
		const { ready, reason } = assets._live(walletId).asset;
		return ready ? null : REASONS[reason?.code] ?? (reason?.retrying ? STARTS_AGAIN : WORDS.get('NOT_READY'));
	};

	/** The daemon's answer. Of a refusal its code alone counts, and nothing that the daemon wrote goes on. */
	async function ask(walletId, method, route, body, ms) {
		const message = unready(walletId);
		if (message) throw refusal('NOT_READY', { message });
		const said = await assets.call(registry.asset(walletId), method, route, ms, body).catch(() => null);
		if (!said) throw refusal('NO_ANSWER', { status: 502, sure: false });
		if (said.ok) return said.result;
		const { code, extension } = said.error ?? {};
		throw refusal(extension?.code ?? code, { status: said.status ?? 502, sure: !!extension, details: extension?.details });
	}

	/** The requests that were shared, kept beside the wallet as those of any other are. */
	function requests(walletId) {
		if (!stores.has(walletId)) stores.set(walletId, new BrowserWallet({
			record: registry.asset(walletId), file: path.join(manager.paths(walletId).base, 'browser-wallet.json'),
			call: (method, route, body) => ask(walletId, method, route, body)
		}));
		return stores.get(walletId);
	}

	function refuseWhileMoving(walletId) {
		const { leaving, switching } = registry.asset(walletId);
		if (leaving?.agreed) throw refusal('ALREADY_LEAVING');
		if (switching?.status === 'agreed') throw refusal('SWITCH_IN_PROGRESS');
	}

	/** Stands where the client expects its host, for one phone. */
	function door({ walletId, authorize }) {
		const record = `/api/wallets/${walletId}`;
		const api = `/wallets/${walletId}/api`;
		const mayPay = () => authorize(true);
		const asked = (method, route, body, ms) => ask(walletId, method, route, body, ms);
		/** What is written down of the switch with this ID. */
		const noted = (id) => {
			const { switching } = registry.asset(walletId);
			return switching?.id === id ? switching : {};
		};

		/** One that somebody agreed to is under way from then on, also before the module has heard of it. */
		async function state() {
			const said = await asked('GET', '/x/assets/state');
			const { switching } = registry.asset(walletId);
			if (!said || switching?.status !== 'agreed') return said;
			const { conversion } = said;
			if (conversion) return conversion.id === switching.id ? { ...said, conversion: filled(conversion, switching) } : said;
			const turn = await standing(switching.id);
			return goesOn(turn) ? { ...said, conversion: turn } : said;
		}

		async function standing(id) {
			// Only one that was agreed to is ever started.
			if (noted(id).status === 'offer') throw refusal('NOT_FOUND');
			try {
				const turn = filled(await asked('GET', '/x/assets/switch/status?id=' + id), noted(id));
				// This app writes that down with its next step, and refuses a payment until then.
				if (!goesOn(turn) && noted(id).status === 'agreed') void channel.step(walletId);
				return turn;
			} catch (err) {
				const { status, code } = noted(id);
				if (status === 'agreed') return begun(noted(id));
				if (status === 'over') return { ...begun(noted(id)), phase: 'returned', reason: refusal(code).code };
				throw err;
			}
		}

		/** The phone ends a price some seconds before the primary does, and then asks for the next one at once. */
		async function quote(asks, last = false) {
			const { to } = asks;
			const { switching } = await switches.review(walletId, asks, mayPay).catch(async (err) => {
				if (err.public) throw err;
				// Whether there is no channel, no primary, or nothing to switch, the module knows.
				const { can, reason, ...details } = (['NOT_OPEN', 'NOT_OFFERED'].includes(err.code) && (await asked('GET', '/x/assets/switch?to=' + to).catch(() => null))) || {};
				throw can === false && reason !== 'INVALID_PARAMS' ? refusal(reason, { details }) : refusedStep(err);
			});
			const overMs = switching?.status === 'offer' ? switching.leftMs + LAST_MS : switching?.code === 'OFFER_RUNS' ? switching.retryMs : Infinity;
			if (!last && overMs <= SOON_OVER_MS) {
				await new Promise((go) => setTimeout(go, overMs + CLOCKS_MS));
				return quote(asks, true);
			}
			if (switching?.status === 'refused') {
				const { code, shortSats, retryMs, facts: { leastSats, mostSats, givesSats, ...fee } = {} } = switching;
				const now = Date.now();
				throw refusal(STEPS.get(code) ?? code, { details: { now, ...(retryMs !== null && { retryAt: now + retryMs }), ...(shortSats !== null && { needs: { side: 'wallet' } }),
					...(mostSats && { limits: { leastSats, mostSats }, givesAbout: { sats: givesSats } }), ...fee } });
			}
			if (switching?.status !== 'offer') throw refusal(switching ? 'SWITCH_IN_PROGRESS' : 'CHANNEL_SETTLING');
			const { id, ownFeeSats, keepsSats, receiveUnits, unpaid, leftMs } = switching;
			const { gives, gets, feeSats } = filled(switching, switching);
			const { limits } = (to !== BITCOIN && assets._live(walletId).asset.info) || {};
			const now = Date.now();
			return { quoteId: id, gives, getsAbout: gets, feeSats, feeFromBalanceSats: ownFeeSats, keepsSats, receiveUnits, expiresAt: now + leftMs, now,
				...(limits && { limits: { leastSats: limits.leastSats, mostSats: limits.mostSats } }),
				warnings: unpaid ? [{ code: 'UNPAID_INVOICES', count: unpaid }] : [] };
		}

		async function start(id) {
			let why;
			if (noted(id).status !== 'agreed') await switches.agree(walletId, { id }, mayPay).catch((err) => { why = err; });
			if (why?.public) throw why;
			const { status } = noted(id);
			if (status === 'agreed') return begun(noted(id));
			if (status === 'offer') throw refusedStep(why);
			return standing(id).catch((err) => { throw err.code === 'NOT_FOUND' && why ? refusedStep(why) : err; });
		}

		/** What is not simply the daemon's answer. */
		const answers = {
			'GET /payments': async () => nameDebits(await asked('GET', '/payments'), manager.engineVersion),
			/** A phone adds up what these rows say, and would show the 0 of a channel that nobody knows. */
			'GET /channels': async () => {
				const rows = await asked('GET', '/channels');
				if (channel.unsaid(registry.asset(walletId), rows)) throw refusal('CHANNEL_TROUBLE');
				return rows;
			},
			/** What comes home from the wallet's own channel is no payment that came. */
			'GET /transactions': async () => {
				const [rows, channels] = await Promise.all([asked('GET', '/transactions'), asked('GET', '/channels')]);
				return channel.told(registry.asset(walletId), rows, channels);
			},
			'GET /receive/requests': async () => ({ requests: requests(walletId).requests() }),
			'POST /receive/requests': async ({ request }) => ({ request: await requests(walletId).register(request) }),
			'GET /x/assets/state': state,
			'GET /x/assets/switch'({ to }) {
				const { leaving, switching } = registry.asset(walletId);
				if (leaving?.agreed) throw refusal('ALREADY_LEAVING');
				if (switching?.status === 'agreed') return { can: false, reason: 'SWITCH_IN_PROGRESS', warnings: [], now: Date.now() };
				return asked('GET', '/x/assets/switch?to=' + to);
			},
			'GET /x/assets/switch/status': ({ id }) => standing(id),
			'POST /x/assets/switch/quote': (asks) => quote(asks),
			'POST /x/assets/switch/start': ({ quoteId }) => start(quoteId)
		};

		async function pay(route, body, ms) {
			const { conversion, unit } = (await state().catch(() => null)) ?? {};
			if (conversion) throw refusal('SWITCH_IN_PROGRESS');
			if (unit !== BITCOIN) throw refusal('NOT_IN_BITCOIN');
			refuseWhileMoving(walletId);
			mayPay();
			const { failureDescription, reason, ...said } = await asked('POST', route, body, ms);
			const [, code] = /^\[([A-Z0-9_]+)\]/.exec(failureDescription) ?? [];
			return { ...said, ...(isKnown(code) && { failureDescription: wordsOf(code) }) };
		}

		async function answer(at, method, body) {
			authorize(false);
			if (method === 'GET') {
				if (at === record) {
					const { id, name, network, primary } = registry.asset(walletId);
					return { id, name, network, status: unready(walletId) ? 'starting' : 'running', assets: true,
						lfbw: { enabled: true, setup: 'ready', primaryPubkey: primary && parseNodeUri(primary).pubkey } };
				}
				if (at === record + '/activity') return [];
				if (at === '/api/config') return {};
			}
			const [name, query, ...more] = at.split('?');
			const route = name.slice(api.length);
			const { form, spend, moves, coin, ms } = (name.startsWith(api) && !more.length && ROUTES.get(`${method} ${route}`)) || {};
			if (!form) throw refusal('UNSUPPORTED_ACTION');
			const given = method === 'GET' ? fromQuery(query) : JSON.parse(body);
			if (!form(given)) throw refusal('INVALID_PARAMS');
			if (spend) mayPay();
			if (moves) refuseWhileMoving(walletId);
			const own = answers[`${method} ${route}`];
			if (own) return own(given);
			if (coin) return pay(route, given, ms);
			if (method === 'POST') return asked(method, route, given, ms);
			const again = String(new URLSearchParams(given));
			return asked(method, route + (again && '?' + again), undefined, ms);
		}

		return async (at, { method = 'GET', body } = {}) => {
			try {
				return Response.json({ ok: true, result: (await answer(at, method, body)) ?? null });
			} catch (err) {
				// The store of requests has sentences of its own. Any other error can name a path.
				if (err.statusCode) Object.assign(err, { public: true, status: err.statusCode });
				const { code, message, status, sure, details } = err.public ? err : refusal('WALLET_ERROR', { status: 500, sure: false });
				const asTheModule = sure && at.includes('/x/assets/');
				return Response.json({ ok: false, error: asTheModule ? { code: 'EXTENSION_ERROR', message, extension: { id: 'assets', code, details } } : { code, message } }, { status });
			}
		};
	}

	/** What one phone may ask of the client. */
	async function client({ walletId, authorize }) {
		const { createHostWalletClient } = await import('../web/platform/walletClient.ts');
		const wallet = createHostWalletClient({ walletId, fetch: door({ walletId, authorize }) });
		const asks = {
			/** The same press again, also after a new start of this app, finds the switch that the first one began. */
			async convert(review) {
				try {
					return await wallet.getConversion(review.id);
				} catch ({ code }) {
					if (code !== 'NOT_FOUND') throw refusal('RESULT_UNCERTAIN');
				}
				return wallet.convert(review);
			}
		};
		return Object.fromEntries([...ACTIONS].map(([action, { spend = false, moves }]) => [action, async (...args) => {
			try {
				if (moves) refuseWhileMoving(walletId);
				const said = await (asks[action] ?? wallet[action].bind(wallet))(...args);
				if (said?.status === 'failed') authorize(spend);
				return said;
			} catch (err) {
				// That the phone or its right is gone counts before what came of it.
				authorize(spend);
				if (err.message === UNKNOWN) err.message = (err.code === 'NOT_READY' && unready(walletId)) || wordsOf(err.code);
				throw err;
			}
		}]));
	}

	return { client, door };
}

module.exports = { ACTIONS, createAssetPhones };
