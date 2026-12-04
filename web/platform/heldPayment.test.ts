import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Activity } from '@beignet/wallet-core';
import { clearHeldRequests, heldRequest, holdRequest } from '../chicory/src/stage/heldRequests.ts';

// Public coffee example from BOLT 11 and the payment hash it encodes.
const invoice = 'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';
const hash = '0001020304050607080900010203040506070809000102030405060708090102';
const sent: Activity = {
  id: 'settlement', kind: 'sent', status: 'completed', title: 'Sent',
  description: '', reference: hash, feeSats: 0,
  amountSats: 250000, timestamp: 0, paymentHash: hash,
};

beforeEach(clearHeldRequests);

test('the host settlement prevents a second send of a wrapped invoice after a browser reload', () => {
  const wrapped = `bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?%6Cightning=lightning:${invoice}`;
  // A sender can paste another spelling immediately after the response was lost.
  holdRequest(invoice, { status: 'uncertain' });
  assert.equal(heldRequest(wrapped)?.status, 'uncertain');

  // Reopening the app forgets the component state. The fresh host Activity
  // response still identifies the invoice through the normalized payment hash.
  clearHeldRequests();
  assert.equal(heldRequest(wrapped, [{ ...sent, kind: 'received' }]), null);
  assert.deepEqual(heldRequest(wrapped, [sent]), { status: 'completed', item: sent });
});

test('the send stays held as its submission becomes a channel payment in Activity', () => {
  const request = 'bitcoin:bcrt1qexample?amount=0.001';
  const row: Activity = { ...sent, id: 'channel-send', paymentHash: undefined,
    channelSend: { kind: 'composite', id: 'operation' } };
  holdRequest(request, { status: 'uncertain', id: 'review', channelSend: { id: 'operation' } });
  assert.equal(heldRequest(request, [{ ...row, channelSend: undefined }])?.status, 'uncertain');
  assert.deepEqual(heldRequest(request, [row]), { status: 'completed', item: row });
});
