import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { registerHooks } from 'node:module';
import React from 'react';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { DemoWalletClient, DEFAULT_PRIMARY_URI, parsePrimaryUri, WalletError } from '@beignet/wallet-core';
import type {
  CreatedWallet, CreateWalletInput, HostConfig, WalletRecord, WalletSnapshot,
} from '@beignet/wallet-core';
import { UmbrelWalletClient } from './walletClient.ts';
import { warmBalanceRequest } from './warmBalance.ts';
import type { SessionDependencies } from './useWalletSession.ts';

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === 'react-native-keychain'
      ? new URL('./keychain.ts', import.meta.url).href : specifier, context);
  },
});
const { useWalletSession } = await import('./useWalletSession.ts');
type Session = ReturnType<typeof useWalletSession>;
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const record: WalletRecord = {
  id: 'wallet-1', name: 'My wallet', network: 'mainnet', status: 'running',
  lfbw: { enabled: true, primaryUri: DEFAULT_PRIMARY_URI },
};
const newRecord = { ...record, id: 'wallet-2' };
const testRecord: WalletRecord = { ...record, id: 'wallet-test', network: 'regtest' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function storage() {
  const entries = new Map<string, string>();
  return {
    entries,
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}
const local = storage();
const sessionStore = storage();
const listeners = new Set<() => void>();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperties(globalThis, {
  localStorage: { configurable: true, value: local },
  sessionStorage: { configurable: true, value: sessionStore },
  location: { configurable: true, value: { search: '' } },
  document: { configurable: true, value: {
    visibilityState: 'visible',
    addEventListener: (_name: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_name: string, listener: () => void) => listeners.delete(listener),
  } },
});

function snapshot(wallet: WalletRecord, amount = 100): WalletSnapshot {
  return {
    wallet, balance: { totalSats: amount, availableSats: amount, pendingSats: 0, receivableSats: 10_000 },
    activity: [], primary: { uri: DEFAULT_PRIMARY_URI, connected: true, setup: 'ready' },
    notes: [], updatedAt: Date.now(), demo: false,
  };
}
class Host extends UmbrelWalletClient {
  events: string[] = [];
  records: WalletRecord[];
  config = async () => ({ defaultNetwork: 'mainnet' } as HostConfig);
  list: (() => Promise<WalletRecord[]>) | null = null;
  start = async () => {};
  stop = async () => {};
  read: (() => Promise<WalletSnapshot>) | null = null;
  reconnect = async () => {};
  provision = async (_input?: CreateWalletInput): Promise<CreatedWallet> => ({ ...newRecord, mnemonic: PHRASE });
  constructor(records: WalletRecord[] = [record]) {
    super({ fetch: async () => { throw new Error('Tests must never use the network'); } });
    this.records = records;
  }
  override async getConfig() { this.events.push('config'); return this.config(); }
  override async listWallets() { this.events.push('list'); return this.list ? this.list() : this.records; }
  override async resumeRestoredWallet() { this.events.push(`resume:${this.connection.walletId}`); }
  override async readyForSnapshot() { this.events.push('ready'); return true; }
  override async startWallet() { this.events.push(`start:${this.connection.walletId}`); await this.start(); }
  override async stopWallet() { this.events.push(`stop:${this.connection.walletId}`); await this.stop(); }
  override async refreshWallet() { this.events.push('reconnect'); await this.reconnect(); }
  override async snapshot() {
    this.events.push(`snapshot:${this.connection.walletId}`);
    return this.read ? this.read() : snapshot(this.records.find(item => item.id === this.connection.walletId)!);
  }
  override async createWallet(input?: CreateWalletInput) {
    this.events.push(input?.mnemonic ? 'import' : 'create');
    const created = await this.provision(input);
    this.records.push(created);
    this.selectWallet(created.id);
    return created;
  }
  override async networkWallet(source: string, input: Parameters<UmbrelWalletClient['networkWallet']>[1]) {
    this.events.push(`network:${source}:${input.network}`);
    const target = [record, testRecord].find(wallet => wallet.network === input.network);
    if (!target) throw new Error('Unexpected test network');
    if (!this.records.some(wallet => wallet.id === target.id)) this.records.push(target);
    return { id: target.id, electrum: input.electrum, primaryUri: input.primaryUri };
  }
  override async updateWalletSettings() { this.events.push('settings'); }
}
const roots = new Set<ReactTestRenderer>();
beforeEach(() => {
  local.entries.clear(); sessionStore.entries.clear();
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } });
});
afterEach(async () => {
  await act(async () => { for (const root of roots) root.unmount(); roots.clear(); });
});
async function mount(host: Host, others: Host[] = [], override?: SessionDependencies) {
  let session!: Session;
  const queue = [host, ...others];
  const dependencies = override ?? {
    createHostClient: () => {
      const next = queue.shift();
      if (!next) throw new Error('Unexpected extra host client');
      return next;
    },
    createDemoClient: () => new DemoWalletClient(),
  };
  function Harness({ paused = false }: { paused?: boolean }) {
    session = useWalletSession({ paused, tab: 'Wallet', onTab() {}, onCloseSheet() {} }, dependencies);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(React.createElement(Harness)); });
  roots.add(root);
  return {
    get session() { return session; },
    async pause() { await act(async () => root.update(React.createElement(Harness, { paused: true }))); },
    async unmount() { await act(async () => root.unmount()); roots.delete(root); },
  };
}

