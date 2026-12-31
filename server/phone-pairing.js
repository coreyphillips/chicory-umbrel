'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { ACTIONS: ASSET_ACTIONS } = require('./asset-phone');
const { atomicSave } = require('./browser-wallet');

const INVITE_MS = 5 * 60_000;
/** How long a phone that was taken off the list, and was away, can still call and hear that. */
const GONE_MS = 24 * 60 * 60_000;
const DEVICE = /^[a-f0-9]{64}$/;
const WALLET = /^[A-Za-z0-9_-]{1,128}$/;
const NETWORKS = new Set(['mainnet', 'testnet', 'regtest']);
const SPEND = new Set(['quoteMax', 'prepareSend', 'send']);
const ACTIONS = new Map([
  ['snapshot', [0, 0]], ['quoteMax', [1, 1]], ['prepareSend', [1, 1]], ['send', [1, 1]],
  ['quoteReceive', [1, 1]], ['receive', [1, 1]], ['getReceiveStatus', [1, 1]], ['importReceiveRequest', [1, 2]],
]);
function fail(code, message, status = 400) {
  throw Object.assign(new Error(message), { code, status, public: true });
}
/** What a pairing holds for: the wallet's node, or what the record of an asset wallet says of the files it was made with. A copy of the whole folder says the same. */
const identity = rec => rec.assets ? rec.files : rec.nodeId;
/** The arguments of an action of today's wallets. */
function fits(action, args, [least, most]) {
  return args.length >= least && args.length <= most
    && args.every(a => action === 'importReceiveRequest' ? typeof a === 'string' : a && typeof a === 'object' && !Array.isArray(a));
}
function unpaired() { fail('DEVICE_NOT_PAIRED', 'This phone is not paired with this wallet.', 403); }
function valid(scope) {
  return scope && typeof scope.walletId === 'string' && WALLET.test(scope.walletId) && NETWORKS.has(scope.network)
    && typeof scope.deviceId === 'string' && DEVICE.test(scope.deviceId);
}
function same(a, b) { return a.walletId === b.walletId && a.network === b.network && a.deviceId === b.deviceId; }
function hash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }

