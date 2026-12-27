import type { WalletRecord, WalletSnapshot } from '@beignet/wallet-core';

const SLOT = 'chicory:tab-view';
type Wallet = Pick<WalletRecord, 'id' | 'network'>;
type Sums = Pick<WalletSnapshot['balance'], 'totalSats' | 'availableSats' | 'pendingSats' | 'receivableSats' | 'heldSats'>;
export interface WarmBalance { balance: Sums; updatedAt: number }

/** The sums worth keeping: the four, and what a channel on hold keeps while there is one. */
export const warmSums = ({ totalSats, availableSats, pendingSats, receivableSats, heldSats }: Sums): Sums => ({
  totalSats, availableSats, pendingSats, receivableSats, ...(heldSats ? { heldSats } : {}),
});

/** WebCrypto's random generator also works on a plain HTTP Umbrel LAN origin. */
function tabHandle(): string | null {
  try {
    const current = sessionStorage.getItem(SLOT);
    if (current && /^[a-f0-9]{48}$/.test(current)) return current;
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const handle = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem(SLOT, handle);
    return handle;
  } catch { return null; }
}

export function forgetWarmBalances() {
  try { sessionStorage.removeItem(SLOT); } catch { /* No handle was available. */ }
}

/** Same-origin SSO transport, separate from the spending client and any remote controller. */
export async function warmBalanceRequest(wallet: Wallet, view?: WarmBalance): Promise<WarmBalance | null> {
  const handle = tabHandle();
  if (!handle) return null;
  const headers: Record<string, string> = { 'x-chicory-balance': '1', 'x-chicory-tab': handle };
  if (view) headers['Content-Type'] = 'application/json';
  const path = '/api/wallets/' + encodeURIComponent(wallet.id) + '/warm-balance/' + encodeURIComponent(wallet.network);
  const response = await fetch(path, {
    method: view ? 'PUT' : 'GET', cache: 'no-store', credentials: 'same-origin', redirect: 'error', headers,
    ...(view ? { body: JSON.stringify(view) } : {}),
  });
  if (view || !response.ok) return null;
  const { ok, result } = await response.json();
  if (ok !== true || !Number.isSafeInteger(result?.updatedAt) || result.updatedAt <= 0 ||
      !['totalSats', 'pendingSats', 'availableSats', 'receivableSats',
        ...(result.balance?.heldSats === undefined ? [] : ['heldSats'])].every(key =>
        Number.isSafeInteger(result.balance?.[key]) && result.balance[key] >= 0)) return null;
  return result;
}

export function warmSnapshot(wallet: WalletRecord, view: WarmBalance): WalletSnapshot {
  return {
    wallet, balance: view.balance, updatedAt: view.updatedAt, activity: [], notes: [], demo: false,
    primary: { uri: wallet.lfbw?.primaryUri ?? '', connected: false, setup: 'pending' },
  };
}
