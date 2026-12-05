import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRIMARY_URI } from '@beignet/wallet-core';
import { createHostWalletClient } from './walletClient.ts';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { mergeSnapshot } from '../chicory/src/services/activityMerge.ts';

/**
 * A composite send's record can stay LOCKED after the engine reports its
 * transaction dropped. Activity shows the send under that record in place of
 * the transaction, so the record's stage alone would keep it a completed
 * payment (issue 201).
 */
const PRIMARY = DEFAULT_PRIMARY_URI.split('@')[0];
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const QUOTE = 'aa'.repeat(32);
const COMPOSITE = 'cc'.repeat(32);
const TXID = 'ef'.repeat(32);
const AMOUNT = 450000;

const channel = (channelId: string, fundingTxid: string) => ({
  channelId,
  peerPubkey: PRIMARY,
  htlcUsable: true,
  state: 'NORMAL',
  localBalanceSats: 250000,
  remoteBalanceSats: 50000,
  fundingTxid,
});

const locked = {
  id: COMPOSITE,
  compositeId: COMPOSITE,
  kind: 'composite',
  stage: 'LOCKED',
  address: ADDRESS,
  amountSats: AMOUNT,
  feeSats: 900,
  startedAt: Date.now(),
  txid: TXID,
};

const unconfirmed = {
  txid: TXID,
  type: 'sent',
  valueSats: -(AMOUNT + 900),
  feeSats: 900,
  confirmed: false,
  timestamp: Math.floor(Date.now() / 1000),
};

/** The engine's runtime, listing `sends` and `transactions`. */
function engine() {
  const state: { sends: unknown[]; transactions: unknown[] } = {
    sends: [locked],
    transactions: [unconfirmed],
  };
  const read = (path: string) => {
    if (path === '/api/wallets/wallet') {
      return {
        id: 'wallet',
        network: 'mainnet',
        lfbw: { enabled: true, primaryPubkey: PRIMARY, setup: 'ready' },
      };
    }
    if (path === '/api/wallets/wallet/activity') return [];
    const route = path.replace('/wallets/wallet/api', '').split('?')[0];
    switch (route) {
      case '/api/config':
        return { lfbwAvailable: true, channelSendAvailable: true };
      case '/info':
        return { pendingCloseBalanceSats: 0, erroredBalanceSats: 0 };
      case '/balance':
        return { onchain: 0, lightning: 500000, splicingSats: 0 };
      case '/liquidity':
        return { sendableSats: 490000 };
      case '/channels':
        // The send's transaction also funds both channels.
        return [channel('channel-1', TXID), channel('channel-2', TXID)];
      case '/utxos':
      case '/payments':
      case '/invoices':
        return [];
      case '/transactions':
        return state.transactions;
      case '/peers':
        return [{ pubkey: PRIMARY, state: 'connected' }];
      case '/receive/requests':
        return { requests: [] };
      case '/channel-send/list':
        return state.sends;
      case '/wallet/refresh':
        return { refreshed: true };
      case '/receive/onchain':
        return {
          address: ADDRESS,
          receivedSats: 0,
          confirmedSats: 0,
          transactions: [],
        };
      case '/fees/estimates':
        return { normal: 2 };
      case '/channel/splice-quote':
        return { feeSats: 225, maxAmountSats: 230000 };
      case '/channel-send/quote':
        return {
          quoteId: QUOTE,
          kind: 'composite',
          address: ADDRESS,
          amountSats: AMOUNT,
          feeSats: 900,
          totalSats: AMOUNT + 900,
          feeratePerkw: 500,
          channels: [{ channelId: 'channel-1' }, { channelId: 'channel-2' }],
          skipped: [],
          expiresAt: Date.now() + 120000,
        };
      case '/channel-send/execute':
        // Its channels have started to negotiate; nothing is broadcast.
        return {
          ...locked,
          id: QUOTE,
          stage: 'NEGOTIATING',
          txid: undefined,
        };
    }
    throw new Error(`Unexpected wallet request: ${path}`);
  };
  // Built as the app builds it, with no store: what a client knew is gone
  // with it, and the app's cached snapshot is all that is left.
  const client = () =>
    createHostWalletClient({ walletId: 'wallet', fetch: async path =>
      Response.json({ ok: true, result: read(String(path)) }) });
  return { state, client };
}