class PhonePairing {
  constructor({ manager, file, now = Date.now, createClient }) {
    this.manager = manager;
    this.file = file;
    this.now = now;
    this.createClient = createClient;
    this.invites = new Map();
    this.clients = new Map();
    this.delivery = null;
  }
  data() {
    if (!this.saved) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (saved.version !== 1 || !DEVICE.test(saved.key) || !Array.isArray(saved.devices)
          || !saved.devices.every(d => valid(d) && typeof d.spend === 'boolean' && typeof d.enrollmentId === 'string'))
          throw new Error('Invalid phone pairing data');
        this.saved = saved;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        this.saved = { version: 1, key: null, devices: [] };
      }
    }
    return this.saved;
  }
  save(data) { atomicSave(this.file, data); this.saved = data; }
  key() {
    if (!this.data().key) this.save({ ...this.data(), key: crypto.randomBytes(32).toString('hex') });
    return Buffer.from(this.data().key, 'hex');
  }
  find(walletId) {
    return this.manager.registry.get(walletId) ?? this.manager.registry.asset(walletId);
  }
  record(walletId) {
    const rec = typeof walletId === 'string' && WALLET.test(walletId) && this.find(walletId);
    if (!rec || !NETWORKS.has(rec.network)) fail('WALLET_UNAVAILABLE', 'Choose an available wallet.', 404);
    return rec;
  }
  matchesWallet(entry) {
    const record = this.find(entry.walletId);
    return !!record && record.network === entry.network && !!entry.nodeId && identity(record) === entry.nodeId;
  }
  grant(scope) {
    return valid(scope) && this.data().devices.find(d => same(d, scope) && this.matchesWallet(d)
      && (!scope.enrollmentId || d.enrollmentId === scope.enrollmentId));
  }
  isApproved(scope) { return !!this.grant(scope); }
  /** Whether a phone may call: one that is paired, one with an invitation, or one that was taken off the list lately. */
  expects() {
    const { devices, goneAt } = this.data();
    const gone = this.now() - goneAt;
    return devices.some(d => this.isApproved(d)) || [...this.invites.keys()].some(id => this.pending(id)) || (gone >= 0 && gone < GONE_MS);
  }
  pending(walletId) {
    const invitation = this.invites.get(walletId);
    if (invitation && invitation.expires > this.now() && this.matchesWallet(invitation)) return invitation;
    this.invites.delete(walletId);
  }
  invite(walletId, address) {
    const rec = this.record(walletId);
    const nodeId = identity(rec);
    if (typeof nodeId !== 'string' || !nodeId)
      fail('WALLET_UNAVAILABLE', 'Wait for the wallet to connect before pairing a phone.', 409);
    if (rec.assets && rec.phrasePending)
      fail('WALLET_UNAVAILABLE', 'Write down the recovery phrase of this wallet before you pair a phone.', 409);
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = this.now() + INVITE_MS;
    // A phone that knows no other unit than bitcoin does not read version 2.
    const query = new URLSearchParams({ v: rec.assets ? '2' : '1', host: address.host, wallet: rec.id,
      network: rec.network, invite: token, expires: String(expires) });
    if (address.relay) query.set('relay', address.relay);
    for (const addr of address.addresses || []) query.append('addr', addr);
    this.invites.set(walletId, { walletId, network: rec.network, nodeId, digest: hash(token), expires });
    return { uri: 'chicory://pair?' + query, expires };
  }
  claim(scope, request) {
    const entry = this.pending(scope.walletId);
    if (!entry || entry.network !== scope.network || typeof request.invite !== 'string'
      || !/^[A-Za-z0-9_-]{43}$/.test(request.invite) || hash(request.invite) !== entry.digest
      || (entry.deviceId && entry.deviceId !== scope.deviceId))
      fail('INVALID_INVITATION', 'Create a new pairing code on Umbrel.');
    if (this.isApproved(scope)) fail('ALREADY_PAIRED', 'This phone is already paired.');
    if (!entry.deviceId) {
      if (typeof request.label !== 'string' || !request.label.trim() || request.label.length > 64 || /[\p{Cc}\p{Cf}]/u.test(request.label))
        fail('INVALID_LABEL', 'Enter a phone name of up to 64 characters.');
      Object.assign(entry, { deviceId: scope.deviceId, label: request.label.trim(),
        code: crypto.randomInt(1_000_000).toString().padStart(6, '0') });
    }
    return { pending: true, code: entry.code };
  }
  list(walletId) {
    this.record(walletId);
    const pending = this.pending(walletId);
    return {
      pending: pending?.deviceId ? [{ deviceId: pending.deviceId, label: pending.label, code: pending.code, expires: pending.expires }] : [],
      devices: this.data().devices.filter(d => d.walletId === walletId && this.matchesWallet(d))
        .map(({ deviceId, label, spend }) => ({ deviceId, label, spend })),
    };
  }
  approve(walletId, body) {
    const entry = this.pending(walletId);
    if (!entry?.deviceId || entry.deviceId !== body.deviceId || entry.code !== body.code || typeof body.spend !== 'boolean')
      fail('INVALID_APPROVAL', 'Compare the current code on both devices before approving.');
    if (this.isApproved(entry)) fail('ALREADY_PAIRED', 'This phone is already paired.');
    const { network, nodeId, deviceId, label } = entry;
    const device = { walletId, network, nodeId, deviceId, label, spend: body.spend, enrollmentId: crypto.randomUUID() };
    this.save({ ...this.data(), devices: [...this.data().devices.filter(d => !same(d, device)), device] });
    this.invites.delete(walletId);
    return { approved: true };
  }
  async revoke(walletId, deviceId) {
    const rec = this.record(walletId);
    if (typeof deviceId !== 'string' || !DEVICE.test(deviceId)) fail('INVALID_DEVICE', 'Choose a paired phone.');
    if (this.pending(walletId)?.deviceId === deviceId) this.invites.delete(walletId);
    const scope = { walletId, network: rec.network, deviceId };
    const existing = this.data().devices.find(d => same(d, scope));
    if (existing) {
      this.save({ ...this.data(), devices: this.data().devices.filter(d => d !== existing), goneAt: this.now() });
      this.clients.delete(existing.enrollmentId);
      await this.delivery?.revoke(existing);
    }
    return { revoked: true };
  }
  async dispatch(deviceId, request) {
    const { walletId, network } = request || {};
    const scope = { walletId, network, deviceId };
    if (!valid(scope)) unpaired();
    const assets = !!this.manager.registry.asset(walletId);
    // Nor does it say in its requests that it knows units.
    if (assets && request.units !== 1) fail('UPDATE_REQUIRED', 'Update Chicory on this phone to use this wallet.', 403);
    if (request.op === 'claim') return this.claim(scope, request);
    const grant = this.grant(scope);
    if (request.op === 'status') {
      const entry = this.pending(walletId);
      if (!grant && (!entry || !same(entry, scope))) unpaired();
      const identity = { walletId, network, name: this.record(walletId).name };
      return grant
        ? { ...identity, state: 'approved', permissions: { spend: grant.spend }, notifications: this.delivery.capabilities() }
        : { ...identity, state: 'pending', code: entry.code };
    }
    if (!grant) unpaired();
    if (request.op === 'forget') return this.revoke(walletId, deviceId);
    if (request.op === 'notifications') {
      if (!Object.hasOwn(request, 'subscription')) fail('INVALID_SUBSCRIPTION', 'Choose a notification subscription.');
      return this.delivery.setSubscription(grant, request.subscription);
    }
    const { args, action } = request;
    const spec = request.op === 'wallet' && (assets ? ASSET_ACTIONS : ACTIONS).get(action);
    if (!spec) fail('UNSUPPORTED_ACTION', 'This action is unavailable on a paired phone.', 403);
    if (!Array.isArray(args) || !(assets ? args.length === spec.args.length && spec.args.every((form, i) => form(args[i])) : fits(action, args, spec)))
      fail('INVALID_PARAMS', 'Check the wallet request parameters.');
    if ((assets ? spec.spend : SPEND.has(action)) && !grant.spend) fail('SPEND_DISABLED', 'This phone does not have spending permission.', 403);
    if (!this.clients.has(grant.enrollmentId)) {
      const authorize = (spending = false) => {
        const current = this.grant(grant);
        if (!current) unpaired();
        if (spending && !current.spend) fail('SPEND_DISABLED', 'Spending permission is required.', 403);
      };
      const client = Promise.resolve(this.createClient({ walletId, authorize })).catch(error => {
        this.clients.delete(grant.enrollmentId);
        throw error;
      });
      this.clients.set(grant.enrollmentId, client);
    }
    const client = await this.clients.get(grant.enrollmentId);
    if (!this.isApproved(grant)) unpaired();
    const result = await client[action](...args);
    if (!this.isApproved(grant)) {
      if (['send', 'convert', 'receive', 'importReceiveRequest'].includes(action))
        fail('RESULT_UNCERTAIN', 'Phone access changed during this request. Check Activity on Umbrel before retrying.');
      unpaired();
    }
    return result;
  }
}
module.exports = { PhonePairing, fail };
