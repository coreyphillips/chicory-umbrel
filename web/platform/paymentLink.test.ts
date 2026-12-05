import assert from 'node:assert/strict';
import test from 'node:test';
import { consumePaymentFragment } from './paymentLink.ts';

test('consume only an explicit payment fragment and clear it before parsing', () => {
  const calls: string[] = [];
  const read = (hash: string) => consumePaymentFragment(new URL('https://wallet.example/app/?view=1' + hash), path => calls.push(path));
  assert.equal(read('#wallet-workspace'), '');
  assert.equal(calls.length, 0);
  assert.equal(read('#pay=bitcoin%3Aaddress%3Famount%3D0.01'), 'bitcoin:address?amount=0.01');
  assert.equal(read('#pay=lightning%3Ainvoice'), 'lightning:invoice');
  for (const hash of ['#pay=%zz', '#pay=https://another.example', '#pay=bitcoin:', '#pay=bitcoin:' + 'a'.repeat(16384)]) {
    assert.equal(read(hash), '');
  }
  assert.deepEqual(calls, Array(6).fill('/app/?view=1'));
});
