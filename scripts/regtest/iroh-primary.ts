import assert from 'node:assert/strict';
import { createHostWalletClient } from '../../web/platform/walletClient.ts';

const manager = new URL(process.env.REGTEST_MANAGER_URL || '');
const relay = new URL(process.env.REGTEST_IROH_RELAY_URL || '');
for (const url of [manager, relay]) {
  assert.equal(url.hostname, '127.0.0.1', 'Use dedicated loopback services.');
  assert.equal(url.protocol, 'http:');
}
async function request(path: string, body?: unknown) {
  const response = await fetch(new URL(path, manager), body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const packet = await response.json();
  if (!response.ok || !packet.ok) throw new Error(packet.error?.message || 'Manager request failed.');
  return packet.result;
}
async function until<T>(description: string, read: () => Promise<T>, matches: (value: T) => boolean) {
  const end = Date.now() + 150000;
  let last = '';
  while (Date.now() < end) {
    try {
      const value = await read();
      if (matches(value)) return value;
    } catch (error) { last = String(error); }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Timed out waiting for ' + description + '. ' + last);
}

const config = await request('/api/config');
assert.equal(config.defaultNetwork, 'regtest');
assert.ok(config.irohAvailable && config.primariesAvailable);
assert.equal((await request('/api/wallets')).length, 0, 'Use a fresh, empty test manager.');
const wallet = (id: string, path: string) => request('/wallets/' + id + '/api' + path);
const record = (id: string) => request('/api/wallets/' + id);
const client = (id?: string) => createHostWalletClient({
  walletId: id, fetch: (input, init) => fetch(new URL(String(input), manager), init),
});
async function provider(name: string) {
  const { record: node } = await request('/api/wallets', {
    name, network: 'regtest', networkMode: 'clearnet', publicHost: '127.0.0.1',
    iroh: { enabled: true, relays: [relay.href] },
  });
  const info = await until('private relay registration', () => wallet(node.id, '/info'), info => {
    const uri = String(info.irohUri || '');
    return uri.includes('@iroh:') && new URLSearchParams(uri.split('?')[1]).get('relay') === relay.href;
  });
  return { id: node.id, key: info.nodeId, uri: info.irohUri, tcp: info.nodeId + '@127.0.0.1:' + node.listenPort };
}
const [first, second] = await Promise.all([provider('First regtest primary'), provider('Second regtest primary')]);
const created = await client().createWallet({ name: 'Hosted iroh test', network: 'regtest', electrum: config.defaultElectrum, primaryUri: first.tcp });
const spending = client(created.id);
const ready = () => until('primary setup', () => record(created.id), rec => rec.healthy && rec.lfbw?.setup === 'ready');
async function iroh(key: string, uri: string) {
  const peers = await until('authenticated iroh Lightning peer', () => wallet(created.id, '/peers'),
    peers => peers.some((peer: any) => peer.pubkey === key && peer.transport === 'iroh' && uri.includes(peer.iroh?.endpointId)));
  return peers.find((peer: any) => peer.pubkey === key).iroh.path;
}
await ready();
const fallback = second.key + '@' + 'b'.repeat(56) + '.onion:9735';
await spending.addPrimary({ uri: second.uri, fallbackUri: fallback });
assert.equal((await ready()).lfbw.primaries[1].fallbackUri, fallback);
console.log('Added ranked iroh peer to a running TCP wallet. Native path:', await iroh(second.key, second.uri));
await spending.updatePrimary(first.uri);
const changed = await ready();
assert.equal(changed.lfbw.primaryUri, first.uri);
assert.equal(changed.lfbw.primaries[1].fallbackUri, fallback);
assert.equal(changed.iroh?.enabled, false);
console.log('Edited rank one to iroh and kept rank two. Native path:', await iroh(first.key, first.uri));
await spending.reorderPrimaries([second.key, first.key]);
await spending.setPrimariesThreshold(50000);
await request('/api/wallets/' + created.id + '/stop', {});
await request('/api/wallets/' + created.id + '/start', {});
const restored = await ready();
assert.equal(restored.lfbw.primaryUri, second.uri);
assert.equal(restored.lfbw.primaryFallbackUri, fallback);
assert.equal(restored.lfbw.primariesThresholdSat, 50000);
console.log('Restart preserved peer identity, transport, fallback, rank and threshold. Native paths:',
  await iroh(second.key, second.uri), await iroh(first.key, first.uri));
