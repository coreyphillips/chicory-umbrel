// What the checks of an asset wallet share: the packaged app in its container, its chain, and two other nodes from the same image.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const manager = new URL(process.env.REGTEST_MANAGER_URL ?? '');
assert.equal(manager.hostname, '127.0.0.1', 'Only the isolated loopback manager is accepted.');
export const container = process.env.REGTEST_MANAGER_CONTAINER ?? '';
assert.ok(container, 'Supply the container of the packaged manager.');
const bitcoin = process.env.REGTEST_BITCOIN_CONTAINER ?? '';
assert.ok(bitcoin, 'Supply the container of the chain.');

export const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).trim();
const inspect = (format: string) => JSON.parse(docker('inspect', '-f', `{{json ${format}}}`, container));
export const settings: string[] = inspect('.Config.Env');

export function rpc(method: string, ...params: unknown[]) {
  const text = docker('exec', bitcoin, 'bitcoin-cli', '-datadir=/data', '-regtest', '-rpcwallet=chicory-test', method, ...params.map(String));
  try { return JSON.parse(text); } catch { return text; }
}
export const mine = (blocks = 1) => rpc('-generate', blocks);

// A connection kept open can end while `docker` holds this process up, and the next request would find it closed.
const OWNER = { Connection: 'close', 'Content-Type': 'application/json', 'x-chicory-asset-wallet': '1', 'x-chicory-remove-wallet': '1', 'x-chicory-pairing': '1' };
export async function request(method: string, path: string, body?: unknown) {
  // Docker may publish the web port anew when the container starts again.
  manager.port = docker('port', container, '3000').split(':').at(-1)!;
  const response = await fetch(new URL(path, manager), { method, headers: OWNER, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, ...(await response.json()) };
}
export async function result(method: string, path: string, body?: unknown) {
  const answer = await request(method, path, body);
  assert.equal(answer.ok, true, `${method} ${path}: ${JSON.stringify(answer.error)}`);
  return answer.result;
}
export async function refused(code: string, method: string, path: string, body?: unknown) {
  const { error } = await request(method, path, body);
  assert.equal(error?.code, code, `${method} ${path}`);
}
export async function until<T>(label: string, read: () => Promise<T>, okay: (value: T) => boolean, timeout = 120000): Promise<T> {
  let last: unknown;
  for (const start = Date.now(); Date.now() - start < timeout; await new Promise(resolve => setTimeout(resolve, 500))) {
    try { const value = await read(); last = value; if (okay(value)) return value; } catch (error) { last = String(error); }
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
}
export const pass = (check: string, details?: unknown) => console.log(`PASS ${check}${details === undefined ? '' : ' ' + JSON.stringify(details)}`);

// A primary runs from the same image, on the same chain, and so does somebody else on Lightning, who pays and is paid.
const [network] = Object.keys(inspect('.NetworkSettings.Networks'));
const electrum = Object.fromEntries(settings.filter(line => line.startsWith('DEFAULT_ELECTRUM_')).map(line => line.replace('DEFAULT_', 'BEIGNET_').split('=')));
export const [primary, payer, server] = ['primary', 'payer', 'server'].map(name => `${network.replace(/_default$/, '')}-${name}`);
const image = inspect('.Config.Image');
const copy = (file: string, to: string) => docker('cp', fileURLToPath(new URL(file, import.meta.url)), to);
/** Has the engine that keeps its settings in this folder run its wallet by mainnet's rules. It reads that at each start, from its own file alone. */
export const withRules = (home: string) =>
  `const fs=require('fs'),file='${home}/.beignet/config.json';fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file)),mainnetRulesOnRegtest:true}))`;
/** The Bitcoin server for a check with mainnet's rules, before the chain's own one. */
export const SERVER = { host: 'server.test', port: 60401, tls: false };
export function startServer() {
  docker('create', '--init', '--name', server, '--network', network, '--network-alias', SERVER.host, '--entrypoint', 'node', image,
    '/asset-server.cjs', electrum.BEIGNET_ELECTRUM_HOST, electrum.BEIGNET_ELECTRUM_PORT);
  copy('asset-server.cjs', server + ':/asset-server.cjs');
  docker('start', server);
}
/** What it says from now on: its estimate of the fees in sat/vB, and whether a wallet gets headers of blocks. */
export const serverSays = (told: { rate: number; headers?: boolean }) =>
  docker('exec', server, 'sh', '-c', `echo '${JSON.stringify(told)}' >/tmp/next && mv /tmp/next /tmp/told.json`);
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
export const [ofPrimary, ofPayer] = [primary, payer].map(node => inside(node, "['2112','regtest']"));
/** A wallet's own daemon, for what the owner's page does not ask it. */
export const ofWallet = (id: string) => inside(container, `require('fs').readdirSync('/proc').filter(pid=>/^\\d+$/.test(pid)).flatMap(pid=>{try{` +
  `const env=Object.fromEntries(require('fs').readFileSync('/proc/'+pid+'/environ','utf8').split('\\0').map(line=>line.split(/=(.*)/s)));` +
  `return env.BEIGNET_DATA_DIR?.includes('${id}')&&env.BEIGNET_DAEMON_PORT?[[env.BEIGNET_DAEMON_PORT,env.BEIGNET_API_TOKEN]]:[]}catch{return[]}})[0]`, ['-u', '1000:1000']);
function startNode(node: string, module?: string, rules = false) {
  const env = {
    ...electrum, ...(rules && { BEIGNET_ELECTRUM_HOST: SERVER.host, BEIGNET_ELECTRUM_PORT: '60402' }),
    HOME: '/data', BEIGNET_DATA_DIR: '/data/node', BEIGNET_API_TOKEN: 'regtest', BEIGNET_NETWORK: 'regtest', BEIGNET_DAEMON_HOST: '127.0.0.1',
    BEIGNET_DAEMON_PORT: '2112', BEIGNET_LISTEN_PORT: '9735', BEIGNET_FORWARDING_ENABLED: 'true', ...(module && { BEIGNET_EXTENSIONS: module }),
  };
  const cli = 'node /opt/beignet/node_modules/beignet/dist/cli/cli.js';
  docker('volume', 'create', node);
  docker('create', '--init', '--name', node, '--network', network, '--network-alias', node.split('-').at(-1) + '.test', '-v', node + ':/data', '--entrypoint', 'sh',
    ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]), image, '-c',
    // The engine loads no module that somebody else could write.
    (module ? `chown 0:0 ${module} && chmod 0644 ${module} && ` : '') +
      `{ [ -d /data/node ] || ${cli} init --network regtest ${module ? '--asset-conversion' : ''} >/dev/null; } && ` +
      `${rules ? `node -e "${withRules('/data')}" && ` : ''}exec ${cli} start`);
  if (module) copy('asset-primary.cjs', `${node}:${module}`);
  docker('start', node);
}
export const ISSUED = 1000000;
/** Brings coins of these sizes to a node. */
async function fund(node: typeof ofPrimary, amounts: number[], arrived: () => boolean) {
  const { address } = node('POST', '/address/new');
  for (const sats of amounts) rpc('sendtoaddress', address, sats / 1e8);
  mine();
  await until('the coins of a node', async () => { node('POST', '/wallet/refresh'); return arrived(); }, Boolean);
}
export async function startPrimary(rules = false) {
  startNode(primary, '/opt/beignet/assets/primary.js', rules);
  await until('the primary', async () => ofPrimary('GET', '/x/assets/info'), info => info.ready);
  await fund(ofPrimary, [1000000, 1000000, 1000000, 1000000], () => ofPrimary('GET', '/balance').onchain >= 4000000);
  ofPrimary('POST', '/x/assets/issue', { name: 'Regtest dollars', units: String(ISSUED), decimals: 2 });
  // By mainnet's rules the primary counts units from the sixth block on.
  mine(rules ? 6 : 1);
  const [assetId] = await until('its asset', async () => ofPrimary('POST', '/x/assets/issued'), rows => rows.length === 1);
  ofPrimary('POST', '/x/assets/primary/offers', { offers: [{ assetId, spreadPpm: 10000, maxUnitsOut: '300000', maxUnitsIn: '300000', dailyUnits: '900000' }] });
  // What claims a payment of the asset needs a coin of its own, too small for a switch to take it.
  await fund(ofPrimary, Array(6).fill(6000), () => ofPrimary('GET', '/x/assets/primary').coins.spare.ready >= 4);
  return { assetId, uri: ofPrimary('GET', '/info').nodeId + '@primary.test:9735' };
}
export async function startPayer(pubkey: string) {
  startNode(payer);
  await until('somebody else', async () => ofPayer('GET', '/info'), Boolean);
  await fund(ofPayer, [1000000], () => ofPayer('GET', '/balance').onchain >= 1000000);
  ofPayer('POST', '/peer/connect', { pubkey, host: 'primary.test', port: 9735 });
  ofPayer('POST', '/channel/open', { pubkey, amountSats: 900000 });
  await until('the channel of somebody else', async () => { mine(); return ofPayer('GET', '/channels'); }, ([channel]) => channel?.state === 'NORMAL');
  ofPayer('POST', '/keysend', { pubkey, amountSats: 400000 });
}
export function stopNodes() {
  for (const node of [primary, payer, server]) {
    if (process.exitCode || process.env.REGTEST_KEEP_LOGS) console.log(spawnSync('docker', ['logs', '--tail', '40', node], { encoding: 'utf8' }).stdout);
    spawnSync('docker', ['rm', '-f', node]);
    spawnSync('docker', ['volume', 'rm', node]);
  }
}