test('a pending host connection is latched and a lock invalidates its late result', async () => {
  const host = new Host();
  const config = deferred<HostConfig>();
  host.config = () => config.promise;
  const app = await mount(host);
  assert.equal(app.session.connecting, true);
  await act(async () => {
    await assert.rejects(app.session.openWallet(), { code: 'ACTION_IN_PROGRESS' });
    await app.session.disconnect();
    config.resolve({ defaultNetwork: 'mainnet' } as HostConfig);
  });
  assert.equal(app.session.client, null);
  assert.equal(app.session.walletId, '');
  assert.equal(app.session.connecting, false);
  assert.equal(host.events.filter(item => item === 'config').length, 1);
  assert.equal(host.events.some(item => item.startsWith('start:')), false);
});

test('a late opening snapshot cannot land or release the latch of an ongoing lock', async () => {
  const host = new Host();
  const read = deferred<WalletSnapshot>();
  const stop = deferred<void>();
  host.read = () => read.promise;
  host.stop = () => stop.promise;
  const app = await mount(host);
  let closing!: Promise<void>;
  await act(async () => { closing = app.session.disconnect(); });
  await act(async () => { read.resolve(snapshot(record, 500)); });
  assert.equal(app.session.closing, true);
  assert.equal(app.session.snapshot, null);
  await act(async () => { stop.resolve(); await closing; });
  assert.equal(app.session.client, null);
  assert.equal(app.session.walletId, '');
  assert.equal(app.session.closing, false);
});

test('manual creation on an older host runs once and its backup reminder survives a reload', async () => {
  const records: WalletRecord[] = [];
  const host = new Host(records);
  const creator = new Host(records);
  const created = deferred<CreatedWallet>();
  creator.provision = () => created.promise;
  const app = await mount(host, [creator]);
  let first!: Promise<void>;
  await act(async () => {
    first = app.session.createDefaultWallet();
    await app.session.createDefaultWallet();
  });
  assert.equal(creator.events.filter(item => item === 'create').length, 1);
  await act(async () => { created.resolve({ ...newRecord, mnemonic: PHRASE }); await first; });
  assert.equal(app.session.walletId, newRecord.id);
  assert.equal(app.session.rememberedSession?.backupPending, true);
  assert.equal(local.getItem(`chicory:backup-pending:${newRecord.id}`), 'true');
  assert.ok(![...local.entries.values(), ...sessionStore.entries.values()].join('').includes(PHRASE));
  const stops = host.events.filter(item => item.startsWith('stop:')).length;
  await app.unmount();
  assert.equal(host.events.filter(item => item.startsWith('stop:')).length, stops);
  const reloaded = await mount(new Host(records));
  assert.equal(reloaded.session.walletId, newRecord.id);
  assert.equal(reloaded.session.rememberedSession?.backupPending, true);
  await act(async () => { reloaded.session.acknowledgeBackup(); });
  assert.equal(local.getItem(`chicory:backup-pending:${newRecord.id}`), null);
  assert.equal(reloaded.session.rememberedSession?.backupPending, false);
});

test('fresh host opens its first wallet and remembers the backup across browsers', async () => {
  const host = new Host([]);
  const electrum = { host: 'electrum.local', port: 50001, tls: false };
  let pendingId: string | null = null;
  host.config = async () => ({
    defaultNetwork: 'mainnet', irohAvailable: false, defaultElectrum: electrum,
    firstWalletBackupPendingId: pendingId,
  } as unknown as HostConfig);
  let firstOpens = 0;
  host.ensureFirstWallet = async input => {
    firstOpens++;
    assert.deepEqual(input, { network: 'mainnet', primaryUri: DEFAULT_PRIMARY_URI, electrum });
    host.records.push(newRecord);
    return pendingId = newRecord.id;
  };
  const first = await mount(host);
  assert.equal(first.session.snapshot?.wallet.id, newRecord.id);
  assert.equal(first.session.rememberedSession?.backupPending, true);
  assert.ok(!host.events.includes('create'));
  await first.unmount();
  local.entries.clear(); sessionStore.entries.clear();
  const second = await mount(host);
  assert.equal(firstOpens, 1);
  assert.equal(second.session.rememberedSession?.backupPending, true);
  host.acknowledgeFirstWalletBackup = async () => { throw new Error('Host unavailable'); };
  await act(async () => { await second.session.acknowledgeBackup(); });
  assert.equal(second.session.rememberedSession?.backupPending, true);
  assert.match(second.session.error, /Host unavailable/);
  host.acknowledgeFirstWalletBackup = async id => { assert.equal(id, newRecord.id); pendingId = null; };
  await act(async () => { await second.session.acknowledgeBackup(); });
  assert.equal(second.session.rememberedSession?.backupPending, false);
  assert.equal(second.session.error, '');
  await second.unmount();
  local.entries.clear(); sessionStore.entries.clear();
  const third = await mount(host);
  assert.equal(third.session.snapshot?.wallet.id, newRecord.id);
  assert.equal(third.session.rememberedSession?.backupPending, false);
  assert.equal(firstOpens, 1);
});

