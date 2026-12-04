'use strict';

const { fail } = require('./phone-pairing');

// These are the calls the pinned wallet-core makes while building snapshots,
// reviewing a payment, and creating or checking a receive request.
const READ = new Set([
  'info', 'balance', 'liquidity', 'channels', 'utxos', 'peers', 'payments', 'payment', 'invoices',
  'transactions', 'receive/requests', 'receive/offline', 'direct-funding/received', 'channel-send/list',
  'fees/estimates', 'primaries', 'receive/quote', 'jit/quote', 'receive/onchain', 'drain',
]);
const RECEIVE = new Set([
  'address/new', 'invoice/decode', 'invoice/create', 'jit/invoice', 'receive/requests', 'direct-funding/request',
]);
const SPEND = new Set([
  'invoice/pay-all/quote', 'payment/estimate', 'channel/splice-quote', 'channel-send/quote',
  'invoice/pay-all', 'invoice/pay-safe', 'channel/splice-out', 'channel-send/execute', 'direct-funding/send',
]);

function scopedFetch({ walletId, origin, authorize = () => {}, fetch: request = globalThis.fetch }) {
  const api = '/wallets/' + encodeURIComponent(walletId) + '/api/';
  const record = '/api/wallets/' + encodeURIComponent(walletId);
  return (path, init) => {
    const destination = new URL(origin());
    if (destination.protocol !== 'http:' || destination.hostname !== '127.0.0.1' ||
        destination.username || destination.password || destination.pathname !== '/' || destination.search || destination.hash)
      throw new Error('Invalid wallet manager origin');
    const url = new URL(path, destination);
    const route = url.pathname.startsWith(api) ? url.pathname.slice(api.length) : '';
    const method = init.method || 'GET';
    const read = method === 'GET' && (READ.has(route) || url.pathname === '/api/config' || url.pathname === record || url.pathname === record + '/activity');
    const spend = method === 'POST' && SPEND.has(route);
    if (url.origin !== destination.origin || url.username || url.password || url.hash ||
        !(read || spend || (method === 'POST' && RECEIVE.has(route))))
      fail('UNSUPPORTED_ACTION', 'This wallet action is unavailable on a paired phone.', 403);
    // Check again directly before each fetch, including the final dispatch of a
    // reviewed send. A grant can be revoked while wallet-core awaits a quote.
    authorize(spend);
    return request(url, { ...init, signal: init.signal ?? AbortSignal.timeout(120_000), redirect: 'error', credentials: 'omit' });
  };
}
async function createControllerWalletClient(options) {
  const { createHostWalletClient } = await import('../web/platform/walletClient.ts');
  return createHostWalletClient({ walletId: options.walletId, fetch: scopedFetch(options) });
}
module.exports = { createControllerWalletClient, scopedFetch };
