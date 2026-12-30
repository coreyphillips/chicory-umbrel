// The life of an asset wallet in the packaged app: made, stopped and started, its channel opened from a deposit and
// switched to an asset, which is paid and spent, everything taken out again, and removed. The app is killed in the middle
// of each step, and at the end every sat and every unit is accounted for by the chain. A second wallet then loses its
// primary, and ends its channel without it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const manager = new URL(process.env.REGTEST_MANAGER_URL ?? '');
assert.equal(manager.hostname, '127.0.0.1', 'Only the isolated loopback manager is accepted.');
const container = process.env.REGTEST_MANAGER_CONTAINER ?? '';
assert.ok(container, 'Supply the container of the packaged manager.');

const bitcoin = process.env.REGTEST_BITCOIN_CONTAINER ?? '';
assert.ok(bitcoin, 'Supply the container of the chain.');

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).trim();
const inspect = (format: string) => JSON.parse(docker('inspect', '-f', `{{json ${format}}}`, container));
const settings: string[] = inspect('.Config.Env');
assert.ok(settings.some(line => /^REGTEST_FORCE_MS=[1-9]/.test(line)), 'Start the app with REGTEST_FORCE_MS, or this waits an hour for a primary that is gone.');
function rpc(method: string, ...params: unknown[]) {
  const text = docker('exec', bitcoin, 'bitcoin-cli', '-datadir=/data', '-regtest', '-rpcwallet=chicory-test', method, ...params.map(String));
  try { return JSON.parse(text); } catch { return text; }
}
const mine = (blocks = 1) => rpc('-generate', blocks);