test('a declined first open relists existing wallets and respects a restore hold', async () => {
  const host = new Host([]);
  host.config = async () => ({ defaultNetwork: 'mainnet', firstWalletBackupPendingId: null } as unknown as HostConfig);
  host.ensureFirstWallet = async () => {
    host.records.push({ ...record, status: 'restored' });
    return null;
  };
  const app = await mount(host);
  assert.equal(app.session.walletId, '');
  assert.deepEqual(app.session.wallets.map(w => w.id), [record.id]);
  assert.ok(!host.events.some(event => /^(create|resume:|start:)/.test(event)));
});

test('a late first-open response after a lock never selects or starts the wallet', async () => {
  const host = new Host([]);
  const response = deferred<string | null>();
  host.config = async () => ({ defaultNetwork: 'mainnet', firstWalletBackupPendingId: null } as unknown as HostConfig);
  host.ensureFirstWallet = () => { host.events.push('first-open'); return response.promise; };
  const app = await mount(host);
  assert.ok(host.events.includes('first-open'));
  await act(async () => {
    await app.session.disconnect();
    host.records.push(newRecord);
    response.resolve(newRecord.id);
  });
  assert.equal(app.session.walletId, '');
  assert.equal(app.session.client, null);
  assert.ok(!host.events.some(event => /^(create|resume:|start:)/.test(event)));
});

test('a lost first-open reply recovers the same wallet and reminder on retry', async () => {
  const records: WalletRecord[] = [];
  const host = new Host(records);
  const retry = new Host(records);
  const config = async () => ({
    defaultNetwork: 'mainnet', firstWalletBackupPendingId: records[0]?.id ?? null,
  } as unknown as HostConfig);
  host.config = retry.config = config;
  host.ensureFirstWallet = async () => {
    records.push(newRecord);
    throw new Error('Host disconnected');
  };
  const app = await mount(host, [retry]);
  assert.equal(app.session.walletId, '');
  assert.match(app.session.error, /disconnected/);
  await act(async () => { await app.session.openWallet(); });
  assert.equal(app.session.snapshot?.wallet.id, newRecord.id);
  assert.equal(app.session.rememberedSession?.backupPending, true);
  assert.equal(app.session.error, '');
  assert.equal(records.length, 1);
});

test('first open on regtest waits for a primary and uses the configured regtest services', async () => {
  const host = new Host([]);
  const electrum = { host: 'regtest.local', port: 60401, tls: false };
  host.config = async () => ({
    defaultNetwork: 'regtest', defaultElectrum: electrum, firstWalletBackupPendingId: null,
  } as unknown as HostConfig);
  const primaryUri = parsePrimaryUri(DEFAULT_PRIMARY_URI).pubkey + '@regtest.local:9735';
  let calls = 0;
  host.ensureFirstWallet = async input => {
    calls++;
    assert.deepEqual(input, { network: 'regtest', electrum, primaryUri });
    host.records.push(testRecord);
    return testRecord.id;
  };
  const app = await mount(host);
  assert.equal(calls, 0);
  assert.equal(app.session.activeProfile.network, 'regtest');
  assert.equal(app.session.walletId, '');
  const { saveNetworkPreferences, defaultPreferences } = await import('../chicory/src/services/networks.ts');
  const preferences = defaultPreferences();
  preferences.profiles.regtest.primaryUri = primaryUri;
  await saveNetworkPreferences(preferences);
  try {
    await act(async () => { await app.session.openWallet({ restore: true }); });
    assert.equal(calls, 0);
    await act(async () => { await app.session.openWallet(); });
    assert.equal(calls, 1);
    assert.equal(app.session.snapshot?.wallet.id, testRecord.id);
    assert.equal(app.session.rememberedSession?.backupPending, true);
  } finally {
    const Keychain = await import('./keychain.ts');
    await Keychain.resetGenericPassword({ service: 'com.beignet.wallet.network-profiles' });
  }
});

test('opening restore and leaving the picker keep the previous daemon running', async () => {
  const host = new Host();
  const app = await mount(host);
  await act(async () => { await app.session.openWallet({ restore: true }); });
  assert.equal(app.session.walletId, '');
  assert.ok(app.session.client);
  assert.equal(app.session.snapshot, null);
  await act(async () => { await app.session.disconnect(); });
  assert.equal(host.events.some(item => item.startsWith('stop:')), false);
  assert.equal(host.events.some(item => item === 'create' || item === 'import'), false);
});

