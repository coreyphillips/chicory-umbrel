'use strict';

/**
 * A phone of the asset wallet on the bench, with the app's own pairing and all
 * that stands behind it. The pairing file outlives the app. What is asked and
 * answered is what comes over the wire.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAssetPhones } = require('../asset-phone');
const { PhonePairing } = require('../phone-pairing');
const { ALPN, frame, packetError } = require('../phone-transport');

const DEVICE = '12'.repeat(32);
const SCOPE = { walletId: 'w', network: 'regtest' };
const HOST = { host: 'fe'.repeat(32), addresses: ['127.0.0.1:4000'] };

const wire = (value) => JSON.parse(JSON.stringify(value ?? null));

function phoneOf(t, own) {
	own.folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-phone-'));
	t.after(() => fs.rmSync(own.folder, { recursive: true, force: true }));
	let since;
	let pairing;
	const phone = {
		/** The app's side of it, new with each start of the app. */
		pairing() {
			if (since !== own.assets) {
				since = own.assets;
				const phones = createAssetPhones(since);
				pairing = new PhonePairing({ manager: since.manager, file: path.join(own.folder, 'pairing.json'), createClient: phones.client });
				// Its endpoint has one before there is any code.
				pairing.key();
				pairing.delivery = { capabilities: () => ({}), revoke: async () => {}, setSubscription: async (grant, subscription) => ({ enabled: !!subscription }) };
			}
			return pairing;
		},
		code: () => phone.pairing().invite('w', HOST).uri,
		/** The answer to one request, or its refusal as `error` and `message`. */
		request: (payload) => own.ask(async () => {
			const answer = await phone.pairing().dispatch(DEVICE, wire(payload)).then(wire, (err) => {
				const { code, message } = packetError(err);
				return { error: code, message };
			});
			return own.stopped() ? { error: 'STOPPED' } : answer;
		}),
		say: (op, payload) => phone.request({ ...SCOPE, units: 1, op, ...payload }),
		ask: (action, ...args) => phone.say('wallet', { action, args }),
		/** The code scanned, and the six digits compared. */
		async pair(spend = true) {
			const invite = new URL(phone.code()).searchParams.get('invite');
			const { code } = await phone.say('claim', { invite, label: 'Phone' });
			phone.pairing().approve('w', { deviceId: DEVICE, code, spend });
			return phone;
		},
		/** Taken off the page's list. */
		remove: () => phone.pairing().revoke('w', DEVICE),
		/** The right to spend alone is taken away, which no page does today. */
		mayNotSpend() {
			const data = phone.pairing().data();
			phone.pairing().save({ ...data, devices: data.devices.map((device) => ({ ...device, spend: false })) });
		}
	};
	return phone;
}

/** A phone of its own that scans a code of the app, with a connection for each request. */
async function scans(t, uri) {
	const { Endpoint, EndpointAddr, EndpointId, RelayMode } = require('@number0/iroh/index.js');
	const code = new URL(uri).searchParams;
	const builder = Endpoint.builder();
	builder.applyMinimal();
	builder.relayMode(RelayMode.disabled());
	builder.bindAddr('127.0.0.1:0');
	const endpoint = await builder.bind();
	t.after(() => endpoint.close());
	const host = new EndpointAddr(EndpointId.fromBytes(Array.from(Buffer.from(code.get('host'), 'hex'))), null, code.getAll('addr').filter((at) => at.startsWith('127.')));
	return {
		deviceId: Buffer.from(endpoint.id().toBytes()).toString('hex'),
		invite: code.get('invite'),
		async request(payload) {
			const connection = await endpoint.connect(host, ALPN);
			try {
				const stream = await connection.openBi();
				await stream.send.writeAll(Array.from(frame({ walletId: code.get('wallet'), network: code.get('network'), units: 1, ...payload })));
				await stream.send.finish();
				const size = Buffer.from(await stream.recv.readExact(4)).readUInt32BE();
				return JSON.parse(Buffer.from(await stream.recv.readExact(size)));
			} finally {
				connection.close(0n, []);
			}
		}
	};
}

module.exports = { DEVICE, HOST, SCOPE, phoneOf, scans };