const OWNER = { 'Content-Type': 'application/json', 'x-chicory-asset-wallet': '1', 'x-chicory-remove-wallet': '1' };
async function request(method: string, path: string, body?: unknown) {
  // Docker may publish the web port anew when the container starts again.
  manager.port = docker('port', container, '3000').split(':').at(-1)!;
  const response = await fetch(new URL(path, manager), { method, headers: OWNER, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, ...(await response.json()) };
}
async function result(method: string, path: string, body?: unknown) {
  const answer = await request(method, path, body);
  assert.equal(answer.ok, true, `${method} ${path}: ${JSON.stringify(answer.error)}`);
  return answer.result;
}
async function refused(code: string, method: string, path: string, body?: unknown) {
  const { error } = await request(method, path, body);
  assert.equal(error?.code, code, `${method} ${path}`);
}
async function until<T>(label: string, read: () => Promise<T>, okay: (value: T) => boolean, timeout = 120000): Promise<T> {
  let last: unknown;
  for (const start = Date.now(); Date.now() - start < timeout; await new Promise(resolve => setTimeout(resolve, 500))) {
    try { const value = await read(); last = value; if (okay(value)) return value; } catch (error) { last = String(error); }
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
}
const pass = (check: string, details?: unknown) => console.log(`PASS ${check}${details === undefined ? '' : ' ' + JSON.stringify(details)}`);

const config = await until('the manager', () => result('GET', '/api/config'), Boolean, 30000);
assert.equal(config.defaultNetwork, 'regtest');
const wallets = await result('GET', '/api/wallets');
assert.ok(wallets.every((record: any) => record.network === 'regtest'), 'Refuse a manager containing another network.');
const before = await result('GET', '/api/asset-wallets');
assert.deepEqual(before.networks, ['regtest'], 'Build the image with both tarballs in vendor/.');
assert.deepEqual(before.wallets, [], 'Use a manager without an asset wallet.');

const name = 'Regtest asset wallet';
if (!wallets.length) {
  await refused('ORDINARY_WALLET_FIRST', 'POST', '/api/asset-wallets', { network: 'regtest' });
  await result('POST', '/api/wallets', { name: 'Regtest bitcoin wallet', network: 'regtest', onchainOnly: true });
  pass('A fresh app makes its bitcoin wallet first');
}
const [made, second] = await Promise.all([1, 2].map(() => result('POST', '/api/asset-wallets', { network: 'regtest', name })));
let { id } = made.wallet;
let own = '/api/asset-wallets/' + id;
assert.equal(second.wallet.id, id);
assert.equal(made.wallet.phrasePending, true);
const ready = () => until('the wallet to be ready', () => result('GET', own), state => state.ready);
const { module } = await ready();
pass('Two requests made one wallet, and its module runs', module);

const { mnemonic } = await result('POST', own + '/recovery-phrase');
assert.equal(mnemonic.split(' ').length, 12);
assert.equal((await result('POST', own + '/phrase-saved')).phrasePending, false);
const daemon = () => `/wallets/${id}/api`;
const read = async () => Object.fromEntries(await Promise.all(['/info', '/balance', '/channels', '/x/assets/state'].map(async route => [route, await result('GET', daemon() + route)])));
const { nodeId } = (await read())['/info'];
await refused('NOT_FOR_ASSET_WALLETS', 'POST', daemon() + '/stop');
await refused('NOT_FOR_ASSET_WALLETS', 'GET', daemon() + '/transactions');
assert.ok(!(await result('GET', '/api/wallets')).some((record: any) => record.id === id));
pass('Its words, balance, channels and assets can be read, and nothing else');

const stopped = await result('POST', own + '/stop');
assert.deepEqual([stopped.running, stopped.ready, stopped.reason.code], [false, false, 'STOPPED']);
await refused('NOT_READY', 'GET', daemon() + '/balance');
await result('POST', own + '/start');
await ready();
docker('restart', container);
await until('the manager', () => result('GET', '/api/config'), Boolean, 60000);
await ready();
assert.equal((await read())['/info'].nodeId, nodeId);
assert.equal((await result('POST', own + '/recovery-phrase')).mnemonic, mnemonic);
pass('Stopped and started, and started with the app: the same wallet');

// Its primary runs from the same image, on the same chain, and so does somebody else on Lightning, who pays and is paid.
const [network] = Object.keys(inspect('.NetworkSettings.Networks'));
const electrum = Object.fromEntries(settings.filter(line => line.startsWith('DEFAULT_ELECTRUM_')).map(line => line.replace('DEFAULT_', 'BEIGNET_').split('=')));
const [primary, payer] = ['primary', 'payer'].map(name => `${network.replace(/_default$/, '')}-${name}`);
/** Asks a daemon in its own container, which no other one reaches. `find` gives its port and its token there. */
function inside(node: string, find: string, user: string[] = []) {
  return (method: string, route: string, body?: unknown) => {
    const ask = `const [port,token]=${find};fetch('http://127.0.0.1:'+port+'${route}',{method:'${method}',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},` +
      `body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(r=>r.text()).then(t=>console.log(t))`;
    const answer = JSON.parse(docker('exec', ...user, node, 'node', '-e', ask));
    assert.equal(answer.ok, true, `${method} ${route} in ${node}: ${JSON.stringify(answer.error)}`);
    return answer.result;
  };
}
const [ofPrimary, ofPayer] = [primary, payer].map(node => inside(node, "['2112','regtest']"));
/** The wallet's own daemon, as a phone will ask it: this app does not pay and is not paid itself yet. */
const ofWallet = (id: string) => inside(container, `require('fs').readdirSync('/proc').filter(pid=>/^\\d+$/.test(pid)).flatMap(pid=>{try{` +
  `const env=Object.fromEntries(require('fs').readFileSync('/proc/'+pid+'/environ','utf8').split('\\0').map(line=>line.split(/=(.*)/s)));` +
  `return env.BEIGNET_DATA_DIR?.includes('${id}')&&env.BEIGNET_DAEMON_PORT?[[env.BEIGNET_DAEMON_PORT,env.BEIGNET_API_TOKEN]]:[]}catch{return[]}})[0]`, ['-u', '1000:1000']);
function startNode(node: string, module?: string) {
  const env = {
    ...electrum, HOME: '/data', BEIGNET_DATA_DIR: '/data/node', BEIGNET_API_TOKEN: 'regtest', BEIGNET_NETWORK: 'regtest', BEIGNET_DAEMON_HOST: '127.0.0.1',
    BEIGNET_DAEMON_PORT: '2112', BEIGNET_LISTEN_PORT: '9735', BEIGNET_FORWARDING_ENABLED: 'true', ...(module && { BEIGNET_EXTENSIONS: module }),
  };
  const cli = 'node /opt/beignet/node_modules/beignet/dist/cli/cli.js';
  docker('volume', 'create', node);
  docker('create', '--init', '--name', node, '--network', network, '--network-alias', node.split('-').at(-1) + '.test', '-v', node + ':/data', '--entrypoint', 'sh',
    ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]), inspect('.Config.Image'), '-c',
    // The engine loads no module that somebody else could write.
    (module ? `chown 0:0 ${module} && chmod 0644 ${module} && ` : '') +
      `{ [ -d /data/node ] || ${cli} init --network regtest ${module ? '--asset-conversion' : ''} >/dev/null; } && exec ${cli} start`);
  if (module) docker('cp', fileURLToPath(new URL('asset-primary.cjs', import.meta.url)), `${node}:${module}`);
  docker('start', node);
}
const ISSUED = 1000000;
/** Brings coins of these sizes to a node. */
async function fund(node: typeof ofPrimary, amounts: number[], arrived: () => boolean) {
  const { address } = node('POST', '/address/new');
  for (const sats of amounts) rpc('sendtoaddress', address, sats / 1e8);
  mine();
  await until('the coins of a node', async () => { node('POST', '/wallet/refresh'); return arrived(); }, Boolean);
}
async function startPrimary() {
  startNode(primary, '/opt/beignet/assets/primary.js');
  await until('the primary', async () => ofPrimary('GET', '/x/assets/info'), info => info.ready);
  await fund(ofPrimary, [1000000, 1000000, 1000000, 1000000], () => ofPrimary('GET', '/balance').onchain >= 4000000);
  ofPrimary('POST', '/x/assets/issue', { name: 'Regtest dollars', units: String(ISSUED), decimals: 2 });
  mine();
  const [assetId] = await until('its asset', async () => ofPrimary('POST', '/x/assets/issued'), rows => rows.length === 1);
  ofPrimary('POST', '/x/assets/primary/offers', { offers: [{ assetId, spreadPpm: 10000, maxUnitsOut: '300000', maxUnitsIn: '300000', dailyUnits: '900000' }] });
  // What claims a payment of the asset needs a coin of its own, too small for a switch to take it.
  await fund(ofPrimary, Array(6).fill(6000), () => ofPrimary('GET', '/x/assets/primary').coins.spare.ready >= 4);
  return { assetId, uri: ofPrimary('GET', '/info').nodeId + '@primary.test:9735' };
}
async function startPayer(pubkey: string) {
  startNode(payer);
  await until('somebody else', async () => ofPayer('GET', '/info'), Boolean);
  await fund(ofPayer, [1000000], () => ofPayer('GET', '/balance').onchain >= 1000000);
  ofPayer('POST', '/peer/connect', { pubkey, host: 'primary.test', port: 9735 });
  ofPayer('POST', '/channel/open', { pubkey, amountSats: 900000 });
  await until('the channel of somebody else', async () => { mine(); return ofPayer('GET', '/channels'); }, ([channel]) => channel?.state === 'NORMAL');
  ofPayer('POST', '/keysend', { pubkey, amountSats: 400000 });
}

