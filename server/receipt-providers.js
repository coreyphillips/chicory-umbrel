'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const http2 = require('node:http2');
const { createPrivateKey, sign, ECDH } = require('node:crypto');
const webPush = require('web-push');
const { atomicSave } = require('./atomic-save');

const TYPE = 'chicory.receipt.v1';
const failure = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const invalid = () =>
  failure('INVALID_SUBSCRIPTION', 'The phone supplied an invalid notification subscription.');
const unavailable = () =>
  failure('PUSH_UNAVAILABLE', 'This Umbrel has no provider configured for this phone.', 503);
const stateAt = (status, permanent = false) =>
  status >= 200 && status < 300 ? 'sent' : permanent ? 'expired' : 'retry';
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function vapidKeys(directory) {
  const file = path.join(directory, 'vapid.json');
  let data;
  try {
    data = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const keys = webPush.generateVAPIDKeys();
    fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600, flag: 'wx' });
    return keys;
  }
  return JSON.parse(data);
}

function postEncrypted(details, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      details.endpoint,
      { method: 'POST', headers: details.headers, signal },
      (res) => {
        res.resume();
        resolve(stateAt(res.statusCode, res.statusCode === 404 || res.statusCode === 410));
      }
    );
    req.on('error', reject);
    req.end(details.body);
  });
}

function relayProvider(env, request) {
  if (!env.CHICORY_APNS_RELAY_URL) return null;
  const url = new URL(env.CHICORY_APNS_RELAY_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw unavailable();
  const token = fs.readFileSync(env.CHICORY_APNS_RELAY_TOKEN_FILE, 'utf8').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw unavailable();
  return {
    async send(subscription, id, signal) {
      const response = await request(url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ id, subscription }),
      });
      await response.body?.cancel();
      return stateAt(response.status, response.status === 410);
    },
  };
}

function appleProvider(env, connect) {
  const team = env.CHICORY_APNS_TEAM_ID;
  const keyId = env.CHICORY_APNS_KEY_ID;
  if (!/^[A-Z0-9]{10}$/.test(team || '') || !/^[A-Z0-9]{10}$/.test(keyId || '') || !env.CHICORY_APNS_KEY_FILE)
    return null;
  const key = createPrivateKey(fs.readFileSync(env.CHICORY_APNS_KEY_FILE));
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw unavailable();
  const sessions = new Map();
  let jwt = '',
    issued = 0;
  function bearer(now) {
    if (jwt && now >= issued && now - issued < 3000) return jwt;
    issued = now;
    const input = encode({ alg: 'ES256', kid: keyId }) + '.' + encode({ iss: team, iat: now });
    jwt =
      input +
      '.' +
      sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return jwt;
  }
  return {
    async send(subscription, id, signal) {
      const now = Math.floor(Date.now() / 1000);
      const origin =
        subscription.environment === 'development'
          ? 'https://api.sandbox.push.apple.com'
          : 'https://api.push.apple.com';
      let session = sessions.get(origin);
      if (!session || session.closed || session.destroyed) {
        session = connect(origin);
        sessions.set(origin, session);
        session.on('error', () => session.destroy());
        session.on('goaway', () => session.close());
        session.setTimeout(60000, () => session.close());
        session.unref();
      }
      return new Promise((resolve, reject) => {
        const req = session.request(
          {
            ':method': 'POST',
            ':path': '/3/device/' + subscription.token,
            authorization: 'bearer ' + bearer(now),
            'apns-topic': 'com.chicory',
            'apns-id': id,
            'apns-collapse-id': id,
            'apns-push-type': 'alert',
            'apns-priority': '10',
            'apns-expiration': String(now + 86400),
          },
          { signal }
        );
        let status = 0,
          body = '';
        req.setEncoding('utf8');
        req.on('response', (headers) => {
          status = Number(headers[':status']);
        });
        req.on('data', (part) => {
          if (body.length < 2048) body += part;
        });
        req.on('error', reject);
        req.on('end', () => {
          let reason;
          try {
            reason = JSON.parse(body).reason;
          } catch {
            /* success responses have no body */
          }
          resolve(
            stateAt(status, status === 410 || ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(reason))
          );
        });
        req.end(
          JSON.stringify({
            aps: { alert: { title: 'Payment received', body: 'Your Umbrel wallet received a payment.' }, sound: 'default' },
            type: TYPE,
            ...(subscription.binding ? { binding: subscription.binding } : {}),
          })
        );
      });
    },
    close() {
      for (const session of sessions.values()) session.destroy();
    },
  };
}

