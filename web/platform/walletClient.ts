import { WalletClient, WalletError } from '@beignet/wallet-core';
import type { PaymentNote, PaymentNoteStore } from '../chicory/src/services/paymentNotes';
import type { ActivityStore, ElectrumServer, HostConfig, Network, WalletRecord } from '@beignet/wallet-core';

export interface UmbrelHostConfig extends HostConfig {
  irohAvailable?: boolean;
  firstWalletBackupPendingId?: string | null;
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
    }

    const response = await request(path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(related ? { 'x-chicory-related-wallet': '1' } : {}),
        ...(method === 'POST' && /^\/api\/wallets\/(?:first-open|[a-zA-Z0-9_-]{1,128}\/first-backup-saved)$/.test(path)
          ? { 'x-chicory-first-open': '1' } : {}),
        ...(/^\/api\/wallets\/[^/]+\/resume-restored$/.test(path) ? { 'x-chicory-backup': '1' } : {}),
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

export class UmbrelWalletClient extends WalletClient {
  // wallet-core's pinned runtime provides this transport method. Declaring its
  // existing signature lets host settings and stop actions use its response and
  // uncertain-result handling too, without duplicating payment transport code.
  declare protected _request: (
    path: string,
    method?: string,
    body?: unknown,
    readOnly?: boolean,
  ) => Promise<unknown>;

  constructor(options: HostWalletClientOptions = {}) {
    super(
      {
        url: TRANSPORT_ORIGIN,
        token: TRANSPORT_MARKER,
        ...(options.walletId ? { walletId: options.walletId } : {}),
      },
      {
        fetch: createSameOriginWalletFetch(options.fetch),
        now: options.now,
        store: options.store,
      },
    );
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
}

export function createHostWalletClient(
  options: HostWalletClientOptions = {},
): UmbrelWalletClient {
  return new UmbrelWalletClient(options);
}