const coins = () => result('GET', own + '/coins');
const lines = () => { const { stdout, stderr } = spawnSync('docker', ['logs', container], { encoding: 'utf8', maxBuffer: 1 << 28 }); return (stdout + stderr).split('\n'); };
/** Ends the app as a power cut does, as soon as this is so, and starts it again. */
async function killOnce(what: string, isSo: () => Promise<unknown>, act: () => unknown) {
  await act();
  await until(what, isSo, Boolean, 300000);
  docker('kill', container);
  docker('start', container);
  await ready();
}
/** The same as soon as the app says that it does this. */
function killAt(line: string, act: () => unknown) {
  const count = () => lines().filter(each => each.includes(line)).length;
  const before = count();
  return killOnce(`"${line}" in the log`, async () => count() > before, act);
}
/** What the wallet owns, once the server says that it is so. */
const settled = (what: string, okay: (page: any) => unknown) => until(what, coins, page => !!okay(page), 240000);
const blocks = async (count: number) => {
  for (let i = 0; i < count; i++) { mine(); await new Promise(resolve => setTimeout(resolve, 1000)); }
};
/**
 * What became of a deposit until the wallet's last transaction: every fee on the way, and what others got, less the
 * coins that they added to a switch.
 */
function between(deposit: string, last: string) {
  const mineOf = rpc('getrawtransaction', deposit, 2).vout.find(({ scriptPubKey }: any) => scriptPubKey.address === address).n;
  const all = new Map<string, any>();
  const seen = new Map<string, boolean>();
  /** Whether this input holds some of the deposit. */
  const comes = ({ txid, vout, coinbase }: any): boolean => {
    if (coinbase) return false;
    if (txid === deposit) return vout === mineOf;
    if (!seen.has(txid)) {
      const tx = rpc('getrawtransaction', txid, 2);
      const from = tx.vin.map(comes);
      seen.set(txid, from.some(Boolean));
      if (from.some(Boolean)) all.set(txid, { ...tx, added: tx.vin.filter((_: any, i: number) => !from[i]) });
    }
    return seen.get(txid)!;
  };
  comes({ txid: last });
  const txs = [...all.values()];
  const spent = new Set(txs.flatMap(({ vin }) => vin.map((input: any) => input.txid + ':' + input.vout)));
  const left = txs.filter(({ txid }) => txid !== last).flatMap(({ txid, vout }) => vout.filter(({ n }: any) => !spent.has(txid + ':' + n)));
  const sats = (amounts: number[]) => amounts.reduce((sum, amount) => sum + Math.round(amount * 1e8), 0);
  return {
    fees: Object.fromEntries(txs.map(({ txid, fee }) => [txid, sats([fee])])), feeSats: sats(txs.map(({ fee }) => fee)),
    toOthersSats: sats(left.map(({ value }) => value)) - sats(txs.flatMap(({ added }) => added.map(({ prevout }: any) => prevout.value))),
  };
}

