import { WalletClient, WalletError } from '@beignet/wallet-core';
import type { PaymentNote, PaymentNoteStore } from '../chicory/src/services/paymentNotes';
import type {
  ActivityStore,
  CreatedWallet,
  CreateWalletInput,
  ElectrumServer,
  HostConfig,
  Network,
  WalletRecord,
} from '@beignet/wallet-core';
import type {
  ChannelRecoveryAdapter,
  DetailedRecoveryStatus,
  GuardianCandidate,
  RecoveryChannelDetail,
  RecoveryMode,
  RecoveryRestoreResult,
  ResolvedGuardian,
  SelfCloseQuote,
} from '../chicory/src/services/recovery';

export interface UmbrelHostConfig extends HostConfig {
  irohAvailable?: boolean;
  firstWalletBackupPendingId?: string | null;
  fullBackupAvailable?: boolean;
  guardianHostingAvailable?: boolean;
  guardianRotationAvailable?: boolean;
  recoveryGuardians?: string[];
}

export interface PendingCreateRecovery {
  recoveryAutoApply?: boolean;
  recoveryMode?: RecoveryMode;
  recoveryGuardians?: string[];
}

// These satisfy wallet-core's remote-host connection shape. Neither value is a
// credential or a network destination: the injected transport consumes both.
const TRANSPORT_ORIGIN = 'http://127.0.0.1';
const TRANSPORT_MARKER = 'umbrel-session-cookie';

export interface HostWalletClientOptions {
  walletId?: string;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  store?: ActivityStore;
}

/** Keep wallet-core's request handling while using Umbrel's same-origin SSO. */
export function createSameOriginWalletFetch(
  request: typeof globalThis.fetch = globalThis.fetch,
  pending: PendingCreateRecovery = {},
): typeof globalThis.fetch {
  return async (input, init = {}) => {
    // WalletClient always supplies its synthetic origin plus an API path.
    // Reject other callers rather than forwarding cookies to an arbitrary URL.
    const url = new URL(String(input));
    if (
      url.origin !== TRANSPORT_ORIGIN ||
      url.username ||
      url.password ||
      url.hash ||
      !/^\/(?:api|wallets)\//.test(url.pathname)
    ) {
      throw new WalletError('Choose a valid wallet API path.', 'INVALID_URL');
    }

    let path = url.pathname + url.search;
    let method = init.method ?? 'GET';
    let body = init.body;
    const networkWallet = method === 'POST' && /^\/api\/wallets\/[a-zA-Z0-9_-]{1,128}\/network-wallet$/.test(path);
    let related = networkWallet;

    // The manager deliberately reveals phrases through POST rather than the
    // daemon GET route, so links and prefetches cannot retrieve them.
    const phrase = /^\/wallets\/([a-zA-Z0-9_-]{1,128})\/api\/mnemonic$/.exec(path);
    if (method === 'GET' && phrase) {
      path = `/api/wallets/${phrase[1]}/recovery-phrase`;
      method = 'POST';
      body = '{}';
    }

    // The manager's create route generates a seed even when given a mnemonic.
    // A restore must go through its separate import route, exactly once.
    if (method === 'POST' && path === '/api/wallets' && typeof body === 'string') {
      const inputBody = JSON.parse(body);
      related = inputBody.seedFrom !== undefined;
      if (Object.prototype.hasOwnProperty.call(inputBody, 'mnemonic')) {
        path = '/api/wallets/import';
      }
      if (
        pending.recoveryAutoApply !== undefined ||
        pending.recoveryMode !== undefined ||
        pending.recoveryGuardians !== undefined
      ) {
        const nextMode = pending.recoveryMode ?? inputBody.recoveryMode;
        body = JSON.stringify({
          ...inputBody,
          ...(nextMode !== undefined ? { recoveryMode: nextMode } : {}),
          ...(pending.recoveryGuardians !== undefined ? { recoveryGuardians: pending.recoveryGuardians } : {}),
          ...(pending.recoveryAutoApply === true && nextMode === 'peer-storage'
            ? { recoveryAutoApply: true }
            : {}),
        });
      }
    }

    const response = await request(path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(related ? { 'x-chicory-related-wallet': '1' } : {}),
        ...(method === 'POST' && /^\/api\/wallets\/(?:first-open|[a-zA-Z0-9_-]{1,128}\/first-backup-saved)$/.test(path)
          ? { 'x-chicory-first-open': '1' } : {}),
        ...(/^\/api\/wallets\/[^/]+\/(?:resume-restored|recovery\/adopt-capsule-guardians)$/.test(path)
          ? { 'x-chicory-backup': '1' } : {}),
        ...(/^\/api\/wallets\/[^/]+\/payment-notes\//.test(path) ? { 'x-chicory-notes': '1' } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body } : {}),
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: networkWallet ? AbortSignal.timeout(45_000) : init.signal,
    });
    if (method !== 'GET' || !/^\/wallets\/[^/]+\/api\/payments$/.test(url.pathname) || !response.ok)
      return response;
    const packet = await response.clone().json();
    if (packet?.ok === false || !Array.isArray(packet?.result)) return response;
    const rows = packet.result.map((payment: Record<string, unknown>) => {
      if (payment.direction !== 'OUTGOING' || payment.status !== 'COMPLETED' || payment.payAll ||
          payment.amountSemantics !== 'total-debit-including-fee') return payment;
      if (payment.feeSats == null) return payment;
      if (!Number.isSafeInteger(payment.amountSats) || !Number.isSafeInteger(payment.feeSats) ||
          (payment.feeSats as number) < 0 || (payment.feeSats as number) > (payment.amountSats as number))
        throw new WalletError('The wallet could not verify this payment amount and fee.', 'INVALID_RESPONSE');
      return { ...payment, debitSats: payment.amountSats,
        amountSats: (payment.amountSats as number) - (payment.feeSats as number),
        amountSemantics: 'recipient-amount' };
    });
    const headers = new Headers(response.headers);
    headers.delete('Content-Length'); headers.delete('Content-Encoding');
    return new Response(JSON.stringify({ ...packet, result: rows }), {
      status: response.status, statusText: response.statusText, headers,
    });
  };
}

