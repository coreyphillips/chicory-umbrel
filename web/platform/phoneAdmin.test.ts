import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { phoneAdmin, phoneWords, phonesPath } from './phoneAdmin.ts';

afterEach(() => mock.restoreAll());

test('the phones of each kind of wallet are asked for where they are kept', async () => {
  assert.equal(phonesPath('w/1', false), '/api/wallets/w%2F1/phones');
  assert.equal(phonesPath('w/1', true), '/api/asset-wallets/w%2F1/phones');
  const fetched = mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, result: { pending: [], devices: [] } }));
  await phoneAdmin(phonesPath('w1', true) + '/invite', 'POST');
  const [path, init] = fetched.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.deepEqual([path, init.method, new Headers(init.headers).get('x-chicory-pairing')], ['/api/asset-wallets/w1/phones/invite', 'POST', '1']);
});

test('beside the code and the consent stands what an asset wallet needs and gives away', () => {
  const { asset, bitcoin } = phoneWords;
  assert.match(asset.scan!, /newest version of Chicory/);
  assert.match(asset.gives!, /pay and switch/);
  assert.match(asset.gives!, /all of this wallet/);
  assert.match(asset.gives!, /until you revoke its access here/);
  assert.match(asset.spend, /pay and switch/);
  assert.match(asset.can, /switch/);
  assert.deepEqual(bitcoin, { spend: 'Allow this phone to send payments', can: 'Can view, receive and send payments' }, 'as it was');
});
