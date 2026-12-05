import { getGenericPassword, setGenericPassword } from './keychain.ts';
import { phoneAdmin } from './phoneAdmin.ts';

export type AmountFormat = 'sats' | 'symbol' | 'btc';

const service = 'com.beignet.wallet.balance-face';
const path = '/api/amount-format';
export const pendingFormatKey = 'chicory:pending-amount-format';
const demoKey = 'chicory:demo-amount-format';
const demo = () => document.documentElement.dataset.demo === 'true';
const valid = (value: unknown): value is AmountFormat => value === 'sats' || value === 'symbol' || value === 'btc';
let queued = Promise.resolve();
let retry: ReturnType<typeof setTimeout> | undefined;
const memory = new Map<string, AmountFormat | null>();

function readStored(key: string): AmountFormat | null {
  if (memory.has(key)) return memory.get(key) ?? null;
  try {
    const value = localStorage.getItem(key);
    return valid(value) ? value : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: AmountFormat | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    memory.delete(key);
  } catch { memory.set(key, value); }
}

async function cached(): Promise<AmountFormat | null> {
  if (demo()) return readStored(demoKey);
  const saved = await getGenericPassword({ service }).catch(() => false as const);
  return saved && valid(saved.password) ? saved.password : null;
}

export async function cachedAmountFormat(): Promise<AmountFormat> {
  return (demo() ? null : readStored(pendingFormatKey)) ?? await cached() ?? 'symbol';
}

function cache(value: AmountFormat) {
  return setGenericPassword('beignet-balance-face', value, { service }).catch(() => {});
}

async function host(format?: AmountFormat, onlyIfUnset = false) {
  const result = await phoneAdmin<{format: AmountFormat | null}>(path, format ? 'PUT' : 'GET',
    format ? { format, onlyIfUnset } : {}, AbortSignal.timeout?.(6000));
  if (result.format !== null && !valid(result.format)) throw new Error('Unknown amount format.');
  return result.format;
}

async function synchronize(): Promise<AmountFormat> {
  const pending = readStored(pendingFormatKey);
  try {
    let value = await host(pending ?? undefined);
    if (!value) {
      // The first browser with a pre-upgrade preference can seed the host.
      // A fresh browser or a stale tab must not overwrite another choice.
      const previous = await cached();
      if (previous) value = await host(previous, true);
    }
    if (pending && readStored(pendingFormatKey) === pending && value === pending) writeStored(pendingFormatKey, null);
    const newer = readStored(pendingFormatKey);
    if (newer) return newer;
    clearTimeout(retry);
    retry = undefined;
    if (value) await cache(value);
    return value ?? 'symbol';
  } catch {
    if (readStored(pendingFormatKey) && !retry) retry = setTimeout(() => {
      retry = undefined;
      void loadAmountFormat();
    }, 15000);
    return cachedAmountFormat();
  }
}

// Serialize rapid taps as well as migration, focus refreshes and offline retries.
export function loadAmountFormat(): Promise<AmountFormat> {
  if (demo()) return cachedAmountFormat();
  const next = queued.then(synchronize);
  queued = next.then(() => {}, () => {});
  return next;
}

export function saveAmountFormat(format: AmountFormat): Promise<AmountFormat> {
  if (demo()) {
    writeStored(demoKey, format);
    return Promise.resolve(format);
  }
  writeStored(pendingFormatKey, format);
  return loadAmountFormat();
}
