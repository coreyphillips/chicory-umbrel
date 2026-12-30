'use strict';

/**
 * Run with: npm test (from server/).
 *
 * What reaches an asset wallet, and who may ask. Its daemon is behind a list of
 * routes, today's routes do not know it, and its own are the owner's alone.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { ALLOWED } = require('./asset-fence');
const { box } = require('./fixtures/stand-in');
const sides = require('./fixtures/asset-fence-routes.json');

const engine = path.join(__dirname, '../engine/node_modules');
const installed = (name) => fs.existsSync(path.join(engine, name));

/** What the wallet's daemon is asked by the app itself, whether or not a page is open. */
const OWN = ['GET /x/assets/info', 'GET /health', 'POST /peer/connect'];
const PRIMARY = '02' + '11'.repeat(32) + '@127.0.0.1:9735';

async function ready(t, options) {
	const own = await (await box(t, options)).run();
	const { body } = await own.make({ primary: PRIMARY });
	const { id } = body.result.wallet;
	await own.reaches(id, 'ready');
	return Object.assign(own, { id });
}

/** A request whose path goes out as it is written. */
async function raw(port, method, target, headers = {}) {
	const request = http.request({ host: '127.0.0.1', port, method, path: target, headers });
	request.end();
	const [response] = await once(request, 'response');
	let body = '';
	for await (const chunk of response) body += chunk;
	return { status: response.statusCode, body };
}

test('every route of the engine and of its module is on one side of the fence', { skip: !installed('beignet') && !process.env.CI }, () => {
	const { ROUTES } = require(path.join(engine, 'beignet/dist/cli/routes.js'));
	const known = [...sides['let through'], ...sides.refused];
	const hint = 'A route is new or gone. Decide its side in fixtures/asset-fence-routes.json, and in asset-fence.js if it is let through.';
	const ofModule = known.filter((route) => route.includes(' /x/'));
	assert.deepEqual(ROUTES.map(({ method, path }) => `${method} ${path}`).sort(), known.filter((route) => !ofModule.includes(route)).sort(), hint);
	assert.deepEqual([...ALLOWED].sort(), sides['let through']);
	if (!installed('@doberge/beignet')) return;
	const { createAssetExtension } = require(path.join(engine, '@doberge/beignet/dist/extension.js'));
	const { id, routes } = createAssetExtension({ role: 'wallet', primaryPeer: () => undefined, backup: 'app' });
	assert.deepEqual(routes.map(({ method, path }) => `${method} /x/${id}${path}`).sort(), ofModule.sort(), hint);
});

test('the fence lets the listed routes through, and nothing that only resembles them', async (t) => {
	const { app, id, standIn } = await ready(t);
	const api = `/wallets/${id}/api`;
	const asked = async (method, target, headers) => {
		const before = standIn.asked(id).length;
		const answer = await raw(app.port, method, target, headers);
		const reached = standIn.asked(id).slice(before).filter((line) => !OWN.includes(line));
		return { ...answer, reached };
	};
	for (const route of sides['let through']) {
		const [method, at] = route.split(' ');
		const { status, reached } = await asked(method, api + at + '?limit=5');
		assert.equal(status, 200, route);
		assert.deepEqual(reached, [`${route}?limit=5`]);
	}
	for (const route of sides.refused) {
		const [method, at] = route.split(' ');
		const { status, body, reached } = await asked(method, api + at);
		assert.deepEqual([status, JSON.parse(body).error.code, reached], [403, 'NOT_FOR_ASSET_WALLETS', []], route);
	}
	const encoded = '%' + id.charCodeAt(0).toString(16) + id.slice(1);
	for (const [method, target, headers] of [
		['GET', api], ['GET', api + '/'], ['GET', api + '?/balance'], ['GET', api + '//balance'], ['GET', api + '/balance/'],
		['GET', api + '/./balance'], ['GET', api + '/x/../balance'], ['GET', api + '/health/../stop'], ['GET', api + '/%62alance'],
		['GET', api + '/x%2Fassets%2Finfo'], ['GET', api + '/BALANCE'], ['GET', api + '/v1/balance'], ['GET', api + '/v1/x/assets/state'],
		['GET', api + '/balance;x'], ['GET', api + '/balance%00'], ['GET', api + '/balance#/stop'], ['GET', api.replace('/api', '/API') + '/balance'],
		['GET', api.replace('/wallets', '/WALLETS') + '/balance'], ['GET', `/wallets/${encoded}/api/balance`], ['POST', `/wallets/${encoded}/api/stop`],
		['GET', `/wallets//${id}/api/balance`], ['GET', `/${api}/balance`], ['GET', `/wallets/x/../${id}/api/balance`],
		['GET', `http://127.0.0.1${api}/balance`], ['HEAD', api + '/balance'], ['OPTIONS', api + '/balance'], ['POST', api + '/balance'],
		['PUT', api + '/balance'], ['GET', api + '/events', { Accept: 'text/event-stream' }], ['GET', api + '/transactions'],
		['GET', api + '/events', { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'x', 'Sec-WebSocket-Version': '13' }],
		['POST', api + '/drain/quote'], ['POST', api + '/primaries/add']
	]) {
		const { status, reached } = await asked(method, target, headers);
		assert.ok(status >= 400 && status < 500, `${method} ${target}: ${status}`);
		assert.deepEqual(reached, [], `${method} ${target}`);
	}
});