/** A payment moves parts of a sat. The wallet names whole ones, and a switch and a closing each leave only those. */
const same = (sats: number, others: number) => Math.abs(sats - others) <= 2;

let address: string;
let assetId: string;
let uri: string;
/** The wallet's own answer to one press of the page. */
const press = (route: string, body?: unknown) => result('POST', own + route, body);
const row = () => result('GET', daemon() + '/channels').then(rows => rows.find(({ state }: any) => !['CLOSED', 'FORCE_CLOSED'].includes(state)));
const open = (page: any) => page.channel?.step === 'open' && !page.channel.reserve && page.channel.theirsSats > 0;
async function meetPrimary() {
  assert.equal((await result('PATCH', own, { primary: uri })).primary, uri);
  await until('the primary to be connected', () => result('GET', own), state => state.module?.primary?.converts);
  return settled('its first look at the chain', () => true);
}
/** Every unit that was issued is in the wallet or with the primary, whose own may still be on their way to it. */
function unitsHold(inWallet: number) {
  return until('every unit', async () => {
    mine();
    const [{ units }] = ofPrimary('GET', '/x/assets/primary').assets;
    return Number(units.inChannels) + Number(units.coming) + Number(units.onChain);
  }, units => units === ISSUED - inWallet);
}
/** From bitcoin into the asset: the offer first, then one press. */
async function intoAsset(begin: (start: () => Promise<unknown>) => Promise<unknown> = start => start()): Promise<any> {
  const { channel: before } = await settled('an offer', page => open(page) && page.offers.some((offer: any) => offer.assetId === assetId));
  const { switching: offer } = await press('/switch', { to: assetId });
  assert.deepEqual([offer.status, offer.unit.assetId, offer.gives.sats + offer.keepsSats], ['offer', assetId, before.oursSats]);
  await begin(() => press('/switch/confirm', { id: offer.id }));
  const { switching } = await settled('the switch', ({ channel, switching }) => switching?.status === 'over' ||
    (channel?.step === 'switching' && switching.phase === 'confirming'));
  // One that was cut before both sides had signed it can come to nothing. The page says so, and the owner asks again.
  if (switching.status === 'over') {
    pass('The switch came to nothing, and says so', { code: switching.code });
    return intoAsset();
  }
  await refused('SWITCHING', 'POST', own + '/switch', { to: assetId });
  await blocks(3);
  const { channel } = await settled('the asset', page => open(page) && page.channel.asset);
  assert.deepEqual([channel.asset.units, channel.oursSats], [offer.gets.units, offer.keepsSats]);
  return { ...offer, reserveSats: before.theirsSats };
}
/**
 * Whether the primary has of a deposit what the page said: its reserve, what payments moved, and what it gained by both
 * switches, less their fees, which it paid. Both sides offer a closing that they pay for themselves, and either can be
 * the one in the block. Answers the transactions before the first switch.
 */