export class UmbrelWalletClient extends WalletClient implements ChannelRecoveryAdapter {
  // wallet-core's pinned runtime provides this transport method. Declaring its
  // existing signature lets host settings and stop actions use its response and
  // uncertain-result handling too, without duplicating payment transport code.
  declare protected _request: (
    path: string,
    method?: string,
    body?: unknown,
    readOnly?: boolean,
  ) => Promise<unknown>;

  private readonly pendingCreate: PendingCreateRecovery;

  constructor(options: HostWalletClientOptions = {}) {
    const pending: PendingCreateRecovery = {};
    super(
      {
        url: TRANSPORT_ORIGIN,
        token: TRANSPORT_MARKER,
        ...(options.walletId ? { walletId: options.walletId } : {}),
      },
      {
        fetch: createSameOriginWalletFetch(options.fetch, pending),
        now: options.now,
        store: options.store,
      },
    );
    this.pendingCreate = pending;
  }

  override async createWallet(
    input?: CreateWalletInput & PendingCreateRecovery,
  ): Promise<CreatedWallet> {
    const { recoveryAutoApply, recoveryMode, recoveryGuardians, ...rest } = input ?? {};
    const hasRecovery =
      recoveryAutoApply !== undefined ||
      recoveryMode !== undefined ||
      recoveryGuardians !== undefined;
    if (!hasRecovery) return super.createWallet(rest);
    this.pendingCreate.recoveryAutoApply = recoveryAutoApply;
    this.pendingCreate.recoveryMode = recoveryMode;
    this.pendingCreate.recoveryGuardians = recoveryGuardians;
    try {
      return await super.createWallet(rest);
    } finally {
      this.pendingCreate.recoveryAutoApply = undefined;
      this.pendingCreate.recoveryMode = undefined;
      this.pendingCreate.recoveryGuardians = undefined;
    }
  }

  async networkWallet(sourceId: string, input: { network: Network; electrum: ElectrumServer; primaryUri: string; editServers: boolean }) {
    let result: { record?: Partial<WalletRecord> & { electrum?: ElectrumServer } } | null;
    try {
      result = await this._request('/api/wallets/' + encodeURIComponent(sourceId) + '/network-wallet', 'POST', input) as typeof result;
    } catch (cause) {
      if (cause instanceof WalletError && cause.code === 'RESULT_UNCERTAIN')
        throw new WalletError('Umbrel did not confirm the network switch. Reconnect and choose the network again.', 'NETWORK_ERROR');
      throw cause;
    }
    const record = result?.record;
    if (record?.network !== input.network || typeof record.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(record.id))
      throw new WalletError('The host could not confirm the wallet on this network.', 'INVALID_RESPONSE');
    if (!record.electrum || typeof record.electrum.host !== 'string' || !record.electrum.host ||
        !Number.isInteger(record.electrum.port) || typeof record.electrum.tls !== 'boolean')
      throw new WalletError('The host could not confirm the network server.', 'INVALID_RESPONSE');
    const { host, port, tls } = record.electrum;
    return { id: record.id, electrum: { host, port, tls }, primaryUri: record.lfbw?.primaryUri ?? input.primaryUri };
  }

