'use strict';

const path = require('node:path');
const { PhonePairing, fail } = require('./phone-pairing');
const { PhoneTransport } = require('./phone-transport');
const { createControllerWalletClient } = require('./controller-wallet');
const { createReceiptDelivery } = require('./receipt-delivery');

function mountPhoneControl(app, { manager, dataDir, origin, strictGuard }) {
  const createClient = options => createControllerWalletClient({ ...options, origin });
  const pairing = new PhonePairing({ manager, file: path.join(dataDir, 'phone-control', 'pairing.json'), createClient });
  let delivery;
  try {
    delivery = createReceiptDelivery({
      manager, directory: path.join(dataDir, 'receipt-delivery'), isApproved: grant => pairing.isApproved(grant),
      snapshot: async grant => {
        const authorize = () => {
          if (!pairing.isApproved(grant)) fail('DEVICE_NOT_PAIRED', 'Phone authorization expired.', 403);
        };
        const client = await createClient({ walletId: grant.walletId, authorize });
        return client.snapshot();
      },
    });
  } catch {
    console.warn('Receipt notification storage or provider configuration is unavailable.');
    delivery = {
      capabilities: () => ({ apns: false, unifiedpush: false }),
      setSubscription: () => fail('PUSH_UNAVAILABLE', 'Receipt notifications are unavailable on this host.', 503),
      revoke() {}, close() {},
    };
  }
  pairing.delivery = delivery;
  let listener = new PhoneTransport(pairing);
  let issuing = 0;
  let stopped = false;
  async function resume() {
    if (stopped || issuing) return;
    const active = pairing.data().devices.some(grant => pairing.isApproved(grant));
    const invited = [...pairing.invites.keys()].some(id => pairing.pending(id));
    if (active || invited) await listener.start();
    else if (listener.opening) {
      const idle = listener;
      listener = new PhoneTransport(pairing);
      await idle.close();
    }
  }
  // A transient bind failure at boot should recover without a new pairing.
  // Close the endpoint after the last invitation or grant goes away.
  const timer = setInterval(() => { void resume().catch(() => {}); }, 60_000);
  timer.unref();
  const base = '/api/wallets/:id/phones';
  app.use(base, strictGuard, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const source = req.get('origin');
    let sameOrigin = !source;
    if (source) {
      try { sameOrigin = new URL(source).host === req.get('host'); }
      catch { sameOrigin = false; }
    }
    // app_proxy can rewrite Host. Sec-Fetch-Site is browser-controlled and
    // preserves the browser's view of the origin in that case.
    const site = req.get('sec-fetch-site');
    if (site && site !== 'same-origin') sameOrigin = false;
    else if (site === 'same-origin') sameOrigin = true;
    if (!sameOrigin || req.get('x-chicory-pairing') !== '1'
      || (req.method !== 'GET' && !req.is('application/json')))
      return res.status(403).json({ ok: false, error: { code: 'FORBIDDEN', message: 'Open paired phones in Chicory settings.' } });
    return next();
  });
  function handle(fn) {
    return async (req, res) => {
      try { res.json({ ok: true, result: await fn(req) }); }
      catch (error) {
        const status = error.public ? error.status : 503;
        res.status(status).json({ ok: false, error: {
          code: error.public ? error.code : 'PAIRING_UNAVAILABLE',
          message: error.public ? error.message : 'Phone pairing is unavailable on this host.',
        } });
      }
    };
  }
  app.get(base, handle(req => pairing.list(req.params.id)));
  app.post(base + '/invite', handle(async req => {
    pairing.record(req.params.id);
    issuing++;
    try { return pairing.invite(req.params.id, await listener.address()); }
    finally { issuing--; }
  }));
  app.post(base + '/approve', handle(req => pairing.approve(req.params.id, req.body || {})));
  app.delete(base + '/:deviceId', handle(req => pairing.revoke(req.params.id, req.params.deviceId)));
  return {
    resume,
    async close() {
      stopped = true;
      clearInterval(timer);
      await Promise.all([listener.close(), delivery.close()]);
    },
  };
}
module.exports = { mountPhoneControl };
