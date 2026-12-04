'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const { createReceiptProviders } = require('./receipt-providers');

// Run only on the publisher's server behind its HTTPS reverse proxy. Each
// digest represents one installation and can be removed independently.
function createApnsRelay({ providers, digests, now = Date.now }) {
  if (!providers.capabilities().apns)
    throw new Error('Configure the app-specific APNs credential on the relay.');
  if (
    !Array.isArray(digests) ||
    !digests.length ||
    !digests.every((d) => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d))
  ) {
    throw new Error('Configure a JSON list of SHA-256 installation token digests.');
  }
  const hosts = new Map(digests.map((d) => [d, { start: 0, count: 0 }]));
  let pending = 0;
  const server = http.createServer(
    { requestTimeout: 10000, headersTimeout: 10000, maxHeaderSize: 4096 },
    async (req, res) => {
      const reply = (status) => {
        res.writeHead(status, { 'Cache-Control': 'no-store' });
        res.end();
      };
      if (req.method !== 'POST' || req.url !== '/v1/receipts') return reply(404);
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1];
      const host = token && hosts.get(crypto.createHash('sha256').update(token).digest('hex'));
      if (!host) return reply(401);
      const time = now();
      if (time - host.start >= 60000) {
        host.start = time;
        host.count = 0;
      }
      if (host.count >= 120 || pending >= 24) return reply(429);
      host.count++;
      if (req.headers['content-type'] !== 'application/json') return reply(415);
      pending++;
      try {
        let bytes = 0;
        const parts = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 2048) return reply(413);
          parts.push(chunk);
        }
        const { id, subscription } = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (
          typeof id !== 'string' ||
          !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
          subscription?.provider !== 'apns'
        )
          return reply(400);
        const value = providers.validate(subscription);
        const result = await providers.send(value, id, AbortSignal.timeout(10000));
        reply(result === 'sent' ? 204 : result === 'expired' ? 410 : 503);
      } catch (error) {
        reply(error instanceof SyntaxError || error?.code === 'INVALID_SUBSCRIPTION' ? 400 : 503);
      } finally {
        pending--;
      }
    }
  );
  server.on('close', () => providers.close());
  return server;
}
if (require.main === module) {
  const {
    CHICORY_APNS_TEAM_ID,
    CHICORY_APNS_KEY_ID,
    CHICORY_APNS_KEY_FILE,
    CHICORY_APNS_CLIENT_DIGESTS_FILE,
  } = process.env;
  const providers = createReceiptProviders('.', {
    CHICORY_APNS_TEAM_ID,
    CHICORY_APNS_KEY_ID,
    CHICORY_APNS_KEY_FILE,
  });
  const relay = createApnsRelay({
    providers,
    digests: JSON.parse(fs.readFileSync(CHICORY_APNS_CLIENT_DIGESTS_FILE, 'utf8')),
  });
  relay.listen(Number(process.env.PORT || 3132), '127.0.0.1');
}
module.exports = { createApnsRelay };
