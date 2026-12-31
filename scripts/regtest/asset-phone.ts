// A phone paired with the asset wallet of the packaged app. Over iroh it sees the wallet, switches it to an asset, is
// paid and pays in it, and switches it back, though the app is killed right after it said that this has begun. A phone
// with an earlier Chicory gets nothing of that wallet, and is used with the bitcoin wallet beside it as before.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { parseControllerInvitation } from '../../server/fixtures/released-phone/controllerInvitation.ts';
import { controllerStatus, controllerWallet } from '../../server/fixtures/released-phone/controllerWallet.ts';
import { container, docker, mine, ofPayer, ofWallet, pass, request, result, rpc, settings, startPayer, startPrimary, stopNodes, until } from './asset-nodes.ts';

assert.ok(settings.includes('CHICORY_CONTROL_LOCAL_ONLY=1'), 'Start the app with CHICORY_CONTROL_LOCAL_ONLY=1, so that nobody outside of its container reaches it as a phone.');
assert.equal((await until('the manager', () => result('GET', '/api/config'), Boolean, 30000)).defaultNetwork, 'regtest');
assert.deepEqual(await result('GET', '/api/wallets'), [], 'Use a manager without wallets.');

type Packet = { ok: boolean; result?: any; error?: { code: string; message: string } };
/** One request from an endpoint of its own, in the app's container. */
async function ask() {
  const { Endpoint, EndpointAddr, EndpointId, RelayMode } = require('./server/node_modules/@number0/iroh/index.js');
  const { key, host, addresses, payload } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  const builder = Endpoint.builder();
  builder.applyMinimal();
  builder.relayMode(RelayMode.disabled());
  builder.bindAddr('127.0.0.1:0');
  builder.secretKey(Array.from(Buffer.from(key, 'hex')));
  const endpoint = await builder.bind();
  try {
    const at = new EndpointAddr(EndpointId.fromBytes(Array.from(Buffer.from(host, 'hex'))), null, addresses);
    const connection = await endpoint.connect(at, Array.from(Buffer.from('chicory/wallet-control/1')));
    const stream = await connection.openBi();
    const body = Buffer.from(JSON.stringify(payload));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    await stream.send.writeAll(Array.from(Buffer.concat([size, body])));
    await stream.send.finish();
    const length = Buffer.from(await stream.recv.readExact(4)).readUInt32BE();
    process.stdout.write(Buffer.from(await stream.recv.readExact(length)));
    connection.close(0n, []);
  } finally { await endpoint.close(); }
}
/** Keeps its key as a phone does, and makes a new endpoint for every request. */
function device() {
  const key = crypto.randomBytes(32).toString('hex');
  return (uri: string, payload: object): Packet => {
    const code = new URL(uri).searchParams;
    return JSON.parse(execFileSync('docker', ['exec', '-i', container, 'node', '-e', `(${ask})()`], {
      input: JSON.stringify({ key, host: code.get('host'), addresses: code.getAll('addr').filter(at => at.startsWith('127.')), payload: { walletId: code.get('wallet'), network: code.get('network'), ...payload } }),
      encoding: 'utf8', timeout: 150000,
    }));
  };
}
/** The owner compares the digits on the page and lets the phone in. */
async function approve(phones: string, code: string, spend: boolean) {
  const { pending: [{ deviceId, code: shown }] } = await result('GET', phones);
  assert.equal(shown, code);
  await result('POST', phones + '/approve', { deviceId, code, spend });
  return deviceId;
}
const UPDATE = { code: 'UPDATE_REQUIRED', message: 'Update Chicory on this phone to use this wallet.' };

