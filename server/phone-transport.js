'use strict';

const { fail } = require('./phone-pairing');
const ALPN = Array.from(Buffer.from('chicory/wallet-control/1'));
const REQUEST_LIMIT = 64 * 1024;
const RESPONSE_LIMIT = 8 * 1024 * 1024;
function deadline(operation, ms) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out')), ms); timer.unref(); });
  return Promise.race([operation, limit]).finally(() => clearTimeout(timer));
}
const PUBLIC_DELIVERY_ERRORS = new Set(['INVALID_SUBSCRIPTION', 'PUSH_UNAVAILABLE', 'WALLET_UNAVAILABLE', 'DEVICE_NOT_PAIRED']);
function packetError(error) {
  if (error?.public || error?.name === 'WalletError' || PUBLIC_DELIVERY_ERRORS.has(error?.code)) {
    const { feeSats, satPerVbyte } = error;
    // A fee that is much has to be named by its rate, so the phone is told both.
    return { code: String(error.code || 'WALLET_ERROR').slice(0, 96), message: String(error.message).slice(0, 384),
      ...(Number.isFinite(feeSats) && Number.isFinite(satPerVbyte) && { feeSats, satPerVbyte }) };
  }
  return { code: 'UNAVAILABLE', message: 'The wallet could not complete this request. Check Activity before retrying a payment.' };
}
function frame(payload) {
  const content = Buffer.from(JSON.stringify(payload));
  if (content.length > RESPONSE_LIMIT) fail('RESPONSE_LIMIT', 'Wallet response exceeds the phone transport limit.');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(content.length);
  return Buffer.concat([header, content]);
}

class PhoneTransport {
  constructor(pairing, { localOnly = process.env.CHICORY_CONTROL_LOCAL_ONLY === '1' } = {}) {
    this.pairing = pairing;
    this.localOnly = localOnly;
    this.active = 0;
    this.peers = new Map();
    this.closed = false;
  }
  async start() {
    if (this.closed) throw new Error('Phone listener closed');
    if (!this.opening) {
      this.opening = this.bind().catch(() => {
        this.opening = null;
        fail('PAIRING_UNAVAILABLE', 'The iroh phone listener could not start.', 503);
      });
    }
    return this.opening;
  }
  async bind() {
    const { Endpoint, RelayMode } = require('@number0/iroh/index.js');
    const builder = Endpoint.builder();
    if (this.localOnly) {
      builder.applyMinimal();
      builder.relayMode(RelayMode.disabled());
      builder.bindAddr('127.0.0.1:0');
      builder.bindAddr('[::1]:0');
    } else {
      builder.applyN0();
    }
    builder.secretKey(Array.from(this.pairing.key()));
    builder.alpns([ALPN]);
    const endpoint = await builder.bind();
    if (this.closed) { await endpoint.close(); throw new Error('Phone listener closed'); }
    void this.listen(endpoint).finally(() => {
      if (!this.closed) this.opening = null;
    }).catch(() => {});
    return endpoint;
  }
  async address() {
    const ep = await this.start();
    if (!this.localOnly && !ep.addr().relayUrl()) {
      try { await deadline(ep.online(), 12_000); }
      catch { fail('RELAY_UNAVAILABLE', 'The iroh relay is unavailable. Try pairing again when Umbrel is online.', 503); }
    }
    const addr = ep.addr();
    if (!this.localOnly && !addr.relayUrl()) fail('RELAY_UNAVAILABLE', 'Umbrel is waiting for its iroh relay.', 503);
    const addresses = this.localOnly ? ep.boundSockets() : addr.directAddresses().slice(0, 4);
    return { host: Buffer.from(ep.id().toBytes()).toString('hex'), relay: addr.relayUrl(), addresses };
  }
  async listen(endpoint) {
    try {
      while (!this.closed) {
        const incoming = await endpoint.acceptNext();
        if (!incoming) break;
        if (this.active >= 24) { await incoming.refuse().catch(() => {}); continue; }
        this.active++;
        void this.serve(incoming).catch(() => {}).finally(() => { this.active--; });
      }
    } finally {
      await endpoint.close();
    }
  }
  async serve(incoming) {
    let expired = false;
    let conn, deviceId, counted;
    try {
      conn = await deadline(incoming.accept().then(a => a.connect()).then(c => {
        if (expired) c.close(1n, []);
        return c;
      }), 10_000);
      if (!Buffer.from(conn.alpn()).equals(Buffer.from(ALPN))) return;
      deviceId = Buffer.from(conn.remoteId().toBytes()).toString('hex');
      const count = this.peers.get(deviceId) || 0;
      if (count >= 4) return;
      this.peers.set(deviceId, count + 1);
      counted = true;
      conn.setMaxConcurrentUniStreams(0n);
      conn.setMaxConcurrentBiStreams(1n);
      const stream = await deadline(conn.acceptBi(), 12_000);
      let result;
      try {
        const size = Buffer.from(await deadline(stream.recv.readExact(4), 12_000)).readUInt32BE();
        if (!size || size > REQUEST_LIMIT) fail('INVALID_REQUEST', 'Invalid wallet request size.');
        const bytes = await deadline(stream.recv.readExact(size), 12_000);
        let request;
        try { request = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes))); }
        catch { fail('INVALID_REQUEST', 'Invalid wallet request encoding.'); }
        // Keep the concurrency slot until dispatch settles. Dropping the
        // socket cannot cancel a payment that has already reached the daemon.
        result = frame({ ok: true, result: await this.pairing.dispatch(deviceId, request) });
      } catch (error) { result = frame({ ok: false, error: packetError(error) }); }
      const send = async () => {
        for (let offset = 0; offset < result.length; offset += 32_768)
          await stream.send.writeAll(Array.from(result.subarray(offset, offset + 32_768)));
      };
      await deadline(send(), 20_000);
      await stream.send.finish();
      await deadline(stream.send.stopped(), 10_000);
    } finally {
      expired = true;
      conn?.close(0n, []);
      if (counted) {
        const left = this.peers.get(deviceId) - 1;
        if (left) this.peers.set(deviceId, left);
        else this.peers.delete(deviceId);
      }
    }
  }
  async close() {
    this.closed = true;
    if (this.opening) await this.opening.then(e => e.close()).catch(() => {});
  }
}
module.exports = { PhoneTransport, ALPN, frame, packetError, REQUEST_LIMIT, RESPONSE_LIMIT };
