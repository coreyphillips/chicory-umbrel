import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Starts the packaged engine once with the packaged asset module, on a wallet
// that is thrown away. An image in which the module does not attach would keep
// every asset wallet shut, so its build fails here.
const WAIT_MS = 120_000;
const engine = path.resolve(process.argv[2]);
const loader = path.join(engine, 'assets/loader.js');
if (!fs.existsSync(loader)) {
  console.error('This build lacks the asset module. Its app would offer no asset wallet.');
  process.exit(1);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-module-'));
const server = net.createServer().listen(0, '0.0.0.0');
const port = await new Promise(resolve => server.on('listening', () => resolve(server.address().port)));
await new Promise(resolve => server.close(resolve));
const token = 'build-check';
const env = {
  PATH: process.env.PATH, HOME: home, BEIGNET_DATA_DIR: path.join(home, 'data'), BEIGNET_API_TOKEN: token,
  BEIGNET_NETWORK: 'regtest', BEIGNET_DAEMON_HOST: '127.0.0.1', BEIGNET_DAEMON_PORT: String(port),
  BEIGNET_ELECTRUM_HOST: '127.0.0.1', BEIGNET_ELECTRUM_PORT: '9', BEIGNET_ELECTRUM_TLS: 'false',
};
const cli = path.join(engine, 'node_modules/beignet/dist/cli/cli.js');
execFileSync(process.execPath, [cli, 'init', '--network', 'regtest', '--asset-conversion'], { env, stdio: 'ignore' });
const daemon = spawn(process.execPath, [cli, 'start'], { env: { ...env, BEIGNET_EXTENSIONS: loader }, stdio: 'inherit' });

let answer = null;
const until = Date.now() + WAIT_MS;
while (daemon.exitCode === null && Date.now() < until && (!answer || answer.result?.ready === false)) {
  await new Promise(resolve => setTimeout(resolve, 200));
  answer = await fetch(`http://127.0.0.1:${port}/x/assets/info`, { headers: { Authorization: `Bearer ${token}` } })
    .then(response => response.json()).catch(() => null);
}
const runs = daemon.exitCode === null && answer?.result?.ready === true;
daemon.kill('SIGKILL');
fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
if (!runs) {
  console.error('The asset module does not run on this engine: ' + JSON.stringify(answer));
  process.exit(1);
}
// The app offers wallets on mainnet as soon as its engine makes them there. A module from before that would refuse such a
// wallet right after it was made. One that runs them names the limits that the network has, also where there are none.
const { AUXILIARY_CHANNELS_API: { surfaces } } = createRequire(import.meta.url)(path.join(engine, 'node_modules/beignet/dist/lightning/channel/auxiliary-api.js'));
if (surfaces.includes('mainnetFinalWallets:v1') && !('limits' in answer.result)) {
  console.error('This engine makes asset wallets on mainnet, and the asset module does not run them there.');
  process.exit(1);
}
console.log('The asset module runs on this engine.');
