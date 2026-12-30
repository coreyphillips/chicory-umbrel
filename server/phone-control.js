'use strict';
const { browserOrigin } = require('./browser-origin');
const { mountAmountFormat } = require('./amount-format');

const path = require('node:path');
const { PhonePairing, fail } = require('./phone-pairing');
const { PhoneTransport } = require('./phone-transport');
const { createAssetPhones } = require('./asset-phone');
const { createControllerWalletClient } = require('./controller-wallet');
const { createReceiptDelivery } = require('./receipt-delivery');

function mountPhoneControl(app, { manager, assets, dataDir, origin, strictGuard }) {
  const { registry } = manager;
  const phones = createAssetPhones(assets);
  const createClient = options => registry.asset(options.walletId) ? phones.client(options) : createControllerWalletClient({ ...options, origin });
  const pairing = new PhonePairing({ manager, file: path.join(dataDir, 'phone-control', 'pairing.json'), createClient });
  const getAmountFormat = mountAmountFormat(app, dataDir, strictGuard);
  let delivery;
  try {
    delivery = createReceiptDelivery({
      manager, getAmountFormat, directory: path.join(dataDir, 'receipt-delivery'), isApproved: grant => pairing.isApproved(grant),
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
  // The page asks for those of an asset wallet beside all else of one.
  const bases = ['/api/wallets/:id/phones', '/api/asset-wallets/:id/phones'];
  const at = route => bases.map(base => base + route);
  app.use(bases, strictGuard, browserOrigin('x-chicory-pairing', 'Open paired phones in Chicory settings.'));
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
  const settingsRoute = '/api/receipt-settings';
  app.use(settingsRoute, strictGuard, browserOrigin('x-chicory-pairing', 'Open paired phones in Chicory settings.'));
  const receiptSettings = handle(req => {
    try {
      return req.method === 'PUT' ? delivery.setAndroidSettings(req.body) : delivery.getAndroidSettings();
    } catch (error) {
      if (error.code === 'INVALID_RECEIPT_SETTINGS') fail(error.code, error.message);
      fail('PUSH_UNAVAILABLE', 'Could not access Android notification settings on this Umbrel.', 503);
    }
  });
  app.get(settingsRoute, receiptSettings);
  app.put(settingsRoute, receiptSettings);
  app.use(bases[1], (req, res, next) => {
    if (registry.asset(req.params.id)) next();
    else handle(() => fail('WALLET_UNAVAILABLE', 'Choose an available wallet.', 404))(req, res);
  });
  app.get(bases, handle(req => pairing.list(req.params.id)));
  app.post(at('/invite'), handle(async req => {
    pairing.record(req.params.id);
    issuing++;
    try { return pairing.invite(req.params.id, await listener.address()); }
    finally { issuing--; }
  }));
  app.post(at('/approve'), handle(req => pairing.approve(req.params.id, req.body || {})));
  app.delete(at('/:deviceId'), handle(req => pairing.revoke(req.params.id, req.params.deviceId)));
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