test('a failed stop keeps the wallet visible and a new poll can overtake its old pending read', async () => {
  const host = new Host();
  const app = await mount(host);
  const old = deferred<WalletSnapshot>();
  host.read = () => old.promise;
  let pending!: Promise<void>;
  await act(async () => { pending = app.session.refresh(); });
  host.stop = async () => { throw new Error('Stop was not confirmed'); };
  await act(async () => { await app.session.disconnect(); });
  assert.equal(app.session.walletId, record.id);
  assert.match(app.session.error, /not confirmed/);
  host.read = async () => snapshot(record, 777);
  await act(async () => { await app.session.refresh(); });
  assert.equal(app.session.snapshot?.balance.totalSats, 777);
  assert.equal(app.session.error, '');
  await act(async () => { old.reject(new Error('An obsolete read failed')); await pending; });
  assert.equal(app.session.snapshot?.balance.totalSats, 777);
  assert.equal(app.session.error, '');
});

test('locking during manual refresh prevents another snapshot and stale flag writes', async () => {
  const host = new Host();
  const app = await mount(host);
  const reconnect = deferred<void>();
  host.reconnect = () => reconnect.promise;
  let pending!: Promise<void>;
  await act(async () => { pending = app.session.manualRefresh(); });
  await act(async () => { await app.session.disconnect(); });
  const snapshots = host.events.filter(item => item.startsWith('snapshot:')).length;
  await act(async () => { reconnect.resolve(); await pending; });
  assert.equal(app.session.client, null);
  assert.equal(app.session.refreshing, false);
  assert.equal(host.events.filter(item => item.startsWith('snapshot:')).length, snapshots);
});

test('a delayed network switch cannot change profile or selection after lock', async () => {
  const host = new Host([record, testRecord]);
  const app = await mount(host);
  const records = deferred<WalletRecord[]>();
  host.list = () => records.promise;
  let pending!: Promise<void>;
  await act(async () => {
    pending = app.session.switchNetwork({
      ...app.session.activeProfile, network: 'regtest',
      electrum: { host: 'regtest.local', port: 50001, tls: false },
    });
  });
  await act(async () => { await app.session.disconnect(); });
  await act(async () => { records.resolve([record, testRecord]); await pending; });
  assert.equal(app.session.client, null);
  assert.equal(app.session.activeProfile.network, 'mainnet');
  assert.equal(app.session.switching, false);
  assert.equal(host.events.includes(`start:${testRecord.id}`), false);
});

test('an explicit stop during creation targets only the wallet the user was viewing', async () => {
  const records = [record];
  const host = new Host(records);
  const creator = new Host(records);
  const created = deferred<CreatedWallet>();
  creator.provision = () => created.promise;
  const app = await mount(host, [creator]);
  let pending!: Promise<void>;
  await act(async () => { pending = app.session.createDefaultWallet(); });
  assert.equal(app.session.walletId, record.id);
  assert.equal(host.connection.walletId, record.id);
  await act(async () => { await app.session.disconnect(); });
  await act(async () => { created.resolve({ ...newRecord, mnemonic: PHRASE }); await pending; });
  assert.equal(app.session.client, null);
  assert.equal(app.session.walletId, '');
  assert.deepEqual(host.events.filter(event => event.startsWith('stop:')), [`stop:${record.id}`]);
  assert.equal(creator.events.some(event => event.startsWith('stop:')), false);
  assert.equal(sessionStore.getItem('chicory:host-selection')?.includes(newRecord.id), false);
});

test('closing the tab while creation completes leaves its server daemon running', async () => {
  const records: WalletRecord[] = [];
  const host = new Host(records);
  const creator = new Host(records);
  const created = deferred<CreatedWallet>();
  creator.provision = () => created.promise;
  const app = await mount(host, [creator]);
  let pending!: Promise<void>;
  await act(async () => { pending = app.session.createDefaultWallet(); });
  await app.unmount();
  created.resolve({ ...newRecord, mnemonic: PHRASE });
  await pending;
  assert.equal(creator.events.some(item => item.startsWith('stop:')), false);
  assert.equal(local.getItem(`chicory:backup-pending:${newRecord.id}`), 'true');
});

test('manual CreateSheet completion clears pending backup only on its acknowledged select', async () => {
  const records: WalletRecord[] = [];
  const host = new Host(records);
  const creator = new Host(records);
  const app = await mount(host, [creator]);
  let created!: CreatedWallet;
  await act(async () => { created = await app.session.client!.createWallet({ name: 'New wallet' }); });
  assert.equal(app.session.walletId, '');
  assert.equal(local.getItem(`chicory:backup-pending:${created.id}`), 'true');
  await act(async () => { await app.session.selectWallet(created, true); });
  assert.equal(app.session.walletId, created.id);
  assert.equal(app.session.rememberedSession?.backupPending, false);
  assert.equal(local.getItem(`chicory:backup-pending:${created.id}`), null);
});

test('a saved locked wallet waits for an explicit open instead of auto-starting on reload', async () => {
  sessionStore.setItem('chicory:host-selection', JSON.stringify({ walletId: record.id, locked: true }));
  const host = new Host();
  const reopen = new Host();
  const app = await mount(host, [reopen]);
  assert.equal(app.session.client, null);
  assert.equal(app.session.rememberedSession?.locked, true);
  assert.equal(host.events.some(item => item.startsWith('start:')), false);
  await act(async () => { await app.session.openWallet(); });
  assert.equal(app.session.walletId, record.id);
  assert.ok(reopen.events.includes(`snapshot:${record.id}`));
});

