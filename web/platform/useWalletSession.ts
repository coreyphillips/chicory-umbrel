import { useCallback, useEffect, useRef, useState } from 'react';
import { WalletError, type DemoWalletClient } from '@beignet/wallet-core';
import type {
  CreatedWallet, CreateWalletInput, Network, WalletClientInterface,
  WalletRecord, WalletSnapshot,
} from '@beignet/wallet-core';
import { createHostWalletClient, UmbrelWalletClient } from './walletClient.ts';
import type { UmbrelHostConfig } from './walletClient.ts';
import {
  defaultProfile, loadNetworkPreferences, reachablePrimary, saveNetworkPreferences, validateProfile,
} from '../chicory/src/services/networks.ts';
import type { NetworkProfile } from '../chicory/src/services/networks.ts';
import { forgetWarmBalances, warmBalanceRequest, warmSnapshot } from './warmBalance.ts';
import { BrowserDemoWallet } from './demoWallet.ts';
import { mergeSnapshot } from '../chicory/src/services/activityMerge.ts';

export type Tab = 'Wallet' | 'Activity' | 'Settings';
export const STALE_AFTER_MS = 45000;
export const RECOVERY_DEADLINE_MS = 60000;
export const errorMessage = (error: unknown): string => error instanceof Error
  ? error.message : 'The wallet could not complete this action.';
export function primaryPubkey(snapshot: WalletSnapshot | null | undefined): string {
  const value = snapshot?.wallet.lfbw?.primaryPubkey ?? snapshot?.wallet.lfbw?.primaryUri?.split('@')[0];
  return typeof value === 'string' && /^0[23][a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : '';
}
export interface WalletSessionView {
  tab: Tab; onTab: (tab: Tab) => void; onCloseSheet: () => void; paused?: boolean;
}
export interface SessionDependencies {
  createHostClient: () => UmbrelWalletClient;
  createDemoClient: () => DemoWalletClient;
  warmBalance?: typeof warmBalanceRequest;
}
interface OpenOptions {
  restore?: boolean; existingOnly?: boolean; walletId?: string;
  prepared?: boolean; backupPending?: boolean; allowEmpty?: boolean;
}
type Remembered = {
  mode: 'host'; network: Network; walletId?: string; locked: boolean;
  prepared?: boolean; backupPending?: boolean;
};
type Action = { generation: number };
type StartupWatch = 'engine' | 'primary' | 'channels' | null;

const stillStarting = (cause: unknown) => cause instanceof WalletError &&
  (cause.code === 'NOT_RUNNING' || cause.code === 'PROXY_ERROR');

function connected(read: WalletSnapshot) {
  return read.primaries?.length ? read.primaries.some(peer => peer.connected) : read.primary.connected;
}
const KEY = 'chicory:host-selection';
const BACKUP = 'chicory:backup-pending:';
const liveWalletMethods = new Set<PropertyKey>([
  'quoteMax', 'prepareSend', 'send', 'prepareDrain', 'cancelDrain',
  'quoteReceive', 'receive', 'importReceiveRequest', 'updatePrimary',
  'addPrimary', 'removePrimary', 'reorderPrimaries', 'setPrimariesThreshold',
]);
const factories: SessionDependencies = {
  createHostClient: createHostWalletClient,
  warmBalance: warmBalanceRequest,
  createDemoClient: () => new BrowserDemoWallet(),
};
function savedSelection(): { walletId?: string; locked?: boolean } {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? '{}');
    return {
      ...(typeof value?.walletId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value.walletId)
        ? { walletId: value.walletId } : {}),
      locked: value?.locked === true,
    };
  } catch { return {}; }
}
function remember(walletId: string, locked: boolean) {
  const value = JSON.stringify({ walletId, locked });
  // Open tabs keep their own selection. A new tab resumes the exact last wallet,
  // including when an older installation has several identities on one chain.
  try { sessionStorage.setItem(KEY, value); } catch { /* Optional tab preference. */ }
  try { localStorage.setItem(KEY, value); } catch { /* Optional browser preference. */ }
}
function pendingBackup(id: string): boolean {
  try { return localStorage.getItem(BACKUP + id) === 'true'; } catch { return true; }
}