function createReceiptProviders(
  directory,
  env = process.env,
  { connect = http2.connect, post = postEncrypted, request = fetch, log = console.warn, getAmountFormat = () => null } = {}
) {
  const settingsFile = path.join(directory, 'android-settings.json');
  const contact = env.CHICORY_WEBPUSH_SUBJECT || 'https://github.com/coreyphillips/chicory-umbrel/issues';
  let allowed = new Set();
  let keys;

  function androidSettings() {
    return { enabled: !!keys, origins: [...allowed] };
  }

  function configureAndroid(value, persist) {
    if (typeof value?.enabled !== 'boolean' || !Array.isArray(value.origins))
      throw failure('INVALID_RECEIPT_SETTINGS', 'Choose whether Android notifications are enabled and select a push server.');
    const origins = new Set();
    for (const valueOrigin of value.origins) {
      const origin = typeof valueOrigin === 'string' && valueOrigin.trim();
      const url = origin && URL.parse(origin);
      if (!url || !/^https:\/\/[^/?#@\\\s*]+\/?$/i.test(origin) || !url.hostname)
        throw failure('INVALID_RECEIPT_SETTINGS', 'Enter an exact HTTPS server address without a path, credentials, query, or fragment.');
      origins.add(url.origin);
    }
    if (value.enabled && origins.size === 0)
      throw failure('INVALID_RECEIPT_SETTINGS', 'Choose at least one HTTPS push server.');
    let pair;
    if (value.enabled) {
      pair = keys || vapidKeys(directory);
      webPush.getVapidHeaders('https://example.com', contact, pair.publicKey, pair.privateKey, 'aes128gcm');
    }
    // Do not activate a new policy if saving it failed. The VAPID key is
    // intentionally kept on disk when the owner pauses or changes servers.
    if (persist) atomicSave(settingsFile, { enabled: value.enabled, origins: [...origins] });
    allowed = origins;
    keys = pair;
    return androidSettings();
  }

  try {
    let saved;
    try {
      saved = fs.readFileSync(settingsFile, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (saved !== undefined) {
      configureAndroid(JSON.parse(saved), false);
    } else {
      const origins = (env.CHICORY_UNIFIEDPUSH_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
      // Preserve the environment format and its opt-in requirements on upgrade.
      if (origins.some(origin => URL.parse(origin)?.origin !== origin)) throw unavailable();
      configureAndroid({ enabled: !!(origins.length && env.CHICORY_WEBPUSH_SUBJECT), origins }, false);
    }
  } catch {
    log('Chicory UnifiedPush configuration is unavailable.');
  }
  let apple;
  try {
    apple = relayProvider(env, request) || appleProvider(env, connect);
  } catch {
    log('Chicory APNs configuration is unavailable.');
  }
  function validate(value) {
    if (!value || typeof value !== 'object') throw invalid();
    if (value.provider === 'apns') {
      if (!apple) throw unavailable();
      if (
        typeof value.token !== 'string' ||
        !/^(?:[0-9a-f]{2}){24,128}$/i.test(value.token) ||
        !['development', 'production'].includes(value.environment)
      )
        throw invalid();
      if (
        value.binding !== undefined &&
        (typeof value.binding !== 'string' ||
          !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.binding))
      )
        throw invalid();
      return {
        provider: 'apns',
        token: value.token.toLowerCase(),
        environment: value.environment,
        ...(value.binding ? { binding: value.binding } : {}),
      };
    }
    if (value.provider !== 'unifiedpush' || !keys) throw unavailable();
    let url;
    try {
      url = new URL(value.endpoint);
    } catch {
      throw invalid();
    }
    if (
      typeof value.endpoint !== 'string' ||
      value.endpoint.length > 4096 ||
      url.username ||
      url.password ||
      url.hash ||
      !allowed.has(url.origin)
    )
      throw invalid();
    const p256dh = value.keys?.p256dh,
      auth = value.keys?.auth;
    if (
      typeof p256dh !== 'string' ||
      typeof auth !== 'string' ||
      !/^[a-zA-Z0-9_-]{87}=?$/.test(p256dh) ||
      !/^[a-zA-Z0-9_-]{22}(?:==)?$/.test(auth)
    )
      throw invalid();
    try {
      ECDH.convertKey(Buffer.from(p256dh, 'base64url'), 'prime256v1');
    } catch {
      throw invalid();
    }
    if (value.showDetails !== undefined && typeof value.showDetails !== 'boolean') throw invalid();
    return { provider: 'unifiedpush', endpoint: url.href, keys: { p256dh, auth },
      ...(value.showDetails === true && { showDetails: true }) };
  }
  return {
    capabilities: () => ({
      apns: !!apple,
      unifiedpush: !!keys,
      ...(keys ? { vapidPublicKey: keys.publicKey, receiptDetails: true } : {}),
    }),
    androidSettings,
    setAndroidSettings: value => configureAndroid(value, true),
    canDeliver: sub => sub.provider !== 'unifiedpush' || (!!keys && allowed.has(URL.parse(sub.endpoint)?.origin)),
    validate,
    async send(subscription, id, signal, receipt) {
      const sub = validate(subscription);
      if (sub.provider === 'apns') return apple.send(sub, id, signal);
      const payload = { type: TYPE };
      if (sub.showDetails && Number.isSafeInteger(receipt?.count) && receipt.count > 0) {
        payload.receipt = { count: receipt.count, amountText: receipt.amountText };
        if (Number.isSafeInteger(receipt.amountSats) && receipt.amountSats > 0) {
          try {
            payload.receipt.amountFormat = getAmountFormat() ?? 'symbol';
            payload.receipt.amountSats = receipt.amountSats;
          } catch {
            // A damaged display preference must not prevent delivery of the receipt.
          }
        }
        if (['bitcoin', 'lightning', 'direct-funding'].includes(receipt.method))
          payload.receipt.method = receipt.method;
      }
      // Keep the encrypted preview's size independent of the amount and rail.
      const room = () => 160 - Buffer.byteLength(JSON.stringify(payload));
      if (room() < 0) delete payload.receipt.amountText;
      const message = JSON.stringify(payload) + ' '.repeat(payload.receipt ? Math.max(0, room()) : 0);
      const request = webPush.generateRequestDetails(sub, message, {
        TTL: 86400,
        urgency: 'normal',
        topic: id.replaceAll('-', ''),
        contentEncoding: 'aes128gcm',
        vapidDetails: { subject: contact, ...keys },
      });
      return post(request, signal);
    },
    close() {
      apple?.close?.();
    },
  };
}
module.exports = { createReceiptProviders };