function primaryHas({ fees, toOthersSats }: ReturnType<typeof between>, last: string, gainedSats: number): string[] {
  const [closed, back, there, ...first] = Object.keys(fees).filter(txid => txid !== last).map(txid => rpc('getrawtransaction', txid, 2))
    .sort((a: any, b: any) => a.confirmations - b.confirmations).map(({ txid }: any) => txid);
  const has = gainedSats - fees[there] - fees[back];
  assert.ok([has, has - fees[closed]].some(sats => same(sats, toOthersSats)), `the primary has ${toOthersSats}, and not ${has}`);
  return first;
}
/** Pays what somebody else asks for, and answers how many units left. */
async function pay(bill: object, amount: object = {}): Promise<number> {
  const { bolt11 } = ofPayer('POST', '/invoice/create', { description: 'for the asset wallet', ...bill });
  const { quoteId, totalUnits, paymentHash } = ofWallet(id)('POST', '/x/assets/send/quote', { request: bolt11, ...amount });
  ofWallet(id)('POST', '/x/assets/send', { quoteId, maxUnits: totalUnits });
  const { totalUnits: left } = await until('a payment', async () => ofWallet(id)('GET', '/x/assets/send?paymentHash=' + paymentHash), ({ phase }) => phase === 'paid');
  return Number(left);
}
const holdsUnits = (units: number) => settled(`${units} units`, page => open(page) && page.channel.asset?.units === String(units));

