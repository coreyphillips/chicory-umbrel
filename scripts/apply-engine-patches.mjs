import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { patchStartup } from './engine-startup.mjs';

/** The one engine these edits were reviewed on, and the one engine/ installs. */
export const ENGINE_VERSION = '0.47.14';

export const ORIGINAL_METHOD = `    async getNewAddress() {
        const result = await this.wallet.fetchNextAvailableAddress();
        if (result.isErr()) {
            throw new errors_1.BeignetError('ADDRESS_FAILED', result.error.message);
        }
        return result.value.addressIndex.address;
    }`;
export const FRESH_METHOD = `
    // chicory-host-fresh-address-v2: persist the advance before watching it.
    async getFreshReceiveAddress() {
        // While a payment arrives, the new address can be the one the wallet has just named. At its limit it always is.
        let address;
        for (let tries = 0; address === undefined; tries++) {
            if (tries === 3) throw new errors_1.BeignetError('RECEIVE_ADDRESS_LIMIT', 'The unused receive address limit has been reached.');
            const current = await this.wallet.fetchNextAvailableAddress();
            if (current.isErr()) throw new errors_1.BeignetError('ADDRESS_FAILED', current.error.message);
            const generated = await this.wallet.generateNewReceiveAddress();
            if (generated.isErr()) throw new errors_1.BeignetError('ADDRESS_FAILED', generated.error.message);
            if (generated.value.address !== current.value.addressIndex.address) address = generated.value.address;
        }
        const bitcoin = require('bitcoinjs-lib');
        const script = bitcoin.address.toOutputScript(address, this.getBitcoinNetwork());
        const scriptHash = require('crypto').createHash('sha256').update(script).digest().reverse().toString('hex');
        const watched = await this.wallet.electrum.subscribeToAddresses({ scriptHashes: [scriptHash] });
        if (watched.isErr())
            throw new errors_1.BeignetError('ADDRESS_FAILED', 'The address was reserved but its payment notifications could not be connected.');
        return address;
    }`;
const ORIGINAL_ROUTE = 'const address = await node.getNewAddress();';
const FRESH_ROUTE = 'const address = body?.fresh === true ? await node.getFreshReceiveAddress() : await node.getNewAddress(); // chicory-host-fresh-address-v1';
const RESPONSES = [
  ['return success({ address });', 'return success({ address, ...(body?.fresh === true ? { fresh: true } : {}) });'],
  ['return success({ address, bip21: uri.value });', 'return success({ address, bip21: uri.value, ...(body?.fresh === true ? { fresh: true } : {}) });'],
];
export const RECEIVED_ROUTE = "        'GET /direct-funding/received': () => success(node.listDirectFundingReceived()),";
export const SENT_ROUTE = `        'GET /direct-funding/sent': () => success(node.listDirectFundingPayments().map(row => ({
            requestId: row.requestId, offerId: row.offerId, status: row.status, fundingTxid: row.fundingTxid
        }))),`;
export const RECEIVED_SCOPE = "    { method: 'GET', path: '/direct-funding/received', scopes: ['readonly'] },";
const SENT_SCOPE = "    { method: 'GET', path: '/direct-funding/sent', scopes: ['readonly'] },";
export const FUNDING_SEND = "        'POST /direct-funding/send': async (body) => {";
export const INVOICE_GUARD = `            if (body.paymentHash !== undefined && node.paymentOutcome(body.paymentHash) !== 'gone')
                return failure('DUPLICATE_PAYMENT', 'This invoice is paid or still on its way over Lightning.');`;
// A client can accept the reserve waiver offered for a new home channel.
// Nodes providing liquidity still choose whether to waive their clients' reserve.
// A wallet that converts between bitcoin and an asset needs both sides at their
// reserve for that, so with asset conversion the engine's own setting stays.
export const ORIGINAL_ZERO_RESERVE = `            zeroReserve: {
                role: 'primary',
                advertise: opts.waiveClientReserve === true,
                waiveClientReserve: opts.waiveClientReserve === true
            },`;