test('Welcome network setup never reopens a saved wallet from a different network', async () => {
  sessionStore.setItem('chicory:host-selection', JSON.stringify({ walletId: record.id, locked: true }));
  const host = new Host();
  const configured = new Host();
  const app = await mount(host, [configured]);
  await act(async () => {
    await app.session.openDevice({
      ...app.session.activeProfile, network: 'regtest',
      electrum: { host: 'regtest.local', port: 50001, tls: false },
    }, { existingOnly: true, walletId: record.id, prepared: true });
  });
  assert.equal(app.session.activeProfile.network, 'regtest');
  assert.equal(app.session.walletId, '');
  assert.ok(app.session.client);
  assert.equal(configured.events.some(item => item.startsWith('start:')), false);
});

test('switching a wallet with a pending read keeps both daemons running and discards the earlier read', async () => {
  const host = new Host([record, newRecord]);
  const app = await mount(host);
  const delayed = deferred<WalletSnapshot>();
  host.read = () => delayed.promise;
  let pending!: Promise<void>;
  await act(async () => { pending = app.session.refresh(); });
  host.read = null;
  await act(async () => { await app.session.selectWallet(newRecord); });
  await act(async () => { delayed.resolve(snapshot(record, 222)); await pending; });
  assert.equal(app.session.snapshot?.wallet.id, newRecord.id);
  assert.equal(app.session.snapshot?.balance.totalSats, 100);
  assert.equal(host.events.some(event => event.startsWith('stop:')), false);
  await act(async () => { await app.session.disconnect(); });
  assert.deepEqual(host.events.filter(event => event.startsWith('stop:')), [`stop:${newRecord.id}`]);
});

test('switching selects the same-seed wallet chosen by the host and keeps earlier wallets running', async () => {
  const separate = { ...testRecord, id: 'different-phrase', name: 'Other regtest' };
  for (const records of [[record, separate, testRecord], [record, separate], [record]]) {
    sessionStore.setItem('chicory:host-selection', JSON.stringify({ walletId: record.id }));
    const host = new Host(records);
    const app = await mount(host);
    await act(async () => { await app.session.switchNetwork({
      ...app.session.activeProfile, network: 'regtest', electrum: { host: 'regtest.local', port: 50001, tls: false },
    }); });
    assert.equal(app.session.walletId, testRecord.id);
    assert.equal(app.session.snapshot?.wallet.id, testRecord.id);
    assert.equal(app.session.rememberedSession?.backupPending, false);
    assert.deepEqual(host.events.filter(event => event.startsWith('network:')), [`network:${record.id}:regtest`]);
    assert.ok(!host.events.some(event => event.startsWith('stop:') || event === 'create'));
    await app.unmount();
    sessionStore.entries.clear();
    const freshTab = await mount(new Host(records));
    assert.equal(freshTab.session.walletId, testRecord.id);
    await freshTab.unmount();
  }
});

test('a quick switch accepts the hosted target configuration in a browser with no saved regtest server', async () => {
  const host = new Host([record, testRecord]);
  sessionStore.setItem('chicory:host-selection', JSON.stringify({ walletId: record.id }));
  const actual = { host: 'saved.local', port: 60401, tls: false };
  host.networkWallet = async (source, input) => {
    assert.equal(source, record.id);
    assert.equal(input.editServers, false);
    assert.equal(input.electrum.host, '');
    return { id: testRecord.id, electrum: actual, primaryUri: DEFAULT_PRIMARY_URI };
  };
  const app = await mount(host);
  await act(async () => { await app.session.switchNetwork({
    ...app.session.activeProfile, network: 'regtest', electrum: { host: '', port: 60401, tls: false },
  }, false); });
  assert.deepEqual(app.session.activeProfile.electrum, actual);
  assert.equal(app.session.walletId, testRecord.id);
});

test('a slow first snapshot leaves the selected network usable and a switch back ignores the late read', async () => {
  const host = new Host();
  const app = await mount(host);
  const mainnet = app.session.activeProfile;
  const late = deferred<WalletSnapshot>();
  host.read = () => late.promise;
  await act(async () => { await app.session.switchNetwork({
    ...mainnet, network: 'regtest', electrum: { host: 'regtest.local', port: 60401, tls: false },
  }); });
  assert.equal(app.session.walletId, testRecord.id);
  assert.equal(app.session.switching, false);
  assert.equal(app.session.snapshot, null);
  host.read = null;
  await act(async () => { await app.session.switchNetwork(mainnet); });
  await act(async () => { late.resolve(snapshot(testRecord, 707)); });
  assert.equal(app.session.snapshot?.wallet.id, record.id);
});