/** Umbrel owns the engine and channel state. Unmounting only detaches the tab. */
export function useWalletSession(
  view: WalletSessionView,
  dependencies: SessionDependencies = factories,
) {
  const deps = useRef(dependencies);
  const demoMode = useRef(typeof location !== 'undefined' && new URLSearchParams(location.search).has('demo'));
  const mounted = useRef(true);
  const callbacks = useRef(view);
  callbacks.current = view;
  const [client, setClient] = useState<WalletClientInterface | null>(null);
  const current = useRef<WalletClientInterface | null>(null);
  const [wallets, setWallets] = useState<WalletRecord[]>([]);
  const [walletId, setWalletId] = useState('');
  const selectedId = useRef('');
  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);
  const hasLive = useRef(false);
  const [showingLastBalance, setShowingLastBalance] = useState(false);
  const [startupWatch, setStartupWatch] = useState<StartupWatch>(null);
  const [activeProfile, setActiveProfile] = useState(() => defaultProfile('mainnet'));
  const profile = useRef(activeProfile);
  const irohAvailable = useRef<boolean | undefined>(undefined);
  const firstWalletBackupPendingId = useRef<string | null>(null);
  const needsBackup = useCallback((id: string) =>
    !demoMode.current && (id === firstWalletBackupPendingId.current || pendingBackup(id)), []);
  const [rememberedSession, setRememberedSession] = useState<Remembered | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<Network | null>(null);
  const [networkEditor, setNetworkEditor] = useState(false);
  const [deviceVisible, setDeviceVisible] = useState(false);
  const [deviceHint, setDeviceHint] = useState(false);
  const [error, setError] = useState('');
  const [switchError, setSwitchError] = useState('');
  const generation = useRef(0);
  const action = useRef<Action | null>(null);
  const reading = useRef<object | null>(null);

  const setProfile = useCallback((value: NetworkProfile) => {
    profile.current = value; setActiveProfile(value);
  }, []);
  const begin = useCallback((replace = false): Action => {
    if (action.current && !replace)
      throw new WalletError('Wait for the current wallet action to finish.', 'ACTION_IN_PROGRESS');
    const token = { generation: ++generation.current };
    action.current = token; reading.current = null;
    setConnecting(false); setSelecting(false); setRefreshing(false);
    setClosing(false); setSwitching(false); setSwitchTarget(null);
    return token;
  }, []);
  const valid = useCallback((token: Action, adapter?: WalletClientInterface) =>
    mounted.current && action.current === token && generation.current === token.generation &&
      (!adapter || current.current === adapter), []);
  const finish = useCallback((token: Action) => {
    // An old operation cannot release a newer operation's latch or flags.
    if (!mounted.current || action.current !== token) return;
    action.current = null;
    setConnecting(false); setSelecting(false); setRefreshing(false);
    setClosing(false); setSwitching(false); setSwitchTarget(null);
    setInitializing(false);
  }, []);
  const makeRaw = useCallback((): WalletClientInterface => demoMode.current
    ? deps.current.createDemoClient() : deps.current.createHostClient(), []);

  // Save only four confirmed sums. Activity, invoices and addresses stay out of the cache.
  const land = useCallback((read: WalletSnapshot) => {
    if (read.wallet.id !== selectedId.current || read.wallet.network !== profile.current.network) return;
    hasLive.current = true;
    setStartupWatch(watch => watch === 'engine' || watch === 'primary'
      ? (connected(read) ? 'channels' : 'primary') : watch);
    setShowingLastBalance(false);
    setSnapshot(old => old?.wallet.id === read.wallet.id && old.wallet.network === read.wallet.network
      ? mergeSnapshot(old, read) : read);
    if (!demoMode.current && !read.demo) {
      const { totalSats, availableSats, pendingSats, receivableSats } = read.balance;
      void deps.current.warmBalance?.(read.wallet, {
        balance: { totalSats, availableSats, pendingSats, receivableSats }, updatedAt: read.updatedAt,
      }).catch(() => {});
    }
  }, []);

  const clearRead = useCallback(() => {
    hasLive.current = false;
    setStartupWatch(null);
    setShowingLastBalance(false);
    setSnapshot(null);
  }, []);

  const activate = useCallback(async (
    adapter: WalletClientInterface, wallet: WalletRecord, backup: boolean, token: Action, manual = false,
  ) => {
    if (!valid(token, adapter)) return;
    // selectWallet invalidates any reviews and reads for the previous selection.
    // Independently supervised host daemons keep receiving for other clients.
    adapter.selectWallet(wallet.id);
    clearRead(); setError('');
    selectedId.current = wallet.id; setWalletId(wallet.id);
    setWallets(old => [...old.filter(item => item.id !== wallet.id), wallet]);
    if (profile.current.network !== wallet.network) setProfile(defaultProfile(wallet.network));
    setRememberedSession({ mode: 'host', network: wallet.network, walletId: wallet.id, locked: false, backupPending: backup });
    setDeviceHint(true);
    if (!demoMode.current) remember(wallet.id, false);
    callbacks.current.onCloseSheet(); callbacks.current.onTab('Wallet');
    if (!demoMode.current && wallet.status !== 'restored') {
      void deps.current.warmBalance?.(wallet).then(view => {
        if (view && !hasLive.current && mounted.current && generation.current === token.generation &&
            current.current === adapter && adapter.connection.walletId === wallet.id &&
            selectedId.current === wallet.id && profile.current.network === wallet.network) {
          setSnapshot(warmSnapshot(wallet, view));
          setShowingLastBalance(true);
        }
      }).catch(() => {});
    }
    // A supervised Umbrel wallet often already serves other clients. Attach
    // directly; if it stopped since the list was read, start it once below.
    const selected = () => mounted.current && generation.current === token.generation &&
      current.current === adapter && selectedId.current === wallet.id;
    const start = async () => {
      const hosted = adapter instanceof UmbrelWalletClient;
      const alreadyRunning = hosted && wallet.status === 'running';
      const alreadyStarting = !manual && hosted && ['starting', 'waiting-electrum'].includes(wallet.status);
      if (manual && wallet.status === 'restored' && hosted) await adapter.resumeRestoredWallet();
      else if (!alreadyRunning && !alreadyStarting) await adapter.startWallet();
      if (!selected()) return;
      if (!alreadyRunning && hosted) {
        setStartupWatch('engine');
        return;
      }
      try {
        const read = await adapter.snapshot();
        if (selected() && read.wallet.id === wallet.id) {
          land(read); setError('');
          if (hosted && !connected(read)) setStartupWatch('primary');
        }
      } catch (cause) {
        if (!stillStarting(cause)) throw cause;
        if (!selected()) return;
        if (alreadyRunning) await adapter.startWallet();
        if (selected()) setStartupWatch('engine');
      }
    };
    // Once the owner has selected a hosted wallet, connecting its daemon
    // must not hold the switch, including on a reload of an offline network.
    if (adapter instanceof UmbrelWalletClient && !manual) {
      void start().catch(cause => { if (selected()) setError(errorMessage(cause)); });
    } else await start();
  }, [clearRead, land, setProfile, valid]);

  const wrapClient = useCallback((raw: WalletClientInterface): WalletClientInterface => {
    let exposed: WalletClientInterface;
    const create = async (input?: CreateWalletInput): Promise<CreatedWallet> => {
      if (current.current !== exposed || !mounted.current)
        throw new WalletError('Reopen the wallet before creating one.', 'WALLET_CHANGED');
      const token = begin();
      setSelecting(true); setError('');
      // Creation gets its own client. Its automatic core selection cannot
      // change the displayed wallet or invalidate a newer session's requests.
      const creator = makeRaw();
      try {
        const created = await creator.createWallet(input);
        if (!demoMode.current && typeof created.mnemonic === 'string') {
          try { localStorage.setItem(BACKUP + created.id, 'true'); }
          catch { /* The current session still requires acknowledgement. */ }
        }
        if (!valid(token, exposed)) {
          throw new WalletError('The selected wallet changed. Reopen the wallet to continue.', 'WALLET_CHANGED');
        }
        const { mnemonic: _phrase, warnings: _warnings, ...record } = created;
        setWallets(old => [...old.filter(item => item.id !== record.id), record]);
        setDeviceHint(true);
        if (!demoMode.current) remember(record.id, false);
        return created;
      } finally { finish(token); }
    };
    exposed = new Proxy(raw, {
      get(target, property) {
        if (property === 'createWallet') return create;
        const value = Reflect.get(target, property, target);
        if (liveWalletMethods.has(property)) {
          return (...args: unknown[]) => {
            if (current.current !== exposed || !hasLive.current || selectedId.current !== target.connection.walletId)
              return Promise.reject(new WalletError('Wait for a fresh wallet balance before continuing.', 'WALLET_OPENING'));
            return Reflect.apply(value, target, args);
          };
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return exposed;
  }, [begin, finish, makeRaw, valid]);

  const selectWallet = useCallback(async (
    wallet: WalletRecord, created = false,
    backup = !created && needsBackup(wallet.id),
  ) => {
    const adapter = current.current;
    if (!adapter) throw new WalletError('Open the wallet host first.', 'NO_WALLET');
    const token = begin();
    setSelecting(true); setConnecting(true); setError('');
    try {
      // The shared CreateSheet calls onCreated only after its backup control.
      if (created && !backup && !demoMode.current) localStorage.removeItem(BACKUP + wallet.id);
      await activate(adapter, wallet, backup, token, true);
    } catch (cause) { if (valid(token, adapter)) setError(errorMessage(cause)); throw cause; }
    finally { finish(token); }
  }, [activate, begin, finish, needsBackup, valid]);

  const connect = useCallback(async (
    input?: NetworkProfile | { restore?: boolean }, options: OpenOptions = {}, automatic = false,
  ) => {
    const token = begin();
    setConnecting(true); setError('');
    const configured = input && 'network' in input ? input : undefined;
    const restoring = options.restore === true || (input && 'restore' in input && input.restore === true);
    try {
      if (configured) validateProfile(configured, true);
      const adapter = current.current ?? wrapClient(makeRaw());
      const [listed, preferences, initialConfig] = await Promise.all([
        adapter.listWallets(), loadNetworkPreferences(), adapter.getConfig(),
      ]);
      if (!valid(token)) return;
      let config: UmbrelHostConfig = initialConfig;
      // Hosts before the per-wallet marker only publish it in config. Read
      // again after their list to cover a first open racing in another tab.
      if (config.firstWalletBackupPendingId !== undefined && listed.some(wallet => wallet.firstOpenBackupPending === undefined)) {
        config = await adapter.getConfig();
        if (!valid(token)) return;
      }
      irohAvailable.current = config.irohAvailable;
      firstWalletBackupPendingId.current = listed.every(wallet => wallet.firstOpenBackupPending !== undefined)
        ? listed.find(wallet => wallet.firstOpenBackupPending)?.id ?? null
        : config.firstWalletBackupPendingId ?? null;
      const saved = demoMode.current ? {} : savedSelection();
      const hostProfile = (network: Network): NetworkProfile => ({
        ...preferences.profiles[network],
        ...(config.defaultElectrum && network === (config.defaultNetwork ?? preferences.selectedNetwork)
          ? { electrum: config.defaultElectrum } : {}),
      });
      let records = listed;
      if (adapter instanceof UmbrelWalletClient && !demoMode.current && !configured && !restoring &&
          !options.existingOnly && !options.walletId && !saved.locked && !records.length &&
          config.firstWalletBackupPendingId !== undefined) {
        const first = hostProfile(config.defaultNetwork ?? preferences.selectedNetwork);
        // Networks without a default primary or Electrum server still need setup.
        if (first.primaryUri && first.electrum.host.trim()) {
          const pendingId = await adapter.ensureFirstWallet({
            network: first.network, electrum: first.electrum,
            primaryUri: reachablePrimary(first.primaryUri, config.irohAvailable),
          });
          if (!valid(token)) return;
          firstWalletBackupPendingId.current = pendingId;
          records = await adapter.listWallets();
          if (!valid(token)) return;
        }
      }
      const requested = options.walletId ?? saved.walletId;
      const candidates = records.filter(item => item.status !== 'restored' && (!configured || item.network === configured.network));
      const selected = candidates.find(item => item.id === requested) ??
        candidates.find(item => item.network === (configured?.network ?? preferences.selectedNetwork)) ??
        (configured ? undefined : candidates[0]);
      const network = configured?.network ?? selected?.network ?? config.defaultNetwork ?? preferences.selectedNetwork;
      setProfile(configured ?? hostProfile(network));
      setWallets(records); setDeviceHint(records.length > 0);
      setNetworkEditor(false); setDeviceVisible(false);
      if (automatic && saved.locked && selected) {
        current.current = null; setClient(null); selectedId.current = ''; setWalletId(''); clearRead();
        setRememberedSession({ mode: 'host', network: selected.network, walletId: selected.id, locked: true });
        return;
      }
      current.current = adapter; setClient(adapter);
      if (restoring || !selected) {
        selectedId.current = ''; setWalletId(''); clearRead(); setRememberedSession(null);
        callbacks.current.onCloseSheet();
        return;
      }
      const backup = selected.id === firstWalletBackupPendingId.current || (options.backupPending ?? needsBackup(selected.id));
      await activate(adapter, selected, backup, token);
    } catch (cause) {
      if (valid(token)) setError(errorMessage(cause));
      if (!automatic) throw cause;
    }
    finally { finish(token); }
  }, [activate, begin, clearRead, finish, makeRaw, needsBackup, setProfile, valid, wrapClient]);
  const openWallet = useCallback(async (
    input?: NetworkProfile | { restore?: boolean }, options?: OpenOptions,
  ) => connect(input, options), [connect]);
  const openDevice = openWallet;

  const refresh = useCallback(async () => {
    const adapter = current.current;
    const id = selectedId.current;
    if (!adapter || !id || adapter.connection.walletId !== id || reading.current || action.current) return;
    const at = generation.current;
    const token = {};
    reading.current = token;
    const stillCurrent = () => mounted.current && reading.current === token &&
      generation.current === at && current.current === adapter && selectedId.current === id &&
      adapter.connection.walletId === id;
    try {
      const read = await adapter.snapshot();
      if (stillCurrent() && read.wallet.id === id) {
        land(read); setError('');
      }
    } catch (cause) { if (stillCurrent()) setError(errorMessage(cause)); }
    finally { if (reading.current === token) reading.current = null; }
  }, [land]);
  useEffect(() => {
    if (!client || !walletId || startupWatch === 'engine') return;
    const wake = () => { if (document.visibilityState === 'visible') void refresh(); };
    const timer = setInterval(wake, 12000);
    document.addEventListener('visibilitychange', wake);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', wake); };
  }, [client, walletId, refresh, startupWatch]);

  // Once the engine serves a live balance, only check its peers while the
  // primary connects. Fetching a whole snapshot on every tick fans out into
  // more than a dozen requests. A connected primary triggers a fresh read
  // immediately, then two more as the Lightning channels become usable.
  const primaryKeys = snapshot?.primaries?.length
    ? snapshot.primaries.map(peer => peer.pubkey.toLowerCase()).join(',')
    : primaryPubkey(snapshot);
  useEffect(() => {
    if (!startupWatch || !walletId || !(client instanceof UmbrelWalletClient)) return;
    if (startupWatch === 'primary' && !primaryKeys) return;
    const keys = primaryKeys.split(',');
    const began = Date.now();
    let waitingForServer = false;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const selected = () => active && current.current === client && selectedId.current === walletId &&
      client.connection.walletId === walletId;
    const visible = () => document.visibilityState === 'visible' && !action.current;
    if (startupWatch === 'channels') {
      let reads = 0;
      const settle = async () => {
        if (!selected()) return;
        if (visible()) await refresh();
        if (!selected()) return;
        if (++reads === 2) setStartupWatch(null);
        else timer = setTimeout(settle, 4500);
      };
      timer = setTimeout(settle, 1500);
    } else {
      const poll = async () => {
        if (!selected()) return;
        if (!waitingForServer && Date.now() - began >= 150_000) {
          if (startupWatch === 'engine') setError('The wallet is still starting. Refresh to check again.');
          setStartupWatch(null);
          return;
        }
        try {
          if (visible()) {
            const ready = startupWatch === 'engine'
              ? await client.readyForSnapshot()
              : await client.hasConnectedPrimary(keys);
            if (ready && selected() && visible()) await refresh();
          }
        } catch (cause) {
          // Network interruptions can clear before the normal 12-second poll.
          if (selected() && cause instanceof WalletError && cause.code === 'WAITING_ELECTRUM') {
            waitingForServer = true;
            setError(errorMessage(cause));
          }
          if (selected() && cause instanceof WalletError && cause.code === 'START_FAILED') {
            setError(errorMessage(cause)); setStartupWatch(null); return;
          }
        }
        if (selected()) timer = setTimeout(poll, waitingForServer ? 3000 : Date.now() - began < 10_000 ? 300 : 1000);
      };
      void poll();
    }
    return () => { active = false; clearTimeout(timer); };
  }, [startupWatch, client, walletId, primaryKeys, refresh]);

  const manualRefresh = useCallback(async () => {
    const adapter = current.current;
    const id = selectedId.current;
    if (!adapter || !id) return;
    const token = begin();
    setRefreshing(true); setError('');
    try {
      await adapter.startWallet();
      if (!valid(token, adapter)) return;
      await adapter.refreshWallet();
      if (!valid(token, adapter)) return;
      const read = await adapter.snapshot();
      if (valid(token, adapter) && selectedId.current === id && read.wallet.id === id)
        land(read);
    } catch (cause) { if (valid(token, adapter)) setError(errorMessage(cause)); }
    finally { finish(token); }
  }, [begin, finish, land, valid]);
  const createDefaultWallet = useCallback(async () => {
    const adapter = current.current;
    if (!adapter) return;
    const at = generation.current;
    try {
      const selected = profile.current;
      const created = await adapter.createWallet({
        name: 'My wallet', network: selected.network,
        primaryUri: reachablePrimary(selected.primaryUri, irohAvailable.current), electrum: selected.electrum,
      });
      if (!mounted.current || generation.current !== at + 1 || current.current !== adapter) return;
      const { mnemonic: _phrase, warnings: _warnings, ...record } = created;
      await selectWallet(record, true, !demoMode.current);
    } catch (cause) {
      if (mounted.current && generation.current === at + 1 && current.current === adapter)
        setError(errorMessage(cause));
    }
  }, [selectWallet]);

  const switchNetwork = useCallback(async (next: NetworkProfile, editServers = true) => {
    try { validateProfile(next, editServers); }
    catch (cause) { setSwitchError(errorMessage(cause)); throw cause; }
    const token = begin();
    setSwitching(true); setSwitchTarget(next.network); setSwitchError('');
    try {
      const adapter = current.current ?? wrapClient(makeRaw());
      const sourceId = selectedId.current || adapter.connection.walletId || savedSelection().walletId;
      const preferences = await loadNetworkPreferences();
      if (!valid(token)) return;
      let targetId: string | null = null;
      let destination = next;
      if (sourceId && adapter instanceof UmbrelWalletClient) {
        const target = await adapter.networkWallet(sourceId, {
          network: next.network, electrum: next.electrum, editServers,
          primaryUri: reachablePrimary(next.primaryUri, irohAvailable.current),
        });
        if (!valid(token)) return;
        targetId = target.id;
        destination = { ...next, electrum: target.electrum, primaryUri: target.primaryUri };
      }
      let records = await adapter.listWallets();
      if (!valid(token)) return;
      if (!records.length && !targetId && adapter instanceof UmbrelWalletClient) {
        await adapter.ensureFirstWallet({
          network: next.network, electrum: next.electrum,
          primaryUri: reachablePrimary(next.primaryUri, irohAvailable.current),
        });
        if (!valid(token)) return;
        records = await adapter.listWallets();
        if (!valid(token)) return;
      }
      const eligible = records.filter(item => item.network === next.network && item.status !== 'restored');
      const selected = targetId ? eligible.find(item => item.id === targetId) : eligible[0];
      if (targetId && !selected) throw new WalletError('The selected network wallet is unavailable.', 'WALLET_CHANGED');
      preferences.selectedNetwork = next.network;
      preferences.profiles[next.network] = destination;
      await saveNetworkPreferences(preferences);
      if (!valid(token)) return;
      current.current = adapter; setClient(adapter);
      setProfile(destination); setWallets(records); setNetworkEditor(false);
      if (selected) {
        if (selected.firstOpenBackupPending) firstWalletBackupPendingId.current = selected.id;
        await activate(adapter, selected, needsBackup(selected.id), token);
      } else {
        selectedId.current = ''; setWalletId(''); clearRead(); setRememberedSession(null);
        if (!demoMode.current) remember('', false);
        callbacks.current.onCloseSheet();
      }
    } catch (cause) { if (valid(token)) setSwitchError(errorMessage(cause)); throw cause; }
    finally { finish(token); }
  }, [activate, begin, clearRead, finish, makeRaw, needsBackup, setProfile, valid, wrapClient]);

  const leave = useCallback(async (stopSelected: boolean) => {
    // A stop or local lock can overtake a slow connection, create, read or switch.
    const token = begin(true);
    const adapter = current.current;
    const id = selectedId.current;
    setClosing(true);
    try {
      if (!adapter) return;
      if (stopSelected && id && adapter instanceof UmbrelWalletClient) {
        if (adapter.connection.walletId !== id)
          throw new WalletError('The selected wallet changed. Reopen it before stopping it.', 'WALLET_CHANGED');
        await adapter.stopWallet();
      }
      if (!valid(token, adapter)) return;
      if (!demoMode.current) {
        forgetWarmBalances();
        if (stopSelected) remember(id, true);
      }
      current.current = null; setClient(null); selectedId.current = ''; setWalletId(''); clearRead();
      setRememberedSession(old => old ? { ...old, locked: true } : null);
      callbacks.current.onCloseSheet(); setError('');
    } catch (cause) {
      // An unconfirmed stop keeps the wallet visible. The released read latch
      // permits a fresh poll instead of falsely claiming successful lock.
      if (valid(token, adapter ?? undefined)) setError(errorMessage(cause));
    } finally { finish(token); }
  }, [begin, clearRead, finish, valid]);
  const disconnect = useCallback(() => leave(true), [leave]);
  const acknowledgeBackup = useCallback(async () => {
    const id = selectedId.current;
    const adapter = current.current;
    if (!id) return;
    if (firstWalletBackupPendingId.current === id && adapter instanceof UmbrelWalletClient) {
      try { await adapter.acknowledgeFirstWalletBackup(id); }
      catch (cause) {
        if (mounted.current && current.current === adapter && selectedId.current === id) setError(errorMessage(cause));
        return;
      }
      if (firstWalletBackupPendingId.current === id) firstWalletBackupPendingId.current = null;
      if (!mounted.current || current.current !== adapter || selectedId.current !== id) return;
      setError('');
    } else if (!demoMode.current) {
      try { localStorage.removeItem(BACKUP + id); }
      catch { setError('The browser could not remember the backup acknowledgement.'); return; }
    }
    setRememberedSession(old => old?.walletId === id ? { ...old, backupPending: false } : old);
  }, []);
  const retrySetup = useCallback(async () => {
    const adapter = current.current;
    if (!adapter || !selectedId.current) return;
    const token = begin();
    setRefreshing(true); setError('');
    try {
      await adapter.retrySetup();
      if (!valid(token, adapter)) return;
      const read = await adapter.snapshot();
      if (valid(token, adapter) && read.wallet.id === selectedId.current)
        land(read);
    } catch (cause) { if (valid(token, adapter)) setError(errorMessage(cause)); }
    finally { finish(token); }
  }, [begin, finish, land, valid]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      action.current = null; reading.current = null; current.current = null;
    };
  }, []);
  useEffect(() => {
    if (view.paused) { if (current.current || action.current) void leave(false); }
    else void connect(undefined, {}, true).catch(() => {});
  }, [view.paused, connect, leave]);

  return {
    client, wallets, walletId, snapshot, activeProfile, rememberedSession, deviceHint,
    initializing: initializing && !showingLastBalance, showingLastBalance, connecting: connecting || (startupWatch === 'engine' && !error), selecting, refreshing, closing, erasing: false,
    switching, switchTarget, switchError, networkEditor, deviceVisible, error,
    setError, setSwitchError, setNetworkEditor, setDeviceVisible, refresh, manualRefresh,
    retrySetup, selectWallet, openDevice, openWallet, createDefaultWallet,
    switchNetwork, disconnect, acknowledgeBackup,
    eraseDevice: undefined,
  };
}
