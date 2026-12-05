'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { gzipSync, brotliCompressSync } = require('node:zlib');
const express = require('express');
const { mountBrowserAssets } = require('./browser-assets');

test('hashed browser assets negotiate their encoding and cache across opens', async (t) => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chicory-assets-'));
	t.after(() => fs.rm(dir, { recursive: true, force: true }));
	const name = 'index-aBc123_d.js';
	const bytes = Buffer.from('export const hello = "wallet";');
	const gzip = gzipSync(bytes);
	const brotli = brotliCompressSync(bytes);
	const assets = path.join(dir, 'assets');
	await fs.mkdir(assets);
	await Promise.all([
		fs.writeFile(path.join(assets, name), bytes),
		fs.writeFile(path.join(assets, name + '.gz'), gzip),
		fs.writeFile(path.join(assets, name + '.br'), brotli),
		fs.writeFile(path.join(dir, 'index.html'), '<main>Chicory</main>'),
	]);
	const app = express();
	mountBrowserAssets(app, dir);
	app.use(express.static(dir));
	const server = await new Promise(resolve => {
		const handle = app.listen(0, '127.0.0.1', () => resolve(handle));
	});
	t.after(() => new Promise(resolve => server.close(resolve)));
	const get = (url, headers) => new Promise((resolve, reject) => {
		http.get({ host: '127.0.0.1', port: server.address().port, path: url, headers }, (response) => {
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => resolve({ headers: response.headers, body: Buffer.concat(chunks), status: response.statusCode }));
		}).on('error', reject);
	});
	for (const [accept, encoding, expected] of [
		['br, gzip', 'br', brotli], ['gzip, br;q=0', 'gzip', gzip], ['identity', undefined, bytes],
	]) {
		const { body, headers, status } = await get('/assets/' + name, { 'Accept-Encoding': accept });
		assert.equal(status, 200);
		assert.equal(headers['content-encoding'], encoding);
		assert.equal(headers.vary, 'Accept-Encoding');
		assert.match(headers['content-type'], /javascript/);
		assert.match(headers['cache-control'], /immutable/);
		assert.deepEqual(body, expected);
	}
	const html = await get('/', { 'Accept-Encoding': 'br' });
	assert.equal(html.status, 200);
	assert.doesNotMatch(html.headers['cache-control'], /immutable/);
	assert.equal((await get('/assets/missing-12345678.js', {})).status, 404);
});