  async ensureFirstWallet(input: { network: Network; electrum: ElectrumServer; primaryUri: string }): Promise<string | null> {
    const { network, electrum, primaryUri } = input;
    const result = await this._request('/api/wallets/first-open', 'POST', { network, electrum, primaryUri }) as {
      walletId?: unknown; backupPending?: unknown;
    } | null;
    if (result?.walletId === null && result.backupPending === false) return null;
    if (typeof result?.walletId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(result.walletId) && result.backupPending === true)
      return result.walletId;
    throw new WalletError('The host could not confirm the first wallet.', 'INVALID_RESPONSE');
  }

  async acknowledgeFirstWalletBackup(id: string): Promise<void> {
    if (this.connection.walletId !== id)
      throw new WalletError('Reopen the selected wallet to confirm its backup.', 'WALLET_CHANGED');
    await this._request(`/api/wallets/${encodeURIComponent(id)}/first-backup-saved`, 'POST', {});
  }

  async readyForSnapshot(): Promise<boolean> {
    const id = this.connection.walletId;
    if (!id) return false;
    const record = await this._request('/api/wallets/' + encodeURIComponent(id)) as {
      status?: string; healthy?: boolean; electrum?: ElectrumServer; lastStartError?: { message?: string };
    };
    if (record.status === 'waiting-electrum') {
      const server = record.electrum;
      const where = server ? ` at ${server.host}:${server.port}` : '';
      throw new WalletError(`Umbrel cannot reach the Electrum server${where}. It will retry automatically. You can change networks or edit the server in Settings.`, 'WAITING_ELECTRUM');
    }
    if (record.status === 'error') throw new WalletError(record.lastStartError?.message || 'The wallet could not start.', 'START_FAILED');
    return record.healthy === true;
  }

  async hasConnectedPrimary(pubkeys: string[]): Promise<boolean> {
    const connection = this.connection;
    if (!connection.walletId || !pubkeys.length) return false;
    const peers = await this._request('/wallets/' + encodeURIComponent(connection.walletId) + '/api/peers');
    return this.connection === connection && Array.isArray(peers) && peers.some(peer =>
      typeof peer?.pubkey === 'string' && pubkeys.includes(peer.pubkey.toLowerCase()) &&
      (peer.state === 'connected' || peer.state === 'ready' || peer.connected === true));
  }

  openPaymentNotes(wallet: Pick<WalletRecord, 'id' | 'network'>): PaymentNoteStore {
    const connection = this.connection;
    const path = `/api/wallets/${encodeURIComponent(wallet.id)}/payment-notes/${encodeURIComponent(wallet.network)}`;
    const checkSelection = () => {
      if (wallet.id !== connection.walletId || this.connection !== connection)
        throw new WalletError('Reopen the selected wallet to edit its notes.', 'WALLET_CHANGED');
    };
    const request = async (method: string, body?: unknown) => {
      checkSelection();
      const entries = await this._request(path, method, body);
      checkSelection();
      if (!Array.isArray(entries) || !entries.every(row => Array.isArray(row) && row.length === 2 &&
        typeof row[0] === 'string' && typeof row[1]?.text === 'string' &&
        (row[1].address === undefined || typeof row[1].address === 'string')))
        throw new WalletError('The wallet host returned unreadable private notes.', 'INVALID_RESPONSE');
      return new Map<string, PaymentNote>(entries as [string, PaymentNote][]);
    };
    return {
      read: () => request('GET'),
      save: (key, note) => request('PUT', { key, note }),
      move: moves => request('POST', { moves: [...moves] }),
    };
  }

  async resumeRestoredWallet(): Promise<void> {
    const id = this.connection.walletId;
    if (!id) throw new WalletError('Choose a restored wallet first.', 'NO_WALLET');
    await this._request(`/api/wallets/${encodeURIComponent(id)}/resume-restored`, 'POST', {});
  }

  async stopWallet(): Promise<void> {
    const id = this.connection.walletId;
    if (!id) throw new WalletError('Choose a wallet first.', 'NO_WALLET');
    await this._request(`/api/wallets/${encodeURIComponent(id)}/stop`, 'POST', {});
  }

