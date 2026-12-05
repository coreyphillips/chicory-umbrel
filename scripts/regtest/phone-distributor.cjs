'use strict';

// A local HTTPS test recipient. Run inside the isolated test image with
// fixture TLS credentials in /tls. It has no connection to a phone or provider.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const { createRequire } = require('node:module');
const ece = createRequire('/app/server/package.json')('http_ece');
const key = crypto.createECDH('prime256v1');
key.generateKeys();
const auth = crypto.randomBytes(16);
const endpoint = '/push/' + crypto.randomBytes(24).toString('hex');
fs.writeFileSync('/tmp/phone-subscription.json', JSON.stringify({
  provider: 'unifiedpush', showDetails: true, endpoint: 'https://distributor:8443' + endpoint,
  keys: { p256dh: key.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
}), { mode: 0o600 });
https.createServer({ cert: fs.readFileSync('/tls/cert.pem'), key: fs.readFileSync('/tls/key.pem') }, async (req, res) => {
  try {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, endpoint);
    assert.equal(req.headers['content-encoding'], 'aes128gcm');
    assert.match(req.headers.authorization, /^vapid /);
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    const message = JSON.parse(ece.decrypt(Buffer.concat(bytes), {
      version: 'aes128gcm', privateKey: key, authSecret: auth,
    }));
    assert.deepEqual(message, { type: 'chicory.receipt.v1', receipt: { count: 1, amountSats: 1000, amountFormat: 'btc', method: 'lightning' } });
    fs.appendFileSync('/tmp/phone-deliveries.jsonl', JSON.stringify(message) + '\n', { mode: 0o600 });
    res.writeHead(201).end();
  } catch { res.writeHead(400).end(); }
}).listen(8443, '0.0.0.0');
