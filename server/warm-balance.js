'use strict';

const { browserOrigin } = require('./browser-origin');

const MAX_ENTRIES = 256;
const TTL_MS = 30 * 60 * 1000;
const sums = ['totalSats', 'availableSats', 'pendingSats', 'receivableSats'];
const isSum = value => Number.isSafeInteger(value) && value >= 0;

/** A short-lived read-only view for the tab that last confirmed these figures. */
function mountWarmBalances(api, manager, strictGuard, now = Date.now) {
  const entries = new Map();
  const sweep = setInterval(() => {
    for (const [key, entry] of entries) if (now() - entry.receivedAt >= TTL_MS) entries.delete(key);
  }, 60_000);
  sweep.unref();
  api.route('/wallets/:id/warm-balance/:network')
    .all(strictGuard, browserOrigin('x-chicory-balance', 'Open the wallet in Chicory.'), (req, res, next) => {
      const handle = req.get('x-chicory-tab');
      const record = manager.registry.get(req.params.id);
      if (!handle || !/^[a-f0-9]{48}$/.test(handle) || !record || record.network !== req.params.network || record.restoreHold)
        return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Wallet view unavailable.' } });
      // Only the random handle travels in the private request header. No balances,
      // wallet addresses, IDs, or history are stored on disk by this cache.
      res.locals.balanceKey = JSON.stringify([handle, record.id, record.network, record.createdAt]);
      next();
    })
    .get((req, res) => {
      const key = res.locals.balanceKey;
      const entry = entries.get(key);
      if (entry && now() - entry.receivedAt >= TTL_MS) entries.delete(key);
      res.json({ ok: true, result: entries.get(key)?.view ?? null });
    })
    .put((req, res) => {
      const { balance, updatedAt } = req.body ?? {};
      // What a channel on hold keeps comes with the sums only while there is one.
      const held = balance?.heldSats === undefined ? [] : ['heldSats'];
      if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0 || !balance ||
          ![...sums, ...held].every(name => isSum(balance[name])))
        return res.status(400).json({ ok: false, error: { code: 'INVALID_PARAMS', message: 'Invalid wallet figures.' } });
      const key = res.locals.balanceKey;
      const old = entries.get(key);
      if (!old || now() - old.receivedAt >= TTL_MS || old.view.updatedAt <= updatedAt) {
        entries.delete(key);
        const view = { updatedAt, balance: Object.fromEntries([...sums, ...held].map(name => [name, balance[name]])) };
        entries.set(key, { receivedAt: now(), view });
        if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
      }
      res.json({ ok: true, result: true });
    });
  return () => clearInterval(sweep);
}

module.exports = { mountWarmBalances, TTL_MS };