export const WALLET_ZERO_RESERVE = `            // chicory-host-zero-reserve-v1: a wallet accepts its primary's reserve waiver.
            zeroReserve: opts.waiveClientReserve === true || opts.jitReceive?.enabled === true || opts.assetConversion === true
                ? {
                    role: 'primary',
                    advertise: opts.waiveClientReserve === true,
                    waiveClientReserve: opts.waiveClientReserve === true
                }
                : { role: 'wallet', advertise: true, waiveClientReserve: false },`;
const once = (text, needle) => text.split(needle).length === 2;

/** Patch an installed package or an isolated copy, never a source checkout. */
export function patchEngine(directory) {
  const root = path.resolve(directory);
  if (fs.existsSync(path.join(root, '.git'))) throw new Error('Refusing to patch a source checkout. Install or copy the engine first.');
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.name !== 'beignet' || packageInfo.version !== ENGINE_VERSION) throw new Error(`The host patch requires exactly Beignet ${ENGINE_VERSION}.`);
  const nodePath = path.join(root, 'dist/cli/beignet-node.js');
  const daemonPath = path.join(root, 'dist/cli/daemon.js');
  const node = fs.readFileSync(nodePath, 'utf8');
  const daemon = fs.readFileSync(daemonPath, 'utf8');
  const routesPath = path.join(root, 'dist/cli/routes.js');
  const routes = fs.readFileSync(routesPath, 'utf8');
  const backendPath = path.join(root, 'dist/lightning/chain/electrum-backend.js');
  const backend = fs.readFileSync(backendPath, 'utf8');
  if (node.includes('chicory-host-zero-reserve-v1') &&
      (!once(node, WALLET_ZERO_RESERVE) || node.includes(ORIGINAL_ZERO_RESERVE)))
    throw new Error('Unexpected zero-reserve patch. No files were changed.');
  // Two methods of one name in a class are no error: the older one would stay in use.
  if (node.includes('chicory-host-fresh-address-v1'))
    throw new Error('This engine has the host patch of an earlier release. Install it again first. No files were changed.');
  const startup = patchStartup(node, backend);
  const replacements = [
    [nodePath, node, [
      [ORIGINAL_METHOD, ORIGINAL_METHOD + FRESH_METHOD],
      [ORIGINAL_ZERO_RESERVE, WALLET_ZERO_RESERVE],
    ]],
    [daemonPath, daemon, [[ORIGINAL_ROUTE, FRESH_ROUTE], ...RESPONSES,
      [RECEIVED_ROUTE, RECEIVED_ROUTE + '\n' + SENT_ROUTE],
      [FUNDING_SEND, FUNDING_SEND + '\n' + INVOICE_GUARD]]],
    [routesPath, routes, [[RECEIVED_SCOPE, RECEIVED_SCOPE + '\n' + SENT_SCOPE]]],
  ];
  const writes = startup.backend === backend ? [] : [[backendPath, startup.backend]];
  for (const [file, original, edits] of replacements) {
    let patched = file === nodePath ? startup.node : original;
    for (const [before, after] of edits) {
      if (once(patched, after)) continue;
      if (!once(patched, before) || patched.includes(after))
        throw new Error('The engine source shape differs from the reviewed host patch. No files were changed.');
      patched = patched.replace(before, after);
    }
    if (patched !== original) writes.push([file, patched]);
  }
  if (!writes.length) return { changed: false, version: packageInfo.version };
  for (const [file, patched] of writes) fs.writeFileSync(file, patched);
  return { changed: true, version: packageInfo.version };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.argv[2];
  if (!directory) throw new Error('Usage: node scripts/apply-engine-patches.mjs /path/to/installed/beignet');
  const result = patchEngine(directory);
  console.log(`Beignet ${result.version} host patch ${result.changed ? 'applied' : 'already present'}.`);
}
