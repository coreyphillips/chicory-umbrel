/**
 * How the phone of Chicory 0.7.33 reads a pairing code, to the letter, from its
 * src/services/controllerTransport.ts. Every version before it that can pair
 * reads one the same. Beside it is controllerWallet.ts, whole, which makes its
 * requests.
 */
import type { Network } from '@beignet/wallet-core';

const controllerError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });
const invalidInvitation = () =>
  controllerError(
    'INVALID_INVITATION',
    'Scan the pairing QR shown in Chicory on Umbrel.',
  );

export interface ControllerTarget {
  host: string;
  relay: string;
  addresses?: string[];
}
export interface ControllerInvitation extends ControllerTarget {
  walletId: string;
  network: Network;
  invite: string;
  expires: number;
  addresses: string[];
}

function validateAddress(value: string) {
  const match = /^(\[[0-9a-f:]+\]|\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/i.exec(
    value,
  );
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return false;
  try {
    return !!new URL('http://' + value).hostname;
  } catch {
    return false;
  }
}

/** Payment and Lightning peer QRs never enter this enrollment path. */
export function parseControllerInvitation(
  raw: string,
  now = Date.now(),
): ControllerInvitation {
  // Control bytes can be silently stripped during URL normalization.
  // eslint-disable-next-line no-control-regex
  if (typeof raw !== 'string' || raw.length > 4096 || /[\s\x00-\x1f]/.test(raw))
    throw invalidInvitation();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalidInvitation();
  }
  if (
    url.protocol !== 'chicory:' ||
    url.hostname !== 'pair' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    (url.pathname && url.pathname !== '/')
  )
    throw invalidInvitation();
  const params = url.searchParams;
  const fields = new Set([
    'v',
    'host',
    'relay',
    'addr',
    'wallet',
    'network',
    'invite',
    'expires',
  ]);
  const seen = new Set<string>();
  params.forEach((_, key) => {
    if (!fields.has(key) || (key !== 'addr' && seen.has(key)))
      throw invalidInvitation();
    seen.add(key);
  });
  const host = params.get('host') ?? '';
  const walletId = params.get('wallet') ?? '';
  const invite = params.get('invite') ?? '';
  const network = params.get('network');
  const expires = Number(params.get('expires'));
  const addresses = params.getAll('addr');
  const relay = params.get('relay') ?? '';
  if (
    params.get('v') !== '1' ||
    !/^[a-f0-9]{64}$/.test(host) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(walletId) ||
    !/^[a-zA-Z0-9_-]{43}$/.test(invite) ||
    !Number.isSafeInteger(expires) ||
    !expires ||
    (network !== 'mainnet' && network !== 'testnet' && network !== 'regtest') ||
    (!relay && !addresses.length) ||
    addresses.length > 8 ||
    !addresses.every(validateAddress)
  )
    throw invalidInvitation();
  if (relay) {
    let r: URL;
    try {
      r = new URL(relay);
    } catch {
      throw invalidInvitation();
    }
    if (
      r.protocol !== 'https:' ||
      !r.hostname ||
      r.username ||
      r.password ||
      r.hash ||
      r.search
    )
      throw invalidInvitation();
  }
  if (expires <= now)
    throw controllerError(
      'INVITATION_EXPIRED',
      'This pairing code expired. Create a new one on Umbrel.',
    );
  return { host, relay, addresses, walletId, network, invite, expires };
}
