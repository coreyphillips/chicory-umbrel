// The life of an asset wallet in the packaged app: made, stopped, started and removed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';

const manager = new URL(process.env.REGTEST_MANAGER_URL ?? '');
assert.equal(manager.hostname, '127.0.0.1', 'Only the isolated loopback manager is accepted.');
const container = process.env.REGTEST_MANAGER_CONTAINER ?? '';
assert.ok(container, 'Supply the container of the packaged manager.');

const OWNER = { 'Content-Type': 'application/json', 'x-chicory-asset-wallet': '1', 'x-chicory-remove-wallet': '1' };
async function request(method: string, path: string, body?: unknown) {
  // Docker may publish the web port anew when the container starts again.
  manager.port = execFileSync('docker', ['port', container, '3000'], { encoding: 'utf8' }).trim().split(':').at(-1)!;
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
execFileSync('docker', ['restart', container], { stdio: 'ignore' });
await until('the manager', () => result('GET', '/api/config'), Boolean, 60000);
await ready();
assert.equal((await read())['/info'].nodeId, nodeId);
assert.equal((await result('POST', own + '/recovery-phrase')).mnemonic, mnemonic);
pass('Stopped and started, and started with the app: the same wallet');

await refused('NAME_MISMATCH', 'DELETE', '/api/wallets/' + made.wallet.id, {});
await until('its first sync', () => request('DELETE', '/api/wallets/' + made.wallet.id, { name }), answer => answer.ok);
await refused('NOT_FOUND', 'GET', own);
assert.deepEqual((await result('GET', '/api/asset-wallets')).wallets, []);
const logs = spawnSync('docker', ['logs', container], { encoding: 'utf8' });
assert.match(logs.stdout, /recovery phrase shown/);
assert.ok(!(logs.stdout + logs.stderr).includes(mnemonic));
pass('Removed with its name typed, and its words are not in the log');
