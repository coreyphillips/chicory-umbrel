// The life of an asset wallet in the packaged app: made, stopped and started, its channel opened from a deposit,
// everything taken out again, and removed. The app is killed in the middle of each step, and at the end every sat
// is accounted for by the chain.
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
const own = '/api/asset-wallets/' + made.wallet.id;
assert.equal(second.wallet.id, made.wallet.id);
assert.equal(made.wallet.phrasePending, true);
const ready = () => until('the wallet to be ready', () => result('GET', own), state => state.ready);
const { module } = await ready();
pass('Two requests made one wallet, and its module runs', module);

const { mnemonic } = await result('POST', own + '/recovery-phrase');
assert.equal(mnemonic.split(' ').length, 12);
assert.equal((await result('POST', own + '/phrase-saved')).phrasePending, false);
const daemon = `/wallets/${made.wallet.id}/api`;
const read = async () => Object.fromEntries(await Promise.all(['/info', '/balance', '/channels', '/x/assets/state'].map(async route => [route, await result('GET', daemon + route)])));
const { nodeId } = (await read())['/info'];
await refused('NOT_FOR_ASSET_WALLETS', 'POST', daemon + '/stop');
await refused('NOT_FOR_ASSET_WALLETS', 'GET', daemon + '/transactions');
assert.ok(!(await result('GET', '/api/wallets')).some((record: any) => record.id === made.wallet.id));
pass('Its words, balance, channels and assets can be read, and nothing else');

const stopped = await result('POST', own + '/stop');
assert.deepEqual([stopped.running, stopped.ready, stopped.reason.code], [false, false, 'STOPPED']);
await refused('NOT_READY', 'GET', daemon + '/balance');
await result('POST', own + '/start');
await ready();
docker('restart', container);
await until('the manager', () => result('GET', '/api/config'), Boolean, 60000);
await ready();
assert.equal((await read())['/info'].nodeId, nodeId);
assert.equal((await result('POST', own + '/recovery-phrase')).mnemonic, mnemonic);
pass('Stopped and started, and started with the app: the same wallet');

// Its primary runs from the same image, on the same chain.
const inspect = (format: string) => JSON.parse(docker('inspect', '-f', `{{json ${format}}}`, container));
const [network] = Object.keys(inspect('.NetworkSettings.Networks'));
const electrum = Object.fromEntries(inspect('.Config.Env').filter((line: string) => line.startsWith('DEFAULT_ELECTRUM_'))
  .map((line: string) => line.replace('DEFAULT_', 'BEIGNET_').split('=')));
const primary = network.replace(/_default$/, '') + '-primary';
const DAEMON = 'http://127.0.0.1:2112';
/** Asks the primary's own API, which no other container reaches. */
function ofPrimary(method: string, route: string, body?: unknown) {
  const ask = `fetch('${DAEMON}${route}',{method:'${method}',headers:{'Content-Type':'application/json',Authorization:'Bearer regtest'},` +
    `body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(r=>r.text()).then(t=>console.log(t))`;
  const answer = JSON.parse(docker('exec', primary, 'node', '-e', ask));
  assert.equal(answer.ok, true, `${method} ${route} of the primary: ${JSON.stringify(answer.error)}`);
  return answer.result;
}
async function startPrimary() {
  const env = {
    ...electrum, HOME: '/data', BEIGNET_DATA_DIR: '/data/primary', BEIGNET_API_TOKEN: 'regtest', BEIGNET_NETWORK: 'regtest', BEIGNET_DAEMON_HOST: '127.0.0.1',
    BEIGNET_DAEMON_PORT: '2112', BEIGNET_LISTEN_PORT: '9735', BEIGNET_FORWARDING_ENABLED: 'true', BEIGNET_EXTENSIONS: '/opt/beignet/assets/primary.js',
  };
  const module = '/opt/beignet/assets/primary.js';
  const cli = 'node /opt/beignet/node_modules/beignet/dist/cli/cli.js';
  docker('volume', 'create', primary);
  docker('create', '--init', '--name', primary, '--network', network, '--network-alias', 'primary.test', '-v', primary + ':/data', '--entrypoint', 'sh',
    ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]), inspect('.Config.Image'), '-c',
    // The engine loads no module that somebody else could write.
    `chown 0:0 ${module} && chmod 0644 ${module} && { [ -d /data/primary ] || ${cli} init --network regtest --asset-conversion >/dev/null; } && exec ${cli} start`);
  docker('cp', fileURLToPath(new URL('asset-primary.cjs', import.meta.url)), `${primary}:${module}`);
  docker('start', primary);
  await until('the primary', async () => ofPrimary('GET', '/x/assets/info'), info => info.ready);
  const offer = { assetId: '5a'.repeat(32), spreadPpm: 10000, maxUnitsOut: '1000', maxUnitsIn: '1000', dailyUnits: '1000' };
  ofPrimary('POST', '/x/assets/primary/offers', { offers: [offer] });
  return ofPrimary('GET', '/info').nodeId + '@primary.test:9735';
}

