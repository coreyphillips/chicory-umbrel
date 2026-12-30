'use strict';

/**
 * What the stand-in's daemon and its asset module do with invoices. In bitcoin
 * the engine makes and pays them, and with an asset in the channel its module
 * does. A quote is good for a minute and only for the daemon that gave it, and
 * it is paid once, however often its start comes.
 *
 * In `says`, `pays` is what becomes of a payment that does not simply arrive:
 * `PENDING`, `FAILED` or `refused`.
 */
const crypto = require('node:crypto');
const { bech32 } = require('bech32');
const { ASSET, UNIT, refuse } = require('./stand-in-switch');

const QUOTE_MS = 60000;
const FEE_SATS = 2;
const SATS_FOR_A_UNIT = 10;
const LONGEST = 8192;
const TAGS = { hash: 1, description: 13, expiry: 6 };
const SIGNATURE_WORDS = 104;

/** An invoice whose signature is empty, which is for the engine alone to see. */
function invoiceOf({ sats = null, hash = crypto.randomBytes(32).toString('hex'), description = 'Coffee', seconds = 600 } = {}) {
	const words = (number, count) => Array.from({ length: count }, (_, i) => Math.floor(number / 32 ** (count - 1 - i)) % 32);
	const tag = (name, data) => [TAGS[name], ...words(data.length, 2), ...data];
	return bech32.encode('lnbcrt' + (sats === null ? '' : `${sats * 10}n`), [
		...words(Math.floor(Date.now() / 1000), 7),
		...tag('hash', bech32.toWords(Buffer.from(hash, 'hex'))),
		...tag('description', bech32.toWords(Buffer.from(description))),
		...tag('expiry', words(seconds, 2)),
		...Array(SIGNATURE_WORDS).fill(0)
	], LONGEST);
}

/** What the engine reads in one. */
function decoded(bolt11) {
	const { prefix, words } = bech32.decode(bolt11, LONGEST);
	const number = (part) => part.reduce((sum, word) => sum * 32 + word, 0);
	const tags = new Map();
	for (let at = 7, size; at < words.length - SIGNATURE_WORDS; at += 3 + size) {
		size = number(words.slice(at + 1, at + 3));
		tags.set(words[at], words.slice(at + 3, at + 3 + size));
	}
	const text = (name, encoding) => Buffer.from(bech32.fromWords(tags.get(TAGS[name]))).toString(encoding);
	const [, tenths] = /^lnbcrt(?:(\d+)n)?$/.exec(prefix);
	return { paymentHash: text('hash', 'hex'), amountSats: tenths ? tenths / 10 : null, description: text('description'),
		timestamp: number(words.slice(0, 7)), expiry: number(tags.get(TAGS.expiry)) };
}