test('a denied network switch keeps the original wallet and a retry uses the same source', async () => {
  const host = new Host();
  const app = await mount(host);
  const next = { ...app.session.activeProfile, network: 'regtest' as const, electrum: { host: 'regtest.local', port: 60401, tls: false } };
  const resolve = host.networkWallet.bind(host);
  host.networkWallet = async () => { throw new Error('Add a primary for regtest.'); };
  await act(async () => { await assert.rejects(app.session.switchNetwork(next), /primary/); });
  assert.equal(app.session.walletId, record.id);
  assert.equal(app.session.snapshot?.wallet.id, record.id);
  assert.equal(app.session.activeProfile.network, 'mainnet');
  assert.match(app.session.switchError, /primary/);
  host.networkWallet = resolve;
  await act(async () => { await app.session.switchNetwork(next); });
  assert.equal(app.session.walletId, testRecord.id);
  assert.ok(host.events.includes('network:' + record.id + ':regtest'));
});

test('a returning wallet waiting for Electrum allows switching immediately and does not restart its daemon', async () => {
  const host = new Host([{ ...testRecord, status: 'waiting-electrum' }, record]);
  sessionStore.setItem('chicory:host-selection', JSON.stringify({ walletId: testRecord.id }));
  host.readyForSnapshot = async () => { throw new WalletError('Umbrel cannot reach the Electrum server.', 'WAITING_ELECTRUM'); };
  const app = await mount(host);
  assert.match(app.session.error, /cannot reach the Electrum/);
  assert.equal(app.session.connecting, false);
  assert.ok(!host.events.includes('start:' + testRecord.id));
  await act(async () => { await app.session.switchNetwork({
    ...app.session.activeProfile, network: 'mainnet', electrum: { host: 'test.invalid', port: 50002, tls: true },
  }); });
  assert.equal(app.session.walletId, record.id);
  assert.equal(app.session.error, '');
});

test('an explicit stop with a stale client selection leaves both daemons running', async () => {
  const host = new Host([record, newRecord]);
  const app = await mount(host);
  host.selectWallet(newRecord.id);
  await act(async () => { await app.session.disconnect(); });
  assert.match(app.session.error, /selected wallet changed/i);
  assert.equal(app.session.walletId, record.id);
  assert.equal(host.events.some(event => event.startsWith('stop:')), false);
});

test('losing the connection or pausing the browser session leaves the selected host daemon running', async () => {
  const host = new Host();
  const app = await mount(host);
  host.read = async () => { throw new Error('Connection lost'); };
  await act(async () => { await app.session.refresh(); });
  assert.match(app.session.error, /Connection lost/);
  await app.pause();
  assert.equal(app.session.client, null);
  assert.equal(host.events.some(event => event.startsWith('stop:')), false);
});

test('explicit demo mode uses only a DemoWalletClient and does not overwrite host selection', async () => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?demo' } });
  sessionStore.setItem('chicory:host-selection', 'saved-host-choice');
  const app = await mount(new Host(), [], {
    createHostClient: () => { throw new Error('Demo must never construct a host client'); },
    createDemoClient: () => new DemoWalletClient(),
  });
  assert.equal(app.session.client?.demo, true);
  assert.equal(sessionStore.getItem('chicory:host-selection'), 'saved-host-choice');
});

test('Umbrel defaults use the mobile primary and preserve custom profiles', async () => {
  const {
    DEFAULT_MAINNET_PRIMARY_URI, defaultPreferences, loadNetworkPreferences, saveNetworkPreferences,
  } = await import('../chicory/src/services/networks.ts');
  const preferences = defaultPreferences();
  assert.equal(preferences.profiles.mainnet.primaryUri, DEFAULT_MAINNET_PRIMARY_URI);
  // The Iroh link and the onion address wallet-core ships name the same node.
  assert.equal(parsePrimaryUri(DEFAULT_MAINNET_PRIMARY_URI).pubkey, parsePrimaryUri(DEFAULT_PRIMARY_URI).pubkey);
  assert.equal(parsePrimaryUri(DEFAULT_MAINNET_PRIMARY_URI).uri, DEFAULT_MAINNET_PRIMARY_URI);
  const customPrimary = '02' + 'a'.repeat(64) + '@node.example:9735';
  preferences.profiles.mainnet.primaryUri = customPrimary;
  await saveNetworkPreferences(preferences);
  assert.equal((await loadNetworkPreferences()).profiles.mainnet.primaryUri, customPrimary);
});