const coins = () => result('GET', own + '/coins');
const lines = () => { const { stdout, stderr } = spawnSync('docker', ['logs', container], { encoding: 'utf8', maxBuffer: 1 << 28 }); return (stdout + stderr).split('\n'); };
/** Ends the app as a power cut does, as soon as this is so, and starts it again. */
async function killOnce(what: string, isSo: () => Promise<unknown>, act: () => unknown) {
  await act();
  await until(what, isSo, Boolean);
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
/** What became of a deposit until the wallet's last transaction: every fee on the way, and what was left to others. */
function between(deposit: string, last: string) {
  const all = new Map<string, any>();
  const read = (txid: string) => {
    if (txid === deposit || all.has(txid)) return;
    all.set(txid, rpc('getrawtransaction', txid, 2));
    all.get(txid).vin.forEach((input: any) => read(input.txid));
  };
  read(last);
  const spent = new Set([...all.values()].flatMap(({ vin }) => vin.map((input: any) => input.txid + ':' + input.vout)));
  const left = [...all.values()].filter(({ txid }) => txid !== last).flatMap(({ txid, vout }) => vout.filter(({ n }: any) => !spent.has(txid + ':' + n)));
  const sats = (amounts: number[]) => amounts.reduce((sum, amount) => sum + Math.round(amount * 1e8), 0);
  return { txids: [...all.keys()], fees: [...all.values()].map(({ fee }) => sats([fee])), feeSats: sats([...all.values()].map(({ fee }) => fee)), leftSats: sats(left.map(({ value }) => value)) };
}

try {
  const uri = await startPrimary();
  assert.equal((await result('PATCH', own, { primary: uri })).primary, uri);
  await until('the primary to be connected', () => result('GET', own), state => state.module?.primary?.converts);
  let page = await settled('its first look at the chain', () => true);
  assert.deepEqual([page.confirmedSats, page.channel, page.opening], [0, null, null]);
  pass('Its primary can switch, and the wallet waits for a deposit', { min: page.minSats, max: page.maxSats });

  // The deposit becomes a channel by itself, once, though the app dies while it opens it.
  const DEPOSIT = 300000;
  const { address } = await result('POST', own + '/deposit-address');
  const deposited = rpc('sendtoaddress', address, DEPOSIT / 1e8);
  const { opening: plan } = await settled('the deposit', ({ opening }) => opening?.waits === 'BLOCK');
  pass('Beforehand it says what the deposit becomes', plan);
  const row = () => result('GET', daemon + '/channels').then(rows => rows.find(({ state }: any) => !['CLOSED', 'FORCE_CLOSED'].includes(state)));
  await killOnce('the opening', async () => (await row())?.state === 'AWAITING_FUNDING_CONFIRMED', () => mine());
  page = await settled('the channel', ({ channel }) => channel?.step === 'confirming');
  assert.equal(page.channel.sizeSats, plan.amountSats);
  const { fundingTxid } = await row();
  await killAt('paying the primary its reserve', () => blocks(3));
  page = await settled('the reserve', ({ channel }) => channel?.step === 'open' && !channel.reserve && channel.theirsSats > 0);
  const reserveSats = page.channel.theirsSats;
  assert.equal(reserveSats, plan.reserveSats);
  assert.equal(ofPrimary('GET', '/payments?direction=INCOMING').length, 1);
  pass('Killed while it opened and while it paid the reserve: one channel, one payment', { channel: page.channel, beside: page.confirmedSats });

  // What comes later is not the channel's, and goes back.
  const LATER = 50000;
  const back = rpc('getnewaddress');
  rpc('sendtoaddress', address, LATER / 1e8);
  mine();
  await settled('a later deposit', ({ freeSats }) => freeSats === LATER);
  const { sending: later } = await result('POST', own + '/sending', { address: back });
  assert.equal(later.amountSats + later.feeSats, LATER);
  await result('POST', own + '/sending/confirm', { requestId: later.requestId });
  await refused('WALLET_HAS_CHANNELS', 'DELETE', '/api/wallets/' + made.wallet.id, { name });
  mine();
  await settled('its confirmation', ({ sending, freeSats }) => sending?.status === 'confirmed' && freeSats === 0);
  assert.equal(Math.round(rpc('getreceivedbyaddress', back) * 1e8), later.amountSats);
  pass('A later deposit was sent back beside the channel', { arrived: later.amountSats });

  // Out: one press, then the primary is away for a while, and the app dies while it closes and while it sends.
  const to = rpc('getnewaddress');
  const { leaving: review } = await result('POST', own + '/leaving', { address: to });
  assert.equal(review.heldSats - review.openSats - review.closeSats - review.sendSats, review.aboutSats);
  docker('stop', primary);
  await settled('the primary to be missed', ({ channel }) => channel.step === 'waiting');
  await result('POST', own + '/leaving/confirm', { requestId: review.requestId, leastSats: review.leastSats });
  await settled('the wait for the primary', ({ leaving }) => leaving.waits === 'PRIMARY' && !leaving.force);
  await killAt('closing the channel', () => docker('start', primary));
  await settled('the close', ({ channel }) => channel?.step === 'closed' || channel === null);
  await killAt('sending all coins', () => mine());
  const { sending: sent } = await settled('the last transaction', ({ leaving, sending }) => leaving?.waits === 'SENT' && sending?.status === 'sent');
  mine();
  page = await settled('the end', ({ leaving, sending }) => !leaving && sending?.status === 'confirmed');
  assert.deepEqual([page.confirmedSats, page.arrivingSats, page.channel, page.opening.waits], [0, 0, null, 'ENDED']);
  const arrived = Math.round(rpc('getreceivedbyaddress', to) * 1e8);
  assert.equal(arrived, sent.amountSats);
  assert.ok(arrived >= review.leastSats, 'less arrived than was agreed to');
  const { txids, fees, feeSats, leftSats } = between(deposited, sent.txid);
  assert.deepEqual([txids.length, txids[0], txids.includes(fundingTxid)], [3, sent.txid, true]);
  // Both sides offer a closing that they pay for themselves. Either can be the one in the block.
  const closeSats = fees[txids.findIndex(txid => ![sent.txid, fundingTxid].includes(txid))];
  assert.ok([reserveSats, reserveSats - closeSats].includes(leftSats), `the primary has ${leftSats}`);
  assert.equal(arrived + leftSats + feeSats, DEPOSIT, 'some sats are missing');
  pass('Killed while it closed and while it sent: everything arrived once, and every sat is accounted for',
    { deposited: DEPOSIT, expected: review.aboutSats, agreedLeast: review.leastSats, arrived, toPrimary: leftSats, fees: feeSats });

  // Money that comes now stays on the chain, until somebody asks for another channel. This one the primary ends alone.
  const SECOND = 200000;
  const another = rpc('sendtoaddress', address, SECOND / 1e8);
  mine();
  await settled('a second deposit', ({ confirmedSats }) => confirmedSats === SECOND);
  await blocks(2);
  assert.deepEqual([(await coins()).channel, (await coins()).opening.waits], [null, 'ENDED']);
  await result('POST', own + '/channel');
  await settled('another channel', ({ channel }) => channel?.step === 'confirming');
  await blocks(3);
  const { channel: other } = await settled('its reserve', ({ channel }) => channel?.step === 'open' && !channel.reserve && channel.theirsSats > 0);
  const { channelId } = await row();
  const last = rpc('getnewaddress');
  const { leaving: again } = await result('POST', own + '/leaving', { address: last });
  ofPrimary('POST', '/channel/forceclose', { channelId });
  await result('POST', own + '/leaving/confirm', { requestId: again.requestId, leastSats: again.leastSats });
  await settled('the end by the primary', ({ channel }) => channel?.step === 'forced');
  await refused('CHANNEL_CLOSING', 'DELETE', '/api/wallets/' + made.wallet.id, { name });
  // That costs more than an ending together, so nothing is sent before somebody agrees to less.
  const mined = async () => { mine(); return coins(); };
  const { leaving: less } = await until('its money to be back', mined, ({ leaving }) => leaving.waits === 'LESS', 240000);
  assert.equal(less.why, 'FORCED');
  assert.ok(less.now.aboutSats < again.leastSats);
  await result('POST', own + '/leaving/confirm', { requestId: less.requestId, leastSats: less.now.leastSats });
  const { sending: end } = await until('the last transaction of all', mined, ({ leaving, sending }) => !leaving && sending?.address === last);
  assert.equal(Math.round(rpc('getreceivedbyaddress', last) * 1e8), end.amountSats);
  assert.ok(end.amountSats >= less.now.leastSats);
  const way = between(another, end.txid);
  // Two small outputs of the ending stay on the chain, where nobody needs them.
  assert.equal(way.leftSats, other.theirsSats + 2 * 330);
  assert.equal(end.amountSats + way.leftSats + way.feeSats, SECOND, 'some sats are missing');
  pass('Ended by the primary alone while the money was on its way out: it came home and arrived',
    { deposited: SECOND, agreedFirst: again.leastSats, agreedThen: less.now.leastSats, arrived: end.amountSats, left: way.leftSats, fees: way.fees });

  await refused('NAME_MISMATCH', 'DELETE', '/api/wallets/' + made.wallet.id, {});
  await refused('CHANNEL_CLOSING', 'DELETE', '/api/wallets/' + made.wallet.id, { name });
  await blocks(6);
  await until('the end of its channels to be settled', () => request('POST', own + '/stop'), answer => answer.ok);
  await result('POST', own + '/start');
  await ready();
  // A hundred blocks later the engine calls every ending closed, as if both sides had signed it.
  mine(100);
  const states = () => result('GET', daemon + '/channels').then(rows => rows.map(({ state }: any) => state));
  await until('the engine to be done with its channels', states, all => all.length === 2 && all.every((state: string) => state === 'CLOSED'));
  await until('its removal', () => request('DELETE', '/api/wallets/' + made.wallet.id, { name }), answer => answer.ok);
  await refused('NOT_FOUND', 'GET', own);
  assert.deepEqual((await result('GET', '/api/asset-wallets')).wallets, []);
  assert.ok(lines().some(line => line.includes('recovery phrase shown')));
  assert.ok(!lines().join('\n').includes(mnemonic));
  pass('It can stop six blocks after its last channel, and be removed long after that. Its words are not in the log');
} finally {
  spawnSync('docker', ['rm', '-f', primary]);
  spawnSync('docker', ['volume', 'rm', primary]);
}