test('no route of an ordinary wallet knows it', async (t) => {
	const { app, id, folder, records } = await ready(t);
	const before = records();
	const words = fs.readFileSync(path.join(folder(id), 'secrets/mnemonic'), 'utf8');
	const headers = Object.fromEntries(['pairing', 'backup', 'first-open', 'related-wallet', 'notes', 'warm-balance']
		.map((name) => ['x-chicory-' + name, '1']));
	for (const [method, at] of [['GET', ''], ['PATCH', ''], ['GET', '/'], ['PATCH', '/'], ['POST', '/recovery-phrase'], ['POST', '/start'], ['POST', '/stop'],
		['POST', '/resume-restored'], ['POST', '/first-backup-saved'], ['POST', '/network-wallet'], ['GET', '/logs'], ['GET', '/errors'],
		['GET', '/channel-events'], ['GET', '/openapi.json'], ['GET', '/direct-funding/fallbacks'], ['POST', '/direct-funding/fallbacks'],
		['GET', '/direct-funding/steps'], ['GET', '/ffor/candidates'], ['POST', '/ffor/epoch'], ['POST', '/lfbw/setup'], ['POST', '/lfbw/channelize'],
		['POST', '/recovery/rotate'], ['POST', '/recovery/adopt-capsule-guardians'], ['GET', '/phones'], ['POST', '/phones/invite'], ['GET', '/payment-notes/regtest'],
		['DELETE', '/phones/x']]) {
		const { status, body } = await app.call(method, `/api/wallets/${id}${at}`, { name: 'x', network: 'testnet' }, headers);
		assert.deepEqual([status, body.error.code], [404, 'NOT_FOUND'], `${method} ${at}`);
	}
	const reuse = await app.call('POST', '/api/wallets', { network: 'testnet', seedFrom: { walletId: id, network: 'regtest' } }, headers);
	assert.equal(reuse.body.error.code, 'SEED_SOURCE_MISSING');
	const alone = await app.call('POST', '/api/backup/full/export', { passphrase: 'correct horse battery staple', walletIds: [id] }, headers);
	assert.equal(alone.body.error.code, 'NO_WALLETS');
	const everything = JSON.stringify((await app.call('GET', '/api/wallets')).body) + JSON.stringify((await app.call('GET', '/api/config')).body);
	assert.equal(everything.includes(id), false);
	assert.deepEqual(records(), before);
	assert.equal(app.output().includes(words), false);
});

test("its own routes are the owner's page's alone", async (t) => {
	const own = await ready(t, { env: { BIND_HOST: '0.0.0.0' } });
	const { app, id, records } = own;
	const before = records();
	const at = '/api/asset-wallets';
	const routes = [['GET', at], ['POST', at, { network: 'regtest' }], ['GET', `${at}/${id}`], ['PATCH', `${at}/${id}`, { name: 'x' }],
		['GET', `${at}/${id}/coins`],
		...['recovery-phrase', 'phrase-saved', 'start', 'stop', 'deposit-address', 'sending', 'sending/confirm', 'sending/cancel',
			'channel', 'leaving', 'leaving/confirm', 'leaving/cancel', 'leaving/force']
			.map((name) => ['POST', `${at}/${id}/${name}`, {}]),
		['DELETE', `/api/wallets/${id}`, { name: 'Dollars' }]];
	const page = { 'x-chicory-asset-wallet': '1', 'x-chicory-remove-wallet': '1' };
	const lan = Object.values(os.networkInterfaces()).flat().find((address) => address.family === 'IPv4' && !address.internal)?.address;
	for (const [method, route, body] of routes) {
		const others = [['no page', {}], ['a page of another site', { ...page, Origin: 'https://other.invalid' }],
			['a link from another site', { ...page, 'Sec-Fetch-Site': 'cross-site' }]];
		if (method !== 'GET') others.push(['a form', { ...page, 'Content-Type': 'text/plain' }]);
		for (const [who, headers] of others) {
			const { status, body: answer } = await app.call(method, route, body, headers);
			assert.deepEqual([status, answer.error.code], [403, 'FORBIDDEN'], `${who}: ${method} ${route}`);
		}
		if (!lan) continue;
		const response = await fetch(`http://${lan}:${app.port}${route}`, { method, body: body && JSON.stringify(body),
			headers: { ...page, 'Content-Type': 'application/json' } });
		assert.equal(response.status, 403, `another app on the network: ${method} ${route}`);
	}
	assert.deepEqual(records(), before);
	const { status, headers } = await own.ask('POST', `/${id}/recovery-phrase`);
	assert.deepEqual([status, headers.get('cache-control')], [200, 'no-store']);
});
