'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { config } = require('./config');
const { createReceiptProviders } = require('./receipt-providers');
const { ReceiptObserver } = require('./receipt-observer.ts');

const DAY = 86400000;
const grantKey = ({ walletId, network, deviceId, enrollmentId }) =>
  JSON.stringify([walletId, network, deviceId, enrollmentId]);
const denied = () =>
  Object.assign(new Error('This phone is no longer paired.'), { code: 'DEVICE_NOT_PAIRED', statusCode: 403 });
const snapshotUnavailable = () =>
  Object.assign(new Error('Reconnect the wallet before registering notifications.'), {
    code: 'WALLET_UNAVAILABLE',
    statusCode: 503,
  });

function createReceiptDelivery({
  manager,
  isApproved,
  snapshot,
  directory = path.join(config.dataDir, 'receipt-delivery'),
  providers,
  getAmountFormat,
  now = Date.now,
  intervalMs = 30000,
  log = console.warn,
}) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  providers ??= createReceiptProviders(directory, process.env, { getAmountFormat });
  const dbFile = path.join(directory, 'delivery.sqlite');
  const db = new DatabaseSync(dbFile);
  fs.chmodSync(dbFile, 0o600);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS phones (
      id TEXT PRIMARY KEY, subscription TEXT NOT NULL, checkpoint TEXT NOT NULL,
      version TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS pending (
      id TEXT NOT NULL REFERENCES phones(id) ON DELETE CASCADE, receipt TEXT NOT NULL,
      notification TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(id, receipt)
    );
  `);
  const q = (sql) => db.prepare(sql);
  const phone = q('SELECT * FROM phones WHERE id=?');
  const phones = q('SELECT * FROM phones');
  const remove = q('DELETE FROM phones WHERE id=?');
  const insertPending = q('INSERT OR IGNORE INTO pending VALUES(?,?,?,?)');
  const pending = q('SELECT * FROM pending WHERE id=? ORDER BY created, rowid');
  const removePending = q('DELETE FROM pending WHERE id=? AND receipt=?');
  let running,
    scheduled,
    closed = false;
  const canDeliver = providers.canDeliver ?? (() => true);
  const changes = new Map();
  const sends = new Map();
  function setAndroidSettings(value) {
    const settings = providers.setAndroidSettings(value);
    for (const row of phones.all()) {
      if (canDeliver(JSON.parse(row.subscription))) continue;
      // Keep enrollment and the observer, but drop alerts for a disabled route.
      sends.get(row.id)?.abort();
      q('DELETE FROM pending WHERE id=?').run(row.id);
      q('UPDATE phones SET version=?, attempts=0, next=0 WHERE id=?').run(randomUUID(), row.id);
    }
    schedule();
    return settings;
  }

  function revoke(grant) {
    if (closed) return;
    const id = grantKey(grant);
    changes.delete(id);
    sends.get(id)?.abort();
    remove.run(id);
  }
  function checkSnapshot(value, grant) {
    if (
      value?.demo ||
      value?.wallet?.id !== grant.walletId ||
      value.wallet.network !== grant.network ||
      !Number.isSafeInteger(value.updatedAt) ||
      value.updatedAt <= 0 ||
      !Array.isArray(value.activity)
    )
      throw snapshotUnavailable();
    return value;
  }
  async function setSubscription(grant, value) {
    if (closed || !grant?.enrollmentId || !isApproved(grant)) throw denied();
    if (value === null) {
      revoke(grant);
      return { enabled: false };
    }
    const subscription = providers.validate(value);
    const sub = JSON.stringify(subscription);
    const id = grantKey(grant),
      operation = Symbol();
    changes.set(id, operation);
    try {
      let row = phone.get(id);
      if (row?.subscription === sub) return { enabled: true };
      let baseline;
      if (!row) {
        const observer = new ReceiptObserver();
        observer.observe(checkSnapshot(await snapshot(grant), grant));
        baseline = JSON.stringify(observer.checkpoint());
        // The owner may have changed the allowed origins while loading the snapshot.
        providers.validate(subscription);
      }
      if (closed || changes.get(id) !== operation || !isApproved(grant)) throw denied();
      row = phone.get(id);
      sends.get(id)?.abort();
      if (row)
        q('UPDATE phones SET subscription=?, version=?, attempts=0, next=0 WHERE id=?').run(
          sub,
          randomUUID(),
          id
        );
      else
        q('INSERT INTO phones(id,subscription,checkpoint,version) VALUES(?,?,?,?)').run(
          id,
          sub,
          baseline,
          randomUUID()
        );
      schedule();
      return { enabled: true };
    } finally {
      if (changes.get(id) === operation) changes.delete(id);
    }
  }
  async function scan() {
    const cache = new Map();
    for (const old of phones.all()) {
      if (closed) break;
      const [walletId, network, deviceId, enrollmentId] = JSON.parse(old.id);
      const grant = { walletId, network, deviceId, enrollmentId };
      if (!enrollmentId) {
        remove.run(old.id);
        continue;
      }
      if (!isApproved(grant)) {
        revoke(grant);
        continue;
      }
      const scope = JSON.stringify([walletId, network]);
      try {
        if (!cache.has(scope)) cache.set(scope, Promise.resolve(snapshot(grant)));
        const current = checkSnapshot(await cache.get(scope), grant);
        if (closed || !isApproved(grant)) continue;
        const row = phone.get(old.id);
        if (!row || row.version !== old.version) continue;
        const observer = new ReceiptObserver(JSON.parse(row.checkpoint));
        const receipts = observer.observe(current);
        const subscription = JSON.parse(row.subscription);
        const deliver = canDeliver(subscription);
        db.exec('BEGIN IMMEDIATE');
        try {
          if (deliver) {
            for (const receipt of receipts) insertPending.run(row.id, receipt, randomUUID(), now());
          } else {
            q('DELETE FROM pending WHERE id=?').run(row.id);
          }
          q('DELETE FROM pending WHERE id=? AND created<?').run(row.id, now() - DAY);
          q('UPDATE phones SET checkpoint=? WHERE id=?').run(JSON.stringify(observer.checkpoint()), row.id);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        if (!deliver || row.next > now()) continue;
        const batch = pending.all(row.id).filter((item) => observer.isConfirmed(item.receipt));
        if (!batch.length) continue;
        const controller = new AbortController();
        sends.set(row.id, controller);
        const timeout = setTimeout(() => controller.abort(), 15000);
        let outcome;
        try {
          outcome = await providers.send(
            subscription,
            batch[0].notification,
            controller.signal,
            subscription.provider === 'unifiedpush' && subscription.showDetails === true
              ? observer.summarize(batch.map(item => item.receipt)) : undefined
          );
        } catch {
          outcome = 'retry';
        } finally {
          clearTimeout(timeout);
          sends.delete(row.id);
        }
        if (closed || !isApproved(grant) || phone.get(row.id)?.version !== row.version) continue;
        if (outcome === 'expired') {
          revoke(grant);
          continue;
        }
        if (outcome === 'sent') {
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const item of batch) removePending.run(row.id, item.receipt);
            q('UPDATE phones SET attempts=0, next=0 WHERE id=?').run(row.id);
            db.exec('COMMIT');
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        } else {
          const delay = Math.min(3600000, 30000 * 2 ** Math.min(row.attempts, 7));
          q('UPDATE phones SET attempts=attempts+1, next=? WHERE id=?').run(now() + delay, row.id);
        }
      } catch {
        /* A wallet that is offline keeps its last checkpoint and pending deliveries. */
      }
    }
  }
  function reconcile() {
    if (closed) return Promise.resolve();
    if (!running)
      running = scan()
        .catch(() => log('Chicory could not reconcile receipt notifications.'))
        .finally(() => {
          running = null;
        });
    return running;
  }
  function schedule() {
    if (closed || scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      void reconcile();
    }, 600);
    scheduled.unref();
  }
  manager?.receiptEvents?.on('change', schedule);
  const poll = setInterval(reconcile, intervalMs);
  poll.unref();
  schedule();
  return {
    capabilities: providers.capabilities,
    getAndroidSettings: providers.androidSettings,
    setAndroidSettings,
    setSubscription,
    revoke,
    reconcile,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(poll);
      clearTimeout(scheduled);
      manager?.receiptEvents?.off('change', schedule);
      for (const c of sends.values()) c.abort();
      providers.close?.();
      await running;
      db.close();
    },
  };
}
module.exports = { createReceiptDelivery };