/** The rows Activity shows for the send's transaction. */
const shown = (snapshot: WalletSnapshot) =>
  snapshot.activity
    .filter(row => row.txid === TXID)
    .map(row => [row.id, row.status, row.dropped === true]);

for (const fresh of [false, true]) {
  test(`a dropped composite stays failed when read by a ${fresh ? 'restarted' : 'live'} hosted wallet`, async () => {
    const { state, client } = engine();
    const first = client();
    let known = mergeSnapshot(null, await first.snapshot());
    assert.deepEqual(shown(known), [
      [`channel-send:${COMPOSITE}`, 'completed', false],
    ]);
    state.transactions = [{ ...unconfirmed, dropped: true }];
    const reader = fresh ? client() : first;
    known = mergeSnapshot(known, await reader.snapshot());
    assert.deepEqual(shown(known), [
      [`channel-send:${COMPOSITE}`, 'failed', true],
    ]);
    // The engine stops listing the record before the transaction: still one
    // failed payment, and the completed one does not come back.
    state.sends = [];
    known = mergeSnapshot(known, await reader.snapshot());
    assert.deepEqual(shown(known), [[`transaction:${TXID}`, 'failed', true]]);
    state.transactions = [];
    known = mergeSnapshot(known, await reader.snapshot());
    assert.deepEqual(shown(known), []);
  });
}

/** Every row Activity shows, with or without a transaction. */
const rows = (snapshot: WalletSnapshot) =>
  snapshot.activity.map(row => [row.id, row.status, row.dropped === true]);

/**
 * Sends the address on a client of its own. The engine answers before the
 * transaction exists, so the client records the send as a pending
 * submission under the composite's record, which hides it only while the
 * engine lists that record (issue 205).
 */
async function sendComposite() {
  const { state, client } = engine();
  state.sends = [];
  state.transactions = [];
  const sender = client();
  const review = await sender.prepareSend({
    request: ADDRESS,
    amountSats: AMOUNT,
  });
  const result = await sender.send(review);
  assert.equal(result.status, 'pending');
  assert.equal(result.channelSend?.id, COMPOSITE);
  assert.equal(result.txid, undefined);
  const known = mergeSnapshot(null, await sender.snapshot());
  assert.deepEqual(rows(known), [[`submission:${review.id}`, 'pending', false]]);
  return { state, sender, known };
}

test('the client that sent a composite does not show it pending after its dropped record is pruned', async () => {
  let { state, sender, known } = await sendComposite();
  state.sends = [locked];
  state.transactions = [unconfirmed];
  known = mergeSnapshot(known, await sender.snapshot());
  assert.deepEqual(rows(known), [
    [`channel-send:${COMPOSITE}`, 'completed', false],
  ]);
  state.transactions = [{ ...unconfirmed, dropped: true }];
  known = mergeSnapshot(known, await sender.snapshot());
  assert.deepEqual(rows(known), [[`channel-send:${COMPOSITE}`, 'failed', true]]);
  // The record is pruned before the transaction, then the transaction goes
  // too. The submission stays out through both.
  state.sends = [];
  known = mergeSnapshot(known, await sender.snapshot());
  assert.deepEqual(rows(known), [[`transaction:${TXID}`, 'failed', true]]);
  state.transactions = [];
  known = mergeSnapshot(known, await sender.snapshot());
  assert.deepEqual(rows(known), []);
});

test('the client that sent a composite does not show it pending after its aborted record is pruned', async () => {
  let { state, sender, known } = await sendComposite();
  state.sends = [
    { ...locked, stage: 'ABORTED', txid: undefined, reason: 'a peer left' },
  ];
  known = mergeSnapshot(known, await sender.snapshot());
  assert.deepEqual(rows(known), [[`channel-send:${COMPOSITE}`, 'failed', false]]);
  state.sends = [];
  known = mergeSnapshot(known, await sender.snapshot());
  assert.deepEqual(rows(known), []);
});