  async updateWalletSettings({
    electrum,
  }: { electrum: ElectrumServer }): Promise<void> {
    const id = this.connection.walletId;
    if (!id) throw new WalletError('Choose a wallet first.', 'NO_WALLET');
    // A manager settings update can restart the daemon. Invalidate reviews and
    // reads already in flight before beginning it, including an uncertain PATCH.
    this.selectWallet(id);
    const connection = this.connection;
    await this._request(`/api/wallets/${encodeURIComponent(id)}`, 'PATCH', { electrum });
    if (this.connection !== connection) {
      throw new WalletError(
        'The selected wallet changed. Refresh before continuing.',
        'WALLET_CHANGED',
      );
    }
  }

  private requireWalletId(): string {
    const id = this.connection.walletId;
    if (!id) throw new WalletError('Choose a wallet first.', 'NO_WALLET');
    return id;
  }

  async getDetailedRecoveryStatus(): Promise<DetailedRecoveryStatus> {
    const id = this.requireWalletId();
    const [raw, record, cfg, liveChannels] = await Promise.all([
      this._request(`/wallets/${encodeURIComponent(id)}/api/recovery/status`, 'GET', undefined, true) as Promise<Record<string, any>>,
      this._request(`/api/wallets/${encodeURIComponent(id)}`, 'GET', undefined, true).catch(() => null) as Promise<Record<string, any> | null>,
      this._request('/api/config', 'GET', undefined, true).catch(() => null) as Promise<UmbrelHostConfig | null>,
      this._request(`/wallets/${encodeURIComponent(id)}/api/channels`, 'GET', undefined, true).catch(() => []) as Promise<Array<Record<string, any>>>,
    ]);
    const balanceById = new Map<string, { localBalanceSats?: number; capacitySats?: number }>();
    if (Array.isArray(liveChannels)) {
      for (const ch of liveChannels) {
        if (typeof ch?.channelId === 'string') {
          balanceById.set(ch.channelId, {
            localBalanceSats: typeof ch.localBalanceSats === 'number' ? ch.localBalanceSats : undefined,
            capacitySats: typeof ch.capacitySats === 'number' ? ch.capacitySats : undefined,
          });
        }
      }
    }
    const rawChannels = Array.isArray(raw?.node?.channels) ? raw.node.channels : [];
    const channels: RecoveryChannelDetail[] = rawChannels
      .filter((ch: Record<string, any>) => typeof ch?.channelId === 'string')
      .map((ch: Record<string, any>) => {
        const extra = balanceById.get(ch.channelId);
        return {
          channelId: ch.channelId,
          status: String(ch.status || 'unknown'),
          localBalanceSats: extra?.localBalanceSats,
          capacitySats: extra?.capacitySats,
          restoreRecencyUnproven: ch.restoreRecencyUnproven === true,
          reestablishRecencyUnproven: ch.reestablishRecencyUnproven === true,
          reestablishSecretMissing: ch.reestablishSecretMissing === true,
          restoreRevokedRisk: ch.restoreRevokedRisk === true,
          fundingUnidentified: ch.fundingUnidentified === true,
        };
      });
    const best = raw?.capsules?.best ?? null;
    const guardians = Array.isArray(record?.recovery?.guardians)
      ? record.recovery.guardians.filter((g: unknown): g is string => typeof g === 'string')
      : [];
    return {
      mode: (raw?.mode || record?.recovery?.mode || 'peer-storage') as RecoveryMode,
      state: (raw?.state || 'running') as DetailedRecoveryStatus['state'],
      importPending: raw?.importPending === true,
      importComplete: raw?.importComplete === true,
      autoApply: {
        enabled: raw?.autoApply?.enabled === true,
        phase: (raw?.autoApply?.phase || 'idle') as DetailedRecoveryStatus['autoApply']['phase'],
        lastReason: typeof raw?.autoApply?.lastReason === 'string' ? raw.autoApply.lastReason : null,
      },
      capsules: {
        candidates: Number(raw?.capsules?.candidates || 0),
        best: best
          ? {
              fromPeer: String(best.fromPeer || ''),
              channelCount: Number(best.channelCount || 0),
              writerEpoch: String(best.writerEpoch || '0'),
              latestSequence: String(best.latestSequence || '0'),
              guardians: Array.isArray(best.guardians) ? best.guardians : [],
            }
          : null,
      },
      guardians,
      guardianServe: record?.guardianServe === true,
      guardianHostingAvailable: cfg?.guardianHostingAvailable === true,
      guardianRotationAvailable: cfg?.guardianRotationAvailable === true,
      channels,
      heldChannels: channels.filter(
        (ch) =>
          (ch.restoreRecencyUnproven || ch.reestablishRecencyUnproven) &&
          !ch.restoreRevokedRisk,
      ),
    };
  }