/** `node` is the stand-in's daemon, with what this needs of its channel. */
function invoices({ now, memory, says, node: { live, here, isAsset, isOpen, busy, save } }) {
	const { primary = false, pays } = says;
	now.requests ??= [];
	now.sent ??= [];
	const quotes = (memory.quotes ??= new Map());
	const opening = live();
	const units = !!opening && isAsset(opening);
	const open = !!opening && primary && isOpen(opening) && !busy();
	const why = () => (!opening ? 'NO_CHANNEL' : !primary ? 'PEER_UNREACHABLE' : busy() ? 'SWITCH_IN_PROGRESS' : 'NO_CHANNEL');
	const engineRefuses = (code, status = 400) => ({ status, error: { code, message: 'The engine says ' + code + ' in /data/wallets' } });
	const paymentsOf = (hash) => [...now.payments, ...now.sent].filter(({ paymentHash }) => paymentHash === hash);
	const phaseOf = { PENDING: 'sending', COMPLETED: 'paid', FAILED: 'failed' };

	// What went on by itself since the last request.
	for (const one of now.sent) {
		if (one.status !== 'PENDING' || !primary || pays === 'PENDING') continue;
		one.status = pays === 'FAILED' ? 'FAILED' : 'COMPLETED';
		if (one.status === 'FAILED') leave(-one.units - one.feeUnits);
	}
	/** Units leave the channel, or come back into it. */
	function leave(count) {
		opening.units -= count;
		opening.spent = !opening.units;
	}

	const quoted = (kind, terms) => {
		const at = Date.now();
		const quote = { kind, quoteId: crypto.randomBytes(32).toString('hex'), expiresAt: at + QUOTE_MS, ...terms };
		quotes.set(quote.quoteId, quote);
		return { ...quote, now: at };
	};
	const good = (kind, quoteId) => {
		const quote = quotes.get(quoteId);
		return quote?.kind === kind && quote.expiresAt > Date.now() ? quote : null;
	};
	const unitsFor = (sats) => Math.ceil(sats / SATS_FOR_A_UNIT);

	const paymentIn = ({ quoteId, paymentHash, units, feeUnits, sats, status, at, description }) => ({ quoteId, paymentHash, phase: phaseOf[status],
		assetId: ASSET, amountUnits: String(units), feeUnits: String(feeUnits), totalUnits: String(units + feeUnits), sats, at, description, now: Date.now() });
	const requestIn = ({ paymentHash, units, received, expiresAt, at }) => ({ paymentHash, assetId: ASSET, amountUnits: String(units), receivedUnits: String(received),
		phase: received ? 'paid' : expiresAt > Date.now() ? 'waiting' : 'expired', expiresAt, at, now: Date.now() });

	/** One payment of an invoice in sats, `sats` of them leaving the channel. */
	function pay({ bolt11, amountSats }, sats) {
		const { paymentHash, amountSats: fixed } = decoded(bolt11);
		if (paymentsOf(paymentHash).some(({ status }) => status !== 'FAILED')) return engineRefuses('DUPLICATE_PAYMENT', 409);
		const amount = sats ?? (fixed ?? amountSats) + FEE_SATS;
		if (!open || pays === 'refused') return engineRefuses('PAYMENT_FAILED', 502);
		if (amount > here(opening)) return engineRefuses('INSUFFICIENT_FUNDS');
		const payment = { channel: opening.id, paymentHash, sats: amount, feeSats: FEE_SATS, metadata: {}, status: pays ?? 'COMPLETED', createdAt: Date.now() };
		now.payments.push(payment);
		return { paymentHash, status: payment.status, amountSats: amount, feeSats: FEE_SATS,
			...(pays === 'FAILED' && { failureDescription: '[NO_ROUTE] No route through /data/wallets for 5000 sats' }) };
	}

	const routes = {
		'POST /invoice/decode': ({ bolt11 }) => {
			try {
				return decoded(bolt11);
			} catch {
				return engineRefuses('INVALID_INVOICE');
			}
		},
		'POST /invoice/create'({ amountSats = null, description = '', expirySecs = 3600 }) {
			if (!open) return engineRefuses('NOT_READY', 409);
			const bolt11 = invoiceOf({ sats: amountSats, description, seconds: expirySecs });
			const { paymentHash } = decoded(bolt11);
			now.requests.push({ paymentHash, bolt11, sats: amountSats, description, at: Date.now(), expiresAt: Date.now() + expirySecs * 1000, received: 0 });
			return { bolt11, paymentHash };
		},
		'GET /invoice': ({ paymentHash }) => now.requests.find((one) => one.paymentHash === paymentHash) ?? engineRefuses('NOT_FOUND', 404),
		'GET /invoices': () => now.requests.map(({ paymentHash, bolt11, sats, description, at, expiresAt, received, units: inUnits }) => ({
			paymentHash, bolt11, amountSats: sats, description, createdAt: at, expiry: (expiresAt - at) / 1000,
			status: received ? 'PAID' : 'PENDING', ...(inUnits && received && { auxiliary: true }) })),
		'GET /payment'({ paymentHash }) {
			const last = paymentsOf(paymentHash).at(-1);
			return last ? { paymentHash, status: last.status, ...(last.quoteId && { auxiliary: true }) } : engineRefuses('NOT_FOUND', 404);
		},
		'POST /payment/estimate': () => (open ? { estimatedFeeSats: FEE_SATS } : engineRefuses('NO_ROUTE')),
		'POST /invoice/pay-safe': (body) => pay(body),
		'POST /invoice/pay-all/quote': ({ maxFeeMsat }) => (open
			? { debitMsat: String(here(opening) * 1000), minRecipientMsat: String(here(opening) * 1000 - maxFeeMsat), maxFeeMsat, remainderMsat: '0', routeFound: true }
			: engineRefuses('NO_ROUTE')),
		'POST /invoice/pay-all'({ bolt11, debitMsat, maxFeeMsat }) {
			const paid = pay({ bolt11 }, debitMsat / 1000);
			return paid.error ? paid : { ...paid, payAll: { debitMsat, maxFeeMsat, deliveredMsat: String(debitMsat - FEE_SATS * 1000), feeMsat: String(FEE_SATS * 1000), remainderMsat: '0' } };
		},
		'POST /x/assets/receive/quote'({ amountUnits }) {
			if (!open || !units) return refuse(why());
			return quoted('receive', { assetId: ASSET, amountUnits, netUnits: amountUnits, openingFeeUnits: '0', opensChannel: false, invoiceSats: amountUnits * SATS_FOR_A_UNIT });
		},
		'POST /x/assets/receive'({ quoteId, description = '' }) {
			const made = now.requests.find((one) => one.quoteId === quoteId);
			const quote = good('receive', quoteId);
			if (!made && !quote) return refuse('QUOTE_EXPIRED');
			if (!made) {
				const bolt11 = invoiceOf({ sats: quote.invoiceSats, description });
				now.requests.push({ quoteId, paymentHash: decoded(bolt11).paymentHash, bolt11, sats: quote.invoiceSats, units: Number(quote.amountUnits), description,
					at: Date.now(), expiresAt: Date.now() + 600000, received: 0 });
			}
			const { bolt11, ...request } = made ?? now.requests.at(-1);
			return { quoteId, bolt11, ...requestIn(request) };
		},
		'GET /x/assets/receive'({ paymentHash }) {
			const request = now.requests.find((one) => one.units && one.paymentHash === paymentHash);
			return request ? requestIn(request) : refuse('NOT_FOUND', undefined, 404);
		},
		'POST /x/assets/send/quote'({ request, amountUnits }) {
			if (!open || !units) return refuse(why());
			let invoice;
			try {
				invoice = decoded(request);
			} catch {
				return refuse('BAD_INVOICE', undefined, 400);
			}
			const { paymentHash, amountSats, description } = invoice;
			const before = paymentsOf(paymentHash).findLast(({ status }) => status !== 'FAILED');
			if (before) return refuse('ALREADY_PAID', { phase: phaseOf[before.status] });
			if (amountSats === null && !amountUnits) return refuse('AMOUNT_REQUIRED', undefined, 400);
			const sats = amountSats ?? amountUnits * SATS_FOR_A_UNIT;
			const count = unitsFor(sats);
			const feeUnits = Math.ceil(count / 100) + 1;
			if (count + feeUnits > opening.units) return refuse('INSUFFICIENT_OUTBOUND');
			return quoted('send', { paymentHash, assetId: ASSET, sats, amountUnits: String(count), feeUnits: String(feeUnits), totalUnits: String(count + feeUnits), carrierSats: 354, description });
		},
		'POST /x/assets/send'({ quoteId, maxUnits }) {
			const begun = now.sent.find((one) => one.quoteId === quoteId);
			if (begun) return paymentIn(begun);
			const quote = good('send', quoteId);
			if (!quote) return refuse('QUOTE_EXPIRED');
			if (!open || !units || pays === 'refused') return refuse(open && units ? 'PAYMENT_NOT_ADMITTED' : why());
			if (Number(maxUnits) < Number(quote.totalUnits)) return refuse('QUOTE_CHANGED');
			const [count, feeUnits] = [quote.amountUnits, quote.feeUnits].map(Number);
			const payment = { quoteId, paymentHash: quote.paymentHash, units: count, feeUnits, sats: quote.sats, description: quote.description, status: pays ?? 'COMPLETED', at: Date.now() };
			now.sent.push(payment);
			if (payment.status !== 'FAILED') leave(count + feeUnits);
			return paymentIn(payment);
		},
		'GET /x/assets/send'({ paymentHash }) {
			const last = now.sent.findLast((one) => one.paymentHash === paymentHash);
			return last ? paymentIn(last) : refuse('NOT_FOUND', undefined, 404);
		}
	};
	const saved = (does) => (body) => {
		const answer = does(body);
		save();
		return answer;
	};
	return {
		/** The module's rows of what came and went, the newest first. */
		rows: () => [
			...now.sent.map((one) => ({ ...paymentIn(one), id: one.quoteId, kind: 'send', units: String(one.units), unit: UNIT })),
			...now.requests.filter((one) => one.units).map((one) => ({ ...requestIn(one), id: one.quoteId, kind: 'receive', description: one.description,
				units: String(one.received || one.units), feeUnits: '0', sats: one.sats, unit: UNIT }))
		],
		/** What the engine lists of payments in units, in sats. */
		listed: () => now.sent.map(({ paymentHash, sats, status, at }) => ({ paymentHash, amountSats: sats, status, direction: 'OUTGOING', metadata: {}, createdAt: at, auxiliary: true })),
		routes: Object.fromEntries(Object.entries(routes).map(([route, does]) => [route, saved(does)]))
	};
}

/** Somebody pays a request of the wallet's: all of it, or this much where it names no amount. */
function paid(now, paymentHash, sats = null) {
	const request = now.requests.find((one) => one.paymentHash === paymentHash);
	const opening = now.openings.find(({ state }) => !state);
	const { units } = request;
	request.received = units ?? request.sats ?? sats;
	if (units) Object.assign(opening, { units: opening.units + units, spent: false });
	else opening.traded = (opening.traded ?? 0) - request.received;
	now.payments.push({ paymentHash, incoming: true, sats: request.sats ?? sats, metadata: {}, status: 'COMPLETED', createdAt: Date.now(), ...(units && { auxiliary: true }) });
}

module.exports = { invoiceOf, invoices, paid };
