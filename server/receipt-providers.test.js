'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createReceiptProviders } = require('./receipt-providers');

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-provider-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('an unconfigured host advertises neither provider', (t) => {
  const p = createReceiptProviders(directory(t), {});
  assert.deepEqual(p.capabilities(), { apns: false, unifiedpush: false });
  assert.throws(() => p.validate({ provider: 'apns' }), { code: 'PUSH_UNAVAILABLE' });
});
test('Web Push uses a durable VAPID key, an approved origin, and an encrypted generic alert', async (t) => {
  const dir = directory(t);
  const env = {
    CHICORY_UNIFIEDPUSH_ORIGINS: 'https://distributor.example',
    CHICORY_WEBPUSH_SUBJECT: 'mailto:ops@example.org',
  };
  const receiver = crypto.createECDH('prime256v1');
  receiver.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = {
    provider: 'unifiedpush',
    endpoint: 'https://distributor.example/up/opaque',
    keys: { p256dh: receiver.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
  };
  const provider = createReceiptProviders(dir, env, {
    post: async (request) => {
      assert.equal(request.endpoint, sub.endpoint);
      assert.equal(request.headers['Content-Encoding'], 'aes128gcm');
      assert.match(request.headers.Authorization, /^vapid /);
      assert.equal(request.body.includes(Buffer.from('chicory.receipt')), false);
      const ece = require('http_ece');
      const payload = ece.decrypt(request.body, {
        version: 'aes128gcm',
        privateKey: receiver,
        authSecret: auth,
      });
      assert.deepEqual(JSON.parse(payload), { type: 'chicory.receipt.v1' });
      return 'sent';
    },
  });
  assert.deepEqual(provider.capabilities(), createReceiptProviders(dir, env).capabilities());
  for (const endpoint of [
    'http://distributor.example/x',
    'https://another.example/',
    'https://user@distributor.example/x',
  ]) {
    assert.throws(() => provider.validate({ ...sub, endpoint }), { code: 'INVALID_SUBSCRIPTION' });
  }
  assert.equal(await provider.send(sub, crypto.randomUUID(), new AbortController().signal), 'sent');
});
test('APNs signs a provider token and issues a user-visible production notification to the pinned app', async (t) => {
  const dir = directory(t);
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }),
    keyFile = path.join(dir, 'apns.p8');
  fs.writeFileSync(keyFile, key.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  let status = 200,
    reason = '',
    remote,
    headers,
    body;
  const session = Object.assign(new EventEmitter(), {
    unref() {},
    setTimeout() {},
    destroy() {},
    request(h) {
      headers = h;
      const stream = Object.assign(new EventEmitter(), {
        setEncoding() {},
        end(data) {
          body = JSON.parse(data);
          stream.emit('response', { ':status': status });
          stream.emit('data', JSON.stringify({ reason }));
          stream.emit('end');
        },
      });
      return stream;
    },
  });
  const provider = createReceiptProviders(
    dir,
    { CHICORY_APNS_TEAM_ID: 'ABCDEFGHIJ', CHICORY_APNS_KEY_ID: '0123456789', CHICORY_APNS_KEY_FILE: keyFile },
    {
      connect: (origin) => {
        remote = origin;
        return session;
      },
    }
  );
  const binding = crypto.randomUUID(),
    token = 'dd'.repeat(32),
    id = crypto.randomUUID();
  const sub = { provider: 'apns', environment: 'production', token, binding };
  assert.throws(() => provider.validate({ ...sub, binding: 'wallet name' }), {
    code: 'INVALID_SUBSCRIPTION',
  });
  assert.equal(await provider.send(sub, id), 'sent');
  assert.equal(remote, 'https://api.push.apple.com');
  const [head, claims, signature] = headers.authorization.slice(7).split('.');
  assert(
    crypto.verify(
      'sha256',
      Buffer.from(head + '.' + claims),
      { key: key.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    )
  );
  assert.equal(headers['apns-topic'], 'com.chicory');
  assert.equal(headers['apns-push-type'], 'alert');
  assert.equal(headers[':path'], '/3/device/' + token);
  assert.deepEqual(body, {
    aps: { alert: { title: 'Chicory', body: 'Open Chicory to check Activity.' }, sound: 'default' },
    type: 'chicory.receipt.v1',
    binding,
  });
  status = 410;
  reason = 'Unregistered';
  assert.equal(await provider.send(sub, id), 'expired');
  status = 503;
  reason = 'ServiceUnavailable';
  assert.equal(await provider.send(sub, id), 'retry');
  provider.close();
});
test('an installation sends opaque APNs routes through a fixed HTTPS relay without Apple credentials', async (t) => {
  const { createApnsRelay } = require('./apns-relay');
  const { once } = require('node:events');
  const token = crypto.randomBytes(32).toString('base64url');
  const dir = directory(t),
    file = path.join(dir, 'token');
  fs.writeFileSync(file, token);
  const calls = [],
    allowed = {
      provider: 'apns',
      token: 'dd'.repeat(32),
      environment: 'development',
      binding: crypto.randomUUID(),
    };
  const relay = createApnsRelay({
    digests: [crypto.createHash('sha256').update(token).digest('hex')],
    providers: {
      capabilities: () => ({ apns: true }),
      validate: (v) => v,
      send: async (sub, id) => {
        calls.push({ id, sub });
        return 'sent';
      },
      close() {},
    },
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => new Promise((resolve) => relay.close(resolve)));
  const local = 'http://127.0.0.1:' + relay.address().port + '/v1/receipts';
  const provider = createReceiptProviders(
    dir,
    { CHICORY_APNS_RELAY_URL: 'https://publisher.example/v1/receipts', CHICORY_APNS_RELAY_TOKEN_FILE: file },
    {
      request: async (url, options) => {
        assert.equal(url.href, 'https://publisher.example/v1/receipts');
        assert.equal(options.redirect, 'error');
        return fetch(local, options);
      },
    }
  );
  const id = crypto.randomUUID();
  assert.equal((await fetch(local, { method: 'POST' })).status, 401);
  assert.equal(await provider.send({ ...allowed, description: 'private amount' }, id), 'sent');
  assert.deepEqual(calls, [{ id, sub: allowed }]);
  provider.close();
});
test('a missing APNs credential leaves a configured Android provider available', (t) => {
  const dir = directory(t),
    messages = [];
  const p = createReceiptProviders(
    dir,
    {
      CHICORY_APNS_RELAY_URL: 'https://relay.example/v1/receipts',
      CHICORY_APNS_RELAY_TOKEN_FILE: path.join(dir, 'missing'),
      CHICORY_UNIFIEDPUSH_ORIGINS: 'https://distributor.example',
      CHICORY_WEBPUSH_SUBJECT: 'mailto:ops@example.org',
    },
    { log: (message) => messages.push(message) }
  );
  assert.equal(p.capabilities().apns, false);
  assert.equal(p.capabilities().unifiedpush, true);
  assert.deepEqual(messages, ['Chicory APNs configuration is unavailable.']);
});