for (const [irohAvailable, expected] of [[false, 'onion'], [true, 'iroh'], [undefined, 'iroh']] as const) {
  test(`the first wallet is made on the default node's ${expected} address when the host says Iroh is ${irohAvailable ?? 'unknown'}`, async () => {
    const { DEFAULT_MAINNET_PRIMARY_URI } = await import('../chicory/src/services/networks.ts');
    // Start with a fresh browser profile.
    const Keychain = await import('./keychain.ts');
    await Keychain.resetGenericPassword({ service: 'com.beignet.wallet.network-profiles' });
    const records: WalletRecord[] = [];
    const host = new Host(records);
    const creator = new Host(records);
    for (const item of [host, creator])
      item.config = async () => ({ defaultNetwork: 'mainnet', irohAvailable } as unknown as HostConfig);
    const sent: (string | undefined)[] = [];
    creator.provision = async input => { sent.push(input?.primaryUri); return { ...newRecord, mnemonic: PHRASE }; };
    const app = await mount(host, [creator]);
    await act(async () => { await app.session.createDefaultWallet(); });
    // The request must reach the wallet host with its supported transport.
    assert.deepEqual(sent, [expected === 'onion' ? DEFAULT_PRIMARY_URI : DEFAULT_MAINNET_PRIMARY_URI]);
    await app.unmount();
  });
}
test('only the Iroh default gives way to the onion address, and only where Iroh cannot be dialled', async () => {
  const { DEFAULT_MAINNET_PRIMARY_URI, reachablePrimary } = await import('../chicory/src/services/networks.ts');
  assert.equal(reachablePrimary(DEFAULT_MAINNET_PRIMARY_URI, false), DEFAULT_PRIMARY_URI);
  assert.equal(reachablePrimary(DEFAULT_MAINNET_PRIMARY_URI, true), DEFAULT_MAINNET_PRIMARY_URI);
  const own = `${parsePrimaryUri(DEFAULT_PRIMARY_URI).pubkey}@iroh:${'c'.repeat(64)}`;
  assert.equal(reachablePrimary(own, false), own);
  assert.equal(reachablePrimary('', false), '');
});

test('a restored wallet stays in the picker until its owner chooses it', async () => {
  const restored = { ...record, status: 'restored' };
  const host = new Host([restored]);
  host.config = async () => ({ defaultNetwork: 'mainnet', firstWalletBackupPendingId: null } as unknown as HostConfig);
  const app = await mount(host);
  assert.equal(app.session.walletId, '');
  assert.deepEqual(app.session.wallets.map(w => w.id), [record.id]);
  await act(async () => { await app.session.openWallet({ restore: true }); await app.session.manualRefresh(); });
  assert.ok(!host.events.some(event => event.startsWith('resume:') || event.startsWith('start:')));
  await act(async () => { await app.session.selectWallet(restored); });
  assert.deepEqual(host.events.filter(event => /^resume:|^start:/.test(event)), [`resume:${record.id}`]);
});

test('a returning wallet labels original figures and gates payment calls until a fresh read', async () => {
  const host = new Host();
  const blocked = deferred<void>();
  host.read = async () => { await blocked.promise; return snapshot(record); };
  const at = Date.now() - 1000;
  const { balance } = snapshot(record, 777);
  const writes: number[] = [];
  let quotes = 0;
  host.quoteReceive = async () => { quotes++; throw new Error('fixture quote'); };
  const app = await mount(host, [], {
    createHostClient: () => host, createDemoClient: () => new DemoWalletClient(),
    warmBalance: async (wallet, saved) => {
      assert.equal(wallet.id, record.id);
      if (saved) { writes.push(saved.balance.totalSats); return null; }
      return { updatedAt: at, balance };
    },
  });
  assert.equal(app.session.initializing, false);
  assert.equal(app.session.showingLastBalance, true);
  assert.equal(app.session.snapshot?.balance.totalSats, 777);
  assert.equal(app.session.snapshot?.updatedAt, at);
  assert.equal(app.session.snapshot?.primary.connected, false);
  assert.deepEqual(app.session.snapshot?.activity, []);
  await assert.rejects(app.session.client!.quoteReceive(), { code: 'WALLET_OPENING' });
  await assert.rejects(app.session.client!.prepareSend({ request: 'not dispatched' }), { code: 'WALLET_OPENING' });
  assert.equal(quotes, 0);
  await act(async () => { blocked.resolve(); });
  assert.equal(app.session.showingLastBalance, false);
  assert.equal(app.session.snapshot?.balance.totalSats, 100);
  assert.deepEqual(writes, [100]);
  await assert.rejects(app.session.client!.quoteReceive(), /fixture quote/);
  assert.equal(quotes, 1);
});

test('what a channel on hold keeps is saved with the last figures, and only while there is some', async () => {
  const host = new Host();
  const saved: unknown[] = [];
  const figures = { totalSats: 100, availableSats: 10, pendingSats: 0, receivableSats: 10_000 };
  let heldSats: number | undefined = 90;
  host.read = async () => ({ ...snapshot(record), balance: { ...figures, ...(heldSats ? { heldSats } : {}), closingSats: 5 } as WalletSnapshot['balance'] });
  const app = await mount(host, [], {
    createHostClient: () => host, createDemoClient: () => new DemoWalletClient(),
    warmBalance: async (_wallet, view) => { if (view) saved.push(view.balance); return null; },
  });
  heldSats = undefined;
  await act(async () => { await app.session.refresh(); });
  assert.deepEqual(saved, [{ ...figures, heldSats: 90 }, figures]);
});

