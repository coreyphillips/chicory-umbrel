type PhoneWords = { scan?: string; spend: string; gives?: string; can: string };

/** What an ordinary wallet and an asset wallet say of a phone that is paired with them. */
export const phoneWords: Record<'bitcoin' | 'asset', PhoneWords> = {
  bitcoin: { spend: 'Allow this phone to send payments', can: 'Can view, receive and send payments' },
  asset: {
    scan: 'Only the newest version of Chicory on your phone can read this code.',
    spend: 'Allow this phone to pay and switch',
    gives: 'With this right the phone can pay and switch with all of this wallet, until you revoke its access here.',
    can: 'Can view, receive, pay and switch',
  },
};

export const phonesPath = (walletId: string, asset: boolean) =>
  `/api/${asset ? 'asset-wallets' : 'wallets'}/${encodeURIComponent(walletId)}/phones`;

export async function phoneAdmin<T>(path: string, method = 'GET', body: object = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: { 'X-Chicory-Pairing': '1', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  const packet = await response.json().catch(() => null);
  if (!response.ok || !packet?.ok) throw new Error(packet?.error?.message || 'Could not reach the wallet.');
  return packet.result;
}