try {
  ({ assetId, uri } = await startPrimary());
  await startPayer(uri.split('@')[0]);
  let page = await meetPrimary();
  assert.deepEqual([page.confirmedSats, page.channel, page.opening], [0, null, null]);
  pass('Its primary can switch, and the wallet waits for a deposit', { min: page.minSats, max: page.maxSats });

  // The deposit becomes a channel by itself, once, though the app dies while it opens it.
  const DEPOSIT = 300000;
  ({ address } = await press('/deposit-address'));
  const deposited = rpc('sendtoaddress', address, DEPOSIT / 1e8);
  const { opening: plan } = await settled('the deposit', ({ opening }) => opening?.waits === 'BLOCK');
  pass('Beforehand it says what the deposit becomes', plan);
  await killOnce('the opening', async () => (await row())?.state === 'AWAITING_FUNDING_CONFIRMED', () => mine());
  page = await settled('the channel', ({ channel }) => channel?.step === 'confirming');
  assert.equal(page.channel.sizeSats, plan.amountSats);
  const { fundingTxid } = await row();
  await killAt('paying the primary its reserve', () => blocks(3));
  // One that was written down and had not left yet is ended by the engine, at the first block after ten minutes. Then comes the next.
  let minedAt = Date.now();
  page = await until('the reserve', async () => {
    if (Date.now() - minedAt > 20000) { minedAt = Date.now(); mine(); }
    return coins();
  }, open, 900000);
  const reserveSats = page.channel.theirsSats;
  assert.equal(reserveSats, plan.reserveSats);
  assert.equal(ofPrimary('GET', '/payments?direction=INCOMING').filter(({ amountSats }: any) => amountSats < 10000).length, 1);
  pass('Killed while it opened and while it paid the reserve: one channel, one payment', { channel: page.channel, beside: page.confirmedSats });

  // What comes later is not the channel's, and goes back.
  const LATER = 50000;
  const back = rpc('getnewaddress');
  rpc('sendtoaddress', address, LATER / 1e8);
  mine();
  await settled('a later deposit', ({ freeSats }) => freeSats === LATER);
  const { sending: later } = await press('/sending', { address: back });
  assert.equal(later.amountSats + later.feeSats, LATER);
  await press('/sending/confirm', { requestId: later.requestId });
  await refused('WALLET_HAS_CHANNELS', 'DELETE', '/api/wallets/' + id, { name });
  mine();
  await settled('its confirmation', ({ sending, freeSats }) => sending?.status === 'confirmed' && freeSats === 0);
  assert.equal(Math.round(rpc('getreceivedbyaddress', back) * 1e8), later.amountSats);
  pass('A later deposit was sent back beside the channel', { arrived: later.amountSats });

  // Into the asset, though the app dies as it begins. Then it is paid, and pays.
  const offer = await intoAsset(start => killAt('starting a switch', start));
  const bought = Number(offer.gets.units);
  await unitsHold(bought);
  pass('Killed as the switch began: one switch, at the figures of the offer', { gave: offer.gives.sats, got: bought, fee: offer.feeSats });
  const PAID = 1000;
  const { quoteId } = ofWallet(id)('POST', '/x/assets/receive/quote', { assetId, amountUnits: String(PAID) });
  ofPayer('POST', '/invoice/pay', { bolt11: ofWallet(id)('POST', '/x/assets/receive', { quoteId, description: 'for a check' }).bolt11 });
  await holdsUnits(bought + PAID);
  const spent = await pay({ amountSats: 5000 });
  const held = bought + PAID - spent;
  const { channel: full } = await holdsUnits(held);
  await unitsHold(held);
  pass('It was paid and paid in the asset', { was: bought, came: PAID, left: spent, holds: held });

  // Out: one press, then the primary is away for a while. The app dies in the middle of the switch back, while it closes and while it sends.
  const to = rpc('getnewaddress');
  const { leaving: review } = await press('/leaving', { address: to });
  assert.ok(review.assetSats > 0);
  assert.equal(review.heldSats - review.openSats - review.closeSats - review.sendSats, review.aboutSats);
  docker('stop', primary);
  await settled('the primary to be missed', ({ channel }) => channel.step === 'waiting');
  await press('/leaving/confirm', { requestId: review.requestId, leastSats: review.leastSats });
  await settled('the wait for the primary', ({ leaving }) => leaving.waits === 'PRIMARY');
  await killAt('starting a switch', () => docker('start', primary));
  let turned: any;
  await killOnce('the way back', async () => (turned = (await coins()).switching)?.phase === 'confirming', () => {});
  await killAt('closing the channel', () => blocks(3));
  page = await settled('the close', ({ channel }) => channel?.step === 'closed');
  assert.ok(same(page.channel.oursSats - full.oursSats, turned.gets.sats), 'the switch back gave something else than it said');
  await killAt('sending all coins', () => mine());
  const { sending: sent } = await settled('the last transaction', ({ leaving, sending }) => leaving?.waits === 'SENT' && sending?.status === 'sent');
  mine();
  page = await settled('the end', ({ leaving, sending }) => !leaving && sending?.status === 'confirmed');
  assert.deepEqual([page.confirmedSats, page.arrivingSats, page.channel, page.opening.waits, page.onChain], [0, 0, null, 'ENDED', []]);
  const arrived = Math.round(rpc('getreceivedbyaddress', to) * 1e8);
  assert.equal(arrived, sent.amountSats);
  assert.ok(arrived >= review.leastSats, 'less arrived than was agreed to');
  await unitsHold(0);
  const whole = between(deposited, sent.txid);
  const { feeSats, toOthersSats } = whole;
  const moved = offer.keepsSats - full.oursSats;
  assert.deepEqual(primaryHas(whole, sent.txid, offer.reserveSats + moved + offer.gives.sats - turned.gets.sats), [fundingTxid],
    'the opening, two switches, the close and the last transaction, each once');
  assert.equal(arrived + toOthersSats + feeSats, DEPOSIT, 'some sats are missing');
  pass('Killed in the switch back, while it closed and while it sent: everything arrived once, and every sat and unit is accounted for',
    { deposited: DEPOSIT, expected: review.aboutSats, agreedLeast: review.leastSats, arrived, toPrimary: toOthersSats, moved, fees: feeSats });

  // Money that comes now stays on the chain, until somebody asks for another channel. This one the primary ends alone.
  const SECOND = 200000;
  const another = rpc('sendtoaddress', address, SECOND / 1e8);
  mine();
  await settled('a second deposit', ({ confirmedSats }) => confirmedSats === SECOND);
  await blocks(2);
  assert.deepEqual([(await coins()).channel, (await coins()).opening.waits], [null, 'ENDED']);
  await press('/channel');
  await settled('another channel', ({ channel }) => channel?.step === 'confirming');
  await blocks(3);
  const { channel: other } = await settled('its reserve', open);
  const { channelId } = await row();
  const last = rpc('getnewaddress');
  const { leaving: again } = await press('/leaving', { address: last });
  ofPrimary('POST', '/channel/forceclose', { channelId });
  await press('/leaving/confirm', { requestId: again.requestId, leastSats: again.leastSats });
  await settled('the end by the primary', ({ channel }) => channel?.step === 'forced');
  await refused('CHANNEL_CLOSING', 'DELETE', '/api/wallets/' + id, { name });
  // That costs more than an ending together, so nothing is sent before somebody agrees to less.
  const mined = async () => { mine(); return coins(); };
  const { leaving: less } = await until('its money to be back', mined, ({ leaving }) => leaving.waits === 'LESS', 240000);
  assert.equal(less.why, 'FORCED');
  assert.ok(less.now.aboutSats < again.leastSats);
  await press('/leaving/confirm', { requestId: less.requestId, leastSats: less.now.leastSats });
  const { sending: end } = await until('the last transaction of all', mined, ({ leaving, sending }) => !leaving && sending?.address === last);
  assert.equal(Math.round(rpc('getreceivedbyaddress', last) * 1e8), end.amountSats);
  assert.ok(end.amountSats >= less.now.leastSats);
  const way = between(another, end.txid);
  // Two small outputs of the ending stay on the chain, where nobody needs them.
  assert.equal(way.toOthersSats, other.theirsSats + 2 * 330);
  assert.equal(end.amountSats + way.toOthersSats + way.feeSats, SECOND, 'some sats are missing');
  pass('Ended by the primary alone while the money was on its way out: it came home and arrived',
    { deposited: SECOND, agreedFirst: again.leastSats, agreedThen: less.now.leastSats, arrived: end.amountSats, left: way.toOthersSats, fees: Object.values(way.fees) });

  // The third holds nothing of the asset any more when its owner wants out, so the bitcoin in it pays for the way back.
  const third = rpc('sendtoaddress', address, DEPOSIT / 1e8);
  mine();
  await settled('a third deposit', ({ confirmedSats }) => confirmedSats === DEPOSIT);
  await press('/channel');
  await settled('a third channel', ({ channel }) => channel?.step === 'confirming');
  await blocks(3);
  const more = await intoAsset();
  const all = Number(more.gets.units);
  // Each payment costs one unit more.
  const most = await pay({}, { amountUnits: '15000' });
  assert.equal(await pay({}, { amountUnits: String(all - most - 1) }), all - most);
  const { channel: empty } = await holdsUnits(0);
  await unitsHold(0);
  const rest = rpc('getnewaddress');
  const { leaving: short } = await press('/leaving', { address: rest });
  assert.deepEqual([short.assetSats, short.aboutSats], [-short.switchSats, short.heldSats - short.closeSats - short.sendSats]);
  await press('/leaving/confirm', { requestId: short.requestId, leastSats: short.leastSats });
  await settled('the way back without units', ({ switching }) => switching?.phase === 'confirming');
  const { sending: sentRest } = await until('the end of the third', mined, ({ leaving, sending }) => !leaving && sending?.address === rest, 300000);
  assert.equal(Math.round(rpc('getreceivedbyaddress', rest) * 1e8), sentRest.amountSats);
  assert.ok(sentRest.amountSats >= short.leastSats, 'less arrived than was agreed to');
  const ways = between(third, sentRest.txid);
  primaryHas(ways, sentRest.txid, more.reserveSats + more.keepsSats - empty.oursSats + more.gives.sats + short.switchSats);
  assert.equal(sentRest.amountSats + ways.toOthersSats + ways.feeSats, DEPOSIT, 'some sats are missing');
  pass('With all of the asset spent, the bitcoin beside it paid for the switch back and arrived',
    { spent: all, expected: short.aboutSats, agreedLeast: short.leastSats, arrived: sentRest.amountSats, switchBack: short.switchSats, toPrimary: ways.toOthersSats });

  await refused('NAME_MISMATCH', 'DELETE', '/api/wallets/' + id, {});
  await blocks(6);
  await until('the end of its channels to be settled', () => request('POST', own + '/stop'), answer => answer.ok);
  await press('/start');
  await ready();
  mine(100);
  await until('its removal', () => request('DELETE', '/api/wallets/' + id, { name }), answer => answer.ok);
  await refused('NOT_FOUND', 'GET', own);
  assert.deepEqual((await result('GET', '/api/asset-wallets')).wallets, []);
  assert.ok(lines().some(line => line.includes('recovery phrase shown')));
  assert.ok(!lines().join('\n').includes(mnemonic));
  pass('It can stop six blocks after its last channel, and be removed long after that. Its words are not in the log');

  // Another wallet holds the asset when its primary goes and does not come back.
  ({ id } = (await result('POST', '/api/asset-wallets', { network: 'regtest', name })).wallet);
  own = '/api/asset-wallets/' + id;
  await ready();
  await press('/recovery-phrase');
  await press('/phrase-saved');
  await meetPrimary();
  ({ address } = await press('/deposit-address'));
  rpc('sendtoaddress', address, DEPOSIT / 1e8);
  await killOnce('the opening', async () => (await row())?.state === 'AWAITING_FUNDING_CONFIRMED', () => mine());
  await blocks(3);
  const units = Number((await intoAsset()).gets.units);
  docker('stop', primary);
  await settled('the primary to be missed', ({ channel }) => channel.step === 'waiting');
  const home = rpc('getnewaddress');
  const { leaving: blind } = await press('/leaving', { address: home });
  assert.deepEqual([blind.heldSats, blind.leastSats], [null, null], 'without the primary nobody knows what the asset gives');
  await press('/leaving/confirm', { requestId: blind.requestId, leastSats: null });
  const { leaving: { force } } = await settled('the last way out', ({ leaving }) => leaving.force);
  assert.deepEqual([force.why, force.units], ['HOLDS', true]);
  const pressed: number[] = [];
  const endAlone = ({ leastSats }: { leastSats: number }) => {
    pressed.push(leastSats);
    return press('/leaving/force', { requestId: blind.requestId, leastSats }).catch(() => {});
  };
  await killAt('ending the channel without its primary', () => endAlone(force));
  // Killed before the engine heard of it, nothing has happened: the page offers it again, and nothing counts of what was pressed for.
  const { leaving: { leastSats: kept } } = await until('the end alone', async () => {
    const now = await coins();
    if (now.leaving.force) {
      assert.equal(now.leaving.leastSats, null, 'an end that never came leaves its amount behind');
      await endAlone(now.leaving.force);
    }
    return now;
  }, ({ channel, leaving }) => channel?.step === 'forced' && leaving.waits === 'FORCED', 240000);
  // Killed after that and before the amount was written down, the page asks for it once more. Otherwise it goes on by itself.
  if (kept === null) {
    const { leaving: asks } = await until('the question for the amount', mined, ({ leaving }) => leaving.waits === 'LESS', 600000);
    assert.deepEqual([asks.why, asks.now.aboutSats >= pressed.at(-1)!], ['FIRST', true]);
    await press('/leaving/confirm', { requestId: blind.requestId, leastSats: asks.now.leastSats });
  } else assert.equal(kept, pressed.at(-1));
  const { sending: beside } = await until('the bitcoin beside it to be sent', mined, ({ leaving, sending }) => {
    assert.notEqual(leaving?.waits, 'LESS', 'it asks for an amount that it has');
    return !leaving && sending?.status === 'confirmed';
  }, 600000);
  assert.equal(Math.round(rpc('getreceivedbyaddress', home) * 1e8), beside.amountSats);
  assert.ok(beside.amountSats >= pressed.at(-1)!, 'less arrived than was agreed to');
  page = await coins();
  assert.deepEqual([page.confirmedSats, page.channel, page.onChain.map((unit: any) => [unit.assetId, unit.units])], [0, null, [[assetId, String(units)]]]);
  mine(100);
  await until('a wallet that keeps the asset', () => request('DELETE', '/api/wallets/' + id, { name }), ({ error }) => error?.code === 'WALLET_HAS_ASSETS');
  docker('start', primary);
  await until('the primary', async () => ofPrimary('GET', '/x/assets/info'), info => info.ready);
  await unitsHold(units);
  pass('Without its primary it ended the channel itself: the asset lies on the chain, and the bitcoin beside it arrived',
    { units, agreedLeast: pressed, arrived: beside.amountSats, askedAgain: kept === null });
} finally {
  for (const node of [primary, payer]) {
    if (process.exitCode || process.env.REGTEST_KEEP_LOGS) console.log(spawnSync('docker', ['logs', '--tail', '40', node], { encoding: 'utf8' }).stdout);
    spawnSync('docker', ['rm', '-f', node]);
    spawnSync('docker', ['volume', 'rm', node]);
  }
}
