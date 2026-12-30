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
test('Web Push encrypts only the fields requested by this phone and pads detailed previews', async (t) => {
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
  const messages = [], sizes = [];
  let hostFormat = null;
  const provider = createReceiptProviders(dir, env, {
    getAmountFormat: () => { if (hostFormat instanceof Error) throw hostFormat; return hostFormat; },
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
      messages.push(JSON.parse(payload));
      sizes.push(request.body.length);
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
  assert.equal(provider.capabilities().receiptDetails, true);
  assert.deepEqual(provider.validate({ ...sub, showDetails: false }), sub);
  assert.throws(() => provider.validate({ ...sub, showDetails: 'true' }), { code: 'INVALID_SUBSCRIPTION' });
  const summary = { count: 1, amountSats: 2100, method: 'lightning', walletName: 'private', paymentHash: 'private' };
  const detailed = { ...sub, showDetails: true };
  const send = (subscription, receipt) => provider.send(subscription, crypto.randomUUID(), new AbortController().signal, receipt);
  assert.equal(await send(sub, summary), 'sent');
  assert.equal(await send(detailed, summary), 'sent');
  hostFormat = 'btc';
  assert.equal(await send(detailed, { ...summary, amountFormat: 'sats' }), 'sent');
  hostFormat = 'sats';
  assert.equal(await send(detailed, summary), 'sent');
  hostFormat = new Error('unreadable display preference');
  assert.equal(await send(detailed, summary), 'sent');
  assert.equal(await send(detailed, { count: 3, amountSats: -1, method: 'private' }), 'sent');
  assert.equal(await send(detailed, { count: 0 }), 'sent');
  assert.deepEqual(messages, [
    { type: 'chicory.receipt.v1' },
    ...['symbol', 'btc', 'sats'].map(amountFormat => ({
      type: 'chicory.receipt.v1', receipt: { count: 1, amountSats: 2100, amountFormat, method: 'lightning' },
    })),
    { type: 'chicory.receipt.v1', receipt: { count: 1, method: 'lightning' } },
    { type: 'chicory.receipt.v1', receipt: { count: 3 } },
    { type: 'chicory.receipt.v1' },
  ]);
  assert.equal(new Set(sizes.slice(1, -1)).size, 1);

  // An amount in units is a text that the phone draws as it is.
  hostFormat = 'btc';
  const told = async (amountText) => {
    assert.equal(await send(detailed, { count: 2, method: 'lightning', amountText }), 'sent');
    assert.equal(sizes.at(-1), sizes[1], 'as long as any other');
    const { amountText: text, ...others } = messages.at(-1).receipt;
    assert.deepEqual(others, { count: 2, method: 'lightning' });
    return text;
  };
  for (const text of ['1,234.56 TUSD', '1,234.56 Dollars of the "test"', '1,234.56 ' + 'x'.repeat(31), '1,234.56 ' + '\u{1F4B5}'.repeat(12)])
    assert.equal(await told(text), text);
  assert.equal(await told('1,234.56 ' + '\u{1F4B5}'.repeat(31)), undefined, 'there is no room for it');
  assert.equal(await send(sub, { count: 1, method: 'lightning', amountText: '1,234.56 TUSD' }), 'sent');
  assert.deepEqual(messages.at(-1), { type: 'chicory.receipt.v1' }, 'nothing of it without the details');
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
  assert.equal(await provider.send({ ...sub, showDetails: true }, id, undefined,
    { count: 1, amountSats: 2100, method: 'lightning' }), 'sent');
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
    aps: { alert: { title: 'Payment received', body: 'Your Umbrel wallet received a payment.' }, sound: 'default' },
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
  assert.equal(await provider.send({ ...allowed, showDetails: true, description: 'private amount' }, id, undefined,
    { count: 1, amountSats: 2100 }), 'sent');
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

test('an owner can override environment defaults, pause, and resume with the same VAPID key', t => {
  const dir = directory(t);
  const env = {
    CHICORY_UNIFIEDPUSH_ORIGINS: 'https://first.example,https://second.example',
    CHICORY_WEBPUSH_SUBJECT: 'mailto:host@example.org',
  };
  const provider = createReceiptProviders(dir, env);
  const key = provider.capabilities().vapidPublicKey;
  assert.deepEqual(provider.androidSettings(), { enabled: true, origins: ['https://first.example', 'https://second.example'] });
  const paused = { enabled: false, origins: ['https://first.example'] };
  assert.deepEqual(provider.setAndroidSettings(paused), paused);
  assert.equal(provider.capabilities().unifiedpush, false);
  const restarted = createReceiptProviders(dir, env);
  assert.deepEqual(restarted.androidSettings(), paused);
  const active = { enabled: true, origins: ['https://new.example:8443'] };
  assert.deepEqual(restarted.setAndroidSettings({ enabled: true, origins: ['https://NEW.example:8443/', ...active.origins] }), active);
  assert.equal(restarted.capabilities().vapidPublicKey, key);
  const freshEnv = createReceiptProviders(dir, {});
  assert.deepEqual(freshEnv.androidSettings(), active);
  assert.equal(freshEnv.capabilities().vapidPublicKey, key);
  assert.equal(fs.statSync(path.join(dir, 'android-settings.json')).mode & 0o777, 0o600);
});

test('invalid or unsaved settings never activate a different Android provider', t => {
  const dir = directory(t);
  const p = createReceiptProviders(dir, {});
  const first = { enabled: true, origins: ['https://ntfy.sh'] };
  p.setAndroidSettings(first);
  for (const origins of [[], ['http://plain.example'], ['https://*.example'], ['https://a.example/topic'], ['https://name@a.example'],
    ['https://a.example?token=secret'], ['https://a.example#'], [['https://a.example']], null]) {
    assert.throws(() => p.setAndroidSettings({ enabled: true, origins }), { code: 'INVALID_RECEIPT_SETTINGS' });
  }
  fs.mkdirSync(path.join(dir, 'android-settings.json.tmp'));
  assert.throws(() => p.setAndroidSettings({ enabled: false, origins: [] }), { code: 'EISDIR' });
  assert.deepEqual(p.androidSettings(), first);
  assert.deepEqual(createReceiptProviders(dir, {}).androidSettings(), first);

  fs.writeFileSync(path.join(dir, 'android-settings.json'), '{');
  const messages = [];
  const broken = createReceiptProviders(dir, {
    CHICORY_UNIFIEDPUSH_ORIGINS: 'https://default.example', CHICORY_WEBPUSH_SUBJECT: 'mailto:a@example.com',
  }, { log: msg => messages.push(msg) });
  assert.deepEqual(broken.androidSettings(), { enabled: false, origins: [] });
  assert.equal(messages.length, 1);
});