try {
  const { assetId, uri: primaryUri } = await startPrimary();
  await startPayer(primaryUri.split('@')[0]);
  const { record: ordinary } = await result('POST', '/api/wallets', { name: 'Regtest bitcoin wallet', network: 'regtest', lfbw: { enabled: true, primaryUri, trusted: true, initialChannelSats: 0 } });
  const { wallet: { id } } = await result('POST', '/api/asset-wallets', { network: 'regtest', name: 'Regtest asset wallet' });
  const own = '/api/asset-wallets/' + id;
  const ready = () => until('the wallet to be ready', () => result('GET', own), state => state.ready);
  const press = (route: string, body?: unknown) => result('POST', own + route, body);
  const mined = async () => { mine(); return result('GET', own + '/coins'); };
  await ready();
  assert.equal((await request('POST', own + '/phones/invite')).error.message, 'Write down the recovery phrase of this wallet before you pair a phone.');
  await press('/recovery-phrase');
  await press('/phrase-saved');
  await result('PATCH', own, { primary: primaryUri });
  await until('the primary to be connected', () => result('GET', own), state => state.module?.primary?.converts);
  await until('its first look at the chain', () => result('GET', own + '/coins'), Boolean);
  const { address } = await press('/deposit-address');
  rpc('sendtoaddress', address, 0.003);
  await until('its channel', mined, ({ channel }) => channel?.step === 'open' && !channel.reserve && channel.theirsSats > 0, 300000);
  pass('An asset wallet has a channel in bitcoin, and no phone before its words are written down');

  let { uri: code } = await press('/phones/invite');
  let seen = '';
  try { parseControllerInvitation(code); } catch (error) { seen = (error as Error).message; }
  assert.equal(seen, 'Scan the pairing QR shown in Chicory on Umbrel.');
  const older = device();
  const invite = new URL(code).searchParams.get('invite');
  assert.deepEqual(older(code, { op: 'claim', invite, label: 'An older phone' }).error, UPDATE);
  const newer = device();
  const phone = (payload: object) => newer(code, { units: 1, ...payload });
  const asks = (action: string, ...args: unknown[]) => phone({ op: 'wallet', action, args });
  const does = (action: string, ...args: unknown[]) => {
    const answer = asks(action, ...args);
    assert.equal(answer.ok, true, `${action}: ${JSON.stringify(answer.error)}`);
    return answer.result;
  };
  const claimed = phone({ op: 'claim', invite, label: 'A phone' }).result;
  assert.equal(asks('snapshot').error?.code, 'DEVICE_NOT_PAIRED');
  const deviceId = await approve(own + '/phones', claimed.code, true);
  assert.deepEqual(phone({ op: 'status' }).result.permissions, { spend: true });
  for (const payload of [{ op: 'status' }, { op: 'wallet', action: 'snapshot', args: [] }]) assert.deepEqual(newer(code, payload).error, UPDATE, 'the same phone with its earlier app');
  pass('Paired by its code and six digits. The released app does not take the code, and is refused if it asks', { itSays: [seen, UPDATE.message] });

  const inBitcoin = does('snapshot');
  assert.deepEqual([inBitcoin.wallet.id, inBitcoin.wallet.assets, inBitcoin.unit, inBitcoin.primary.connected], [id, true, null, true]);
  assert.deepEqual(does('listAssets').map((unit: any) => [unit.assetId, unit.name, unit.decimals]), [[assetId, 'Regtest dollars', 2]]);
  const { oursSats } = (await result('GET', own + '/coins')).channel;

  /** Sends the same press again and again, as a phone does that does not know what came of it, until the switch is done. */
  const switched = (review: any) => until('the switch from the phone', async () => { mine(); return does('convert', review); }, turn => {
    assert.equal(turn.id, review.id);
    assert.notEqual(turn.phase, 'returned', JSON.stringify(turn));
    return turn.phase === 'done';
  }, 300000);
  const there = does('quoteConversion', { to: assetId });
  assert.equal(there.gives.sats + there.keepsSats, oursSats);
  const began = does('convert', there);
  assert.deepEqual([began.id, began.gives.sats], [there.id, there.gives.sats]);
  assert.equal((await result('GET', own + '/coins')).switching.status, 'agreed', 'the page shows the same one');
  assert.equal(asks('prepareSend', { request: ofPayer('POST', '/invoice/create', { amountSats: 1000, description: 'for a phone' }).bolt11 }).error?.code, 'SWITCH_IN_PROGRESS');
  await switched(there);
  const bought = Number(there.getsAbout.units);
  const units = () => Number(does('snapshot').assetBalance.totalUnits);
  await until('the asset on the phone', async () => units(), held => held === bought);
  const { unit } = does('snapshot');
  assert.deepEqual([unit.assetId, unit.name, unit.decimals], [assetId, 'Regtest dollars', 2]);
  pass('Switched from the phone: the page followed the same switch, and the phone shows units', { gave: there.gives.sats, got: bought, fee: there.feeSats });

  // It is paid, and pays. A press that comes again is no other payment, and neither is a second review of the same invoice.
  const PAID = 1000;
  const bill = does('receive', does('quoteReceive', { amountUnits: String(PAID), description: 'for a phone' }));
  assert.deepEqual([bill.units, bill.unit.assetId], [String(PAID), assetId]);
  ofPayer('POST', '/invoice/pay', { bolt11: bill.bolt11 });
  const came = await until('the units that were asked for', async () => does('getReceiveStatus', bill), ({ phase }) => phase === 'completed');
  assert.equal(came.asset.units, String(PAID));
  await until('them on the phone', async () => units(), held => held === bought + PAID);
  const paidOf = (hash: string) => ofPayer('GET', '/payments?direction=INCOMING').filter(({ paymentHash, status }: any) => paymentHash === hash && status === 'COMPLETED').length;
  async function pays(amountSats: number) {
    const { bolt11, paymentHash } = ofPayer('POST', '/invoice/create', { amountSats, description: 'from a phone' });
    const review = does('prepareSend', { request: bolt11 });
    const paid = await until('the payment', async () => does('send', review), ({ status }) => status === 'completed');
    asks('send', review);
    const again = asks('prepareSend', { request: bolt11 });
    assert.ok(['ALREADY_PAID', 'ALREADY_SUBMITTED'].includes(again.error?.code ?? ''), JSON.stringify(again));
    assert.equal(paidOf(paymentHash), 1);
    return paid;
  }
  const { asset: out } = await pays(5000);
  const left = Number(out.units) + Number(out.feeUnits);
  const held = bought + PAID - left;
  await until('what the phone has then', async () => units(), has => has === held);
  const { activity } = does('snapshot');
  assert.deepEqual(activity.filter((row: any) => row.asset).map((row: any) => row.kind).sort(), ['received', 'sent']);
  pass('It was paid and paid in units, each once', { was: bought, came: PAID, left, holds: held });

  // Back. The app is killed as soon as it has answered, and the phone, which cannot know, presses again.
  const back = does('quoteConversion', { to: null });
  does('convert', back);
  docker('kill', container);
  docker('start', container);
  await ready();
  // The phone finds the listener by its key. Here there is nobody to tell the new port but a new code.
  ({ uri: code } = await press('/phones/invite'));
  await switched(back);
  await until('bitcoin on the phone', async () => does('snapshot'), ({ unit, conversion }) => unit === null && !conversion);
  const { rows } = ofWallet(id)('GET', '/x/assets/history');
  assert.deepEqual(rows.filter(({ kind }: any) => kind === 'switch').map((row: any) => row.id).sort(), [there.id, back.id].sort(), 'two switches in all');
  const spent = await pays(3000);
  assert.deepEqual([spent.amountSats, spent.asset], [3000, undefined]);
  pass('Killed right after its answer, the app went on with the one switch back, and the phone paid in bitcoin', { gave: held, got: back.getsAbout.sats, fee: back.feeSats });

  // An earlier app is a phone of the bitcoin wallet beside it, as before.
  await until('the bitcoin wallet', () => result('GET', '/api/wallets/' + ordinary.id), record => record.healthy && record.nodeId);
  const phones = `/api/wallets/${ordinary.id}/phones`;
  const { uri: plain } = await result('POST', phones + '/invite');
  const profile: any = parseControllerInvitation(plain);
  const transport: any = { request: async (payload: object) => {
    const { ok, result: answer, error } = older(plain, payload);
    if (!ok) throw Object.assign(new Error(error!.message), { code: error!.code });
    return answer;
  } };
  const { code: digits } = await transport.request({ op: 'claim', walletId: profile.walletId, network: profile.network, invite: profile.invite, label: 'An older phone' });
  await approve(phones, digits, false);
  assert.deepEqual((await controllerStatus(profile, transport)).permissions, { spend: false });
  const usual = controllerWallet(profile, transport, () => true);
  assert.equal((await usual.snapshot()).wallet.id, ordinary.id);
  await assert.rejects(usual.prepareSend({ request: ofPayer('POST', '/invoice/create', { amountSats: 1000, description: 'for a phone' }).bolt11 }), { code: 'SPEND_DISABLED' });
  pass('The released app is paired with the bitcoin wallet, and reads it, as before');

  // The owner takes the money out, and then the phone off the list.
  const { leaving } = await press('/leaving', { address: rpc('getnewaddress') });
  await press('/leaving/confirm', { requestId: leaving.requestId, leastSats: leaving.leastSats });
  const words = [['quoteConversion', { to: assetId }], ['quoteReceive', { amountSats: 1000 }], ['prepareSend', { request: ofPayer('POST', '/invoice/create', { amountSats: 1000, description: 'for a phone' }).bolt11 }]].map(([action, input]) => asks(action as string, input).error);
  assert.deepEqual(new Set(words.map(error => error?.code)), new Set(['ALREADY_LEAVING']));
  // The new start fell between a payment in units and its next block. Beignet 0.47.14 keeps the coin beside the channel for ten minutes then, and a later one does not.
  let keptSats = 0;
  const { confirmedSats: stays } = await until('the money to arrive', async () => {
    const page = await mined();
    if (page.leaving?.waits === 'KEPT') ({ keptSats } = page.leaving);
    return page;
  }, ({ leaving, sending }) => !leaving && sending?.status === 'confirmed', 1200000);
  const last = does('snapshot');
  assert.ok([0, 25000].includes(keptSats), `it kept ${keptSats} sats`);
  assert.deepEqual([stays, last.balance.totalSats], [0, 0]);
  assert.deepEqual(last.activity.filter((row: any) => row.kind === 'received' && !row.asset).map((row: any) => row.amountSats), [300000], 'the deposit alone was a payment that came');
  await result('DELETE', `${own}/phones/${deviceId}`, {});
  assert.equal(asks('snapshot').error?.code, 'DEVICE_NOT_PAIRED');
  pass('While the money was taken out the phone could do nothing, and said why. Taken off the list, it reads nothing', { itSays: words[0]!.message, waitedFor: keptSats, stays });
} catch (error) {
  process.exitCode = 1;
  throw error;
} finally { stopNodes(); }