  async adoptCapsuleGuardians(mode: 'quorum' | 'async-remote' = 'quorum'): Promise<void> {
    const id = this.requireWalletId();
    this.selectWallet(id);
    await this._request(`/api/wallets/${encodeURIComponent(id)}/recovery/adopt-capsule-guardians`, 'POST', { mode });
  }

  async restoreFromGuardians(): Promise<RecoveryRestoreResult> {
    const id = this.requireWalletId();
    return (await this._request(`/wallets/${encodeURIComponent(id)}/api/recovery/restore`, 'POST', {
      confirm: true,
    })) as RecoveryRestoreResult;
  }

  async restoreFromCapsule(unfenced = false): Promise<RecoveryRestoreResult> {
    const id = this.requireWalletId();
    return (await this._request(`/wallets/${encodeURIComponent(id)}/api/recovery/restore-capsule`, 'POST', {
      confirm: true,
      ...(unfenced ? { unfenced: true } : {}),
    })) as RecoveryRestoreResult;
  }

  async updateRecoverySettings(input: {
    recoveryMode?: RecoveryMode;
    recoveryGuardians?: string[];
    guardianServe?: boolean;
  }): Promise<void> {
    const id = this.requireWalletId();
    this.selectWallet(id);
    await this._request(`/api/wallets/${encodeURIComponent(id)}`, 'PATCH', input);
  }

  async rotateGuardians(guardians: string[]): Promise<{ generation?: string; retired?: number }> {
    const id = this.requireWalletId();
    return (await this._request(`/api/wallets/${encodeURIComponent(id)}/recovery/rotate`, 'POST', {
      guardians,
    })) as { generation?: string; retired?: number };
  }

  async resolveGuardian(uri: string): Promise<ResolvedGuardian> {
    return (await this._request('/api/recovery/resolve-guardian', 'POST', { uri })) as ResolvedGuardian;
  }

  async getGuardianCandidates(): Promise<GuardianCandidate[]> {
    const list = await this._request('/api/guardians/candidates', 'GET', undefined, true);
    return Array.isArray(list) ? (list as GuardianCandidate[]) : [];
  }

  async quoteSelfClose(channelId: string): Promise<SelfCloseQuote> {
    const id = this.requireWalletId();
    const addr = (await this._request(
      `/wallets/${encodeURIComponent(id)}/api/address?fresh=true`,
      'GET',
      undefined,
      true,
    )) as { address?: string };
    if (!addr?.address) {
      throw new WalletError('Could not generate a return address on this wallet.', 'INVALID_RESPONSE');
    }
    const quote = (await this._request(`/wallets/${encodeURIComponent(id)}/api/channel/close-quote`, 'POST', {
      channelId,
      address: addr.address,
      acceptStaleStateRisk: true,
    })) as Record<string, any>;
    const localSats = Number(quote?.localBalanceSats ?? quote?.localSats ?? 0);
    const feeSats = Number(quote?.feeSats ?? quote?.estimatedFeeSats ?? 0);
    const payoutSats = Number(quote?.payoutSats ?? quote?.outputSats ?? Math.max(0, localSats - feeSats));
    return { channelId, address: addr.address, localSats, feeSats, payoutSats };
  }

  async executeSelfClose(channelId: string, address: string): Promise<{ txid?: string }> {
    const id = this.requireWalletId();
    return (await this._request(`/wallets/${encodeURIComponent(id)}/api/channel/close`, 'POST', {
      channelId,
      address,
      acceptStaleStateRisk: true,
    })) as { txid?: string };
  }

  async getStaticChannelBackup(): Promise<{ encoded: string }> {
    const id = this.requireWalletId();
    return (await this._request(`/wallets/${encodeURIComponent(id)}/api/backup/scb`, 'GET', undefined, true)) as {
      encoded: string;
    };
  }

  async restoreStaticChannelBackup(encoded: string): Promise<{ recovering?: string[] }> {
    const id = this.requireWalletId();
    return (await this._request(`/wallets/${encodeURIComponent(id)}/api/restore/scb`, 'POST', {
      confirm: true,
      encoded,
    })) as { recovering?: string[] };
  }
}

export function createHostWalletClient(
  options: HostWalletClientOptions = {},
): UmbrelWalletClient {
  return new UmbrelWalletClient(options);
}