test('saved figures are read back with what was on hold, and refused when that is no amount', async () => {
  const fetched = globalThis.fetch;
  const balance = { totalSats: 100, availableSats: 10, pendingSats: 0, receivableSats: 10_000 };
  const answer = async (saved: object) => {
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, result: { updatedAt: 7, balance: saved } }));
    return warmBalanceRequest(record);
  };
  try {
    assert.deepEqual(await answer(balance), { updatedAt: 7, balance });
    assert.deepEqual(await answer({ ...balance, heldSats: 90 }), { updatedAt: 7, balance: { ...balance, heldSats: 90 } });
    for (const heldSats of [-1, 0.5, '90', null]) assert.equal(await answer({ ...balance, heldSats }), null);
  } finally { globalThis.fetch = fetched; }
});

test('late saved figures cannot replace a live reading, or appear after a lock', async () => {
  for (const lock of [false, true]) {
    const host = new Host();
    const cached = deferred<{ updatedAt: number; balance: WalletSnapshot['balance'] }>();
    const app = await mount(host, [], {
      createHostClient: () => host, createDemoClient: () => new DemoWalletClient(),
      warmBalance: (_wallet, view) => view ? Promise.resolve(null) : cached.promise,
    });
    if (lock) await act(async () => { await app.session.disconnect(); });
    await act(async () => { cached.resolve({ updatedAt: Date.now(), balance: snapshot(record, 777).balance }); });
    assert.equal(app.session.showingLastBalance, false);
    assert.equal(app.session.snapshot?.balance.totalSats, lock ? undefined : 100);
    await app.unmount();
    sessionStore.entries.clear();
  }
});

test('a hidden or restored wallet never requests its saved balance', async () => {
  const host = new Host([{ ...record, status: 'restored' }]);
  let reads = 0;
  const app = await mount(host, [], {
    createHostClient: () => host, createDemoClient: () => new DemoWalletClient(),
    warmBalance: async (_wallet, view) => { if (!view) reads++; return null; },
  });
  assert.equal(reads, 0);
  assert.equal(app.session.snapshot, null);
  await act(async () => { await app.session.selectWallet(host.records[0]); });
  assert.equal(reads, 0);
  assert.equal(app.session.showingLastBalance, false);
});

test('a stopped wallet is started once and waits for readiness before requesting its snapshot', async () => {
  const host = new Host([{ ...record, status: 'stopped' }]);
  const ready = deferred<boolean>();
  host.readyForSnapshot = () => ready.promise;
  const app = await mount(host);
  assert.deepEqual(host.events.filter(event => event.startsWith('start:')), ['start:wallet-1']);
  assert.ok(!host.events.some(event => event.startsWith('snapshot:')));
  await act(async () => ready.resolve(true));
  assert.equal(app.session.snapshot?.balance.totalSats, 100);
  assert.equal(app.session.connecting, false);
});

test('an opening wallet follows its existing start without issuing another start request', async () => {
  const host = new Host([{ ...record, status: 'starting' }]);
  const app = await mount(host);
  assert.ok(host.events.includes('ready'));
  assert.ok(!host.events.includes('start:wallet-1'));
  assert.equal(app.session.snapshot?.wallet.id, record.id);
});

test('the running wallet path overlaps list and config and uses the marker from that wallet list', async () => {
  const host = new Host();
  const list = deferred<WalletRecord[]>();
  host.list = () => list.promise;
  host.config = async () => ({ defaultNetwork: 'mainnet', firstWalletBackupPendingId: null } as HostConfig);
  const app = await mount(host);
  assert.ok(host.events.includes('config'), 'config starts before the list resolves');
  await act(async () => list.resolve([{ ...record, firstOpenBackupPending: true }]));
  assert.equal(app.session.rememberedSession?.backupPending, true);
  assert.equal(host.events.filter(event => event === 'config').length, 1);
  assert.ok(!host.events.includes('start:wallet-1'));
  assert.equal(app.session.snapshot?.wallet.id, record.id);
});

test('a live balance stays usable while the primary reconnects and the next read follows the peer', async () => {
  const host = new Host();
  const peer = deferred<boolean>();
  const keys: string[][] = [];
  host.hasConnectedPrimary = async (pubkeys) => { keys.push(pubkeys); return peer.promise; };
  const first = snapshot(record, 10);
  first.primary.connected = false;
  let read = first;
  host.read = async () => read;
  const app = await mount(host);
  assert.equal(app.session.connecting, false);
  assert.equal(app.session.showingLastBalance, false);
  assert.deepEqual(keys, [[DEFAULT_PRIMARY_URI.split('@')[0]]]);
  read = snapshot(record, 100);
  await act(async () => peer.resolve(true));
  assert.equal(app.session.snapshot?.primary.connected, true);
  assert.equal(app.session.snapshot?.balance.totalSats, 100);
});

test('an acknowledged daemon start recovers from NOT_RUNNING as soon as the manager is ready', async () => {
  const host = new Host();
  let first = true;
  host.read = async () => {
    if (first) { first = false; throw new WalletError('Still starting.', 'NOT_RUNNING'); }
    return snapshot(record, 500);
  };
  host.readyForSnapshot = async () => true;
  const app = await mount(host);
  assert.equal(app.session.snapshot?.balance.totalSats, 500);
  assert.equal(app.session.error, '');
  assert.equal(app.session.connecting, false);
});
