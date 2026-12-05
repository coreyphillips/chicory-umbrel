import type { WalletRecord } from '@beignet/wallet-core';
import { createContext, useState } from 'react';

interface ReceiptPreference {
  enabled: boolean;
  setEnabled(enabled: boolean): void;
}

export const HostedSettings = createContext<{
  wallets: WalletRecord[];
  selectWallet(wallet: WalletRecord): void;
  onRestored(): void;
  receipts: ReceiptPreference | null;
} | null>(null);

function readPreference(key: string | null) {
  try { return key !== null && localStorage.getItem(key) === 'true'; }
  catch { return false; }
}

export function useReceiptPreference(network?: string, walletId?: string): ReceiptPreference | null {
  const key = network && walletId ? `chicory:receipt-alerts:${network}:${walletId}` : null;
  const [preference, setPreference] = useState(() => ({ key, enabled: readPreference(key) }));
  if (key !== preference.key) {
    setPreference({ key, enabled: readPreference(key) });
    return null;
  }
  if (!key) return null;
  return {
    enabled: preference.enabled,
    setEnabled(enabled) {
      setPreference({ key, enabled });
      try {
        if (enabled) localStorage.setItem(key, 'true');
        else localStorage.removeItem(key);
      } catch { /* The preference still applies while this wallet is open. */ }
    },
  };
}
