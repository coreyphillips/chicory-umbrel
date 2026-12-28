/*
 * The asset wallet's page as data: every sentence it can say, what Chicory's
 * server answers, the one face that the page has for each state of the server,
 * and what each press asks of it. AssetWalletDialog.tsx draws this.
 */

const PATH = '/api/asset-wallets';
const READ_MS = 10000;
const ACT_MS = 180000;
// A primary is asked what it offers no more often than this.
const OFFERS_MS = 60000;

export type Server = { host: string; port: number; tls?: boolean };
export type Offer = { assetId: string; shortId: string; name: string | null; ticker: string | null };
export type AssetWalletState = {
  id: string;
  name: string;
  network: string;
  electrum: Server;
  primary: string | null;
  phrasePending: boolean;
  running: boolean;
  ready: boolean;
  /** Why it is not ready. */
  reason: { code: string; message: string; retrying: boolean } | null;
  module: { primary: { peer: string; connected: boolean; converts: boolean | null } | null } | null;
};
export type Overview = { networks: string[]; making: string[]; wallets: AssetWalletState[] };
export type Sending = {
  requestId: string;
  address: string;
  amountSats: number;
  feeSats: number;
  txid: string;
  status: 'review' | 'waiting' | 'sent' | 'confirmed';
};
export type Coins = {
  confirmedSats: number;
  arrivingSats: number;
  minSats: number;
  maxSats: number;
  sending: Sending | null;
};

/** What the server said last. Null is what it has not said, or cannot say now. */
export type Seen = {
  network: string;
  /** Whether it answered the last question. */
  online: boolean;
  /** Its answer was that it cannot read its list of wallets. */
  unreadable: boolean;
  overview: Overview | null;
  coins: Coins | null;
  /** Whether `coins` was told by the last read. Older ones stay on the page, and settle nothing. */
  coinsKnown: boolean;
  address: string | null;
  /** The sum of coins for which the address was asked. A new one comes after each deposit. */
  addressFor: number | null;
  offers: Offer[] | null;
  offersAt: number;
  /** The bitcoin wallet from whose Settings this page was opened. */
  other: { name: string; electrum: Server; primary: string | null } | null;
};

export type ActName = 'make' | 'saved' | 'start' | 'server' | 'primary' | 'review' | 'send' | 'cancel' | 'remove';

const sats = (amount: number) => amount.toLocaleString('en-US') + ' sats';

export const words = {
  title: 'Asset wallet',
  close: 'Close',
  reading: 'Looking for your asset wallet…',
  away: 'Chicory on your Umbrel does not answer. This page keeps trying.',
  awayNow: 'Chicory on your Umbrel does not answer. This page keeps trying, and shows what it read last.',
  unreadableNow: 'The list of wallets on this Umbrel cannot be read. Restart Chicory. This page shows what it read last.',
  about:
    'This wallet holds bitcoin or one asset, and can switch between them. It has recovery words of its own; your other wallet is not touched.',
  bitcoinOnly: 'This version holds bitcoin only.',
  warning:
    'The money in its channel lives on this Umbrel’s disk alone. If the disk is lost, or you uninstall Chicory, restore Umbrel from a backup or move it, that money is lost: the words bring back only coins on the chain. Keep small amounts here, and take the money out first. Never start a copy of this disk beside the original.',
  make: 'Make the asset wallet',
  making: 'Your Umbrel is making the wallet. This can take a minute, and goes on if you close this page.',
  removed: 'The wallet was removed.',
  running: 'This wallet is running.',
  notReady: 'This wallet is not ready now.',
  reasons: {
    STARTING: 'This wallet is starting.',
    STOPPED: 'This wallet is stopped.',
    ELECTRUM_UNREACHABLE: 'Its Bitcoin server does not answer. The wallet goes on when the server does.',
    START_FAILED: 'This wallet does not run. Chicory keeps trying to start it.',
    MODULE_FAILED: 'The part that handles assets does not run. Chicory keeps trying.',
    NOT_ANSWERING: 'This wallet does not answer. Chicory keeps asking.',
    UPDATE_NEEDED: 'This version of Chicory cannot run this wallet. Update Chicory, and do not remove the wallet.',
    CANNOT_START_HERE:
      'This wallet can never start here again. Its files were copied, moved, restored or damaged. Write its words down before you remove it: another bitcoin wallet app that takes these words shows the coins on the chain. What was in a channel does not come back that way.',
  } as Record<string, string>,
  start: 'Start the wallet',
  server: 'Use the server of your other wallet',
  phrase: { only: 'These words bring back only coins on the chain, not what is in a channel.' },
  primary: {
    title: 'Primary node',
    none: 'Name the node this wallet works with.',
    label: 'Address of the node',
    suggested: 'This is the primary node of your other wallet.',
    use: 'Use this node',
    change: 'Choose another node',
    keep: 'Keep this node',
    connected: 'Connected.',
    converts: 'Connected. It can switch between bitcoin and assets.',
    cannot: 'Connected, but it cannot switch between bitcoin and assets. Choose another node.',
    away: 'Not connected. The wallet keeps trying.',
    offers: 'It offers:',
    nothing: 'It offers nothing now.',
    unknown: 'What it offers is not known yet.',
    proof: 'A name proves nothing. Compare the ID with the one that the issuer gives.',
  },
  deposit: {
    title: 'Deposit',
    send: (min: number, max: number) =>
      `Send at least ${sats(min)} to this address. More than ${sats(max)} is of no use here.`,
    most: (max: number) => `More than ${sats(max)} in all is of no use here.`,
    code: 'QR code of the deposit address',
    copy: 'Copy the address',
    copied: 'Address copied.',
    manual: 'Select the address and copy it.',
    seeking: 'Looking for an address…',
    confirmed: 'Confirmed',
    arriving: 'On its way',
    small: (min: number) => `This is less than the smallest deposit, ${sats(min)}. Add to it, or send it back.`,
    unknown: 'What this wallet holds is not known now.',
  },
  sending: {
    title: 'Send the coins back',
    how: 'All confirmed coins go to one address. You see the fee first.',
    label: 'Bitcoin address',
    see: 'See the fee',
    amounts: (amount: number, fee: number) => `${sats(amount)} arrive there. The fee is ${sats(fee)}.`,
    send: 'Send all coins',
    cancel: 'Do not send',
    waiting: 'It is not certain yet that the network has this transaction. The wallet offers the same one again by itself.',
    sent: 'Sent. It waits for its first confirmation.',
    confirmed: 'Sent and confirmed.',
    transaction: 'Transaction',
  },
  remove: {
    title: 'Remove this wallet',
    loses:
      'Chicory forgets this wallet and its history. Its words still bring back coins on the chain, so keep them. Its files stay on this Umbrel, with the words in them. Do not remove it while a deposit is on its way.',
    notNow: 'What it holds cannot be read now, so it cannot be removed.',
    name: (name: string) => `Type its name: ${name}`,
    remove: 'Remove the wallet',
  },
  busy: {
    make: 'Making the wallet…',
    saved: 'Saving…',
    start: 'Starting…',
    server: 'Changing the server…',
    primary: 'Saving…',
    review: 'Working out the fee…',
    send: 'Sending…',
    cancel: 'Cancelling…',
    remove: 'Removing…',
  } satisfies Record<ActName, string>,
  unknown: (act: ActName) =>
    act === 'send'
      ? 'It is not known yet whether it was sent. This page asks until it knows. It is never sent twice.'
      : 'It is not known yet whether that worked. This page asks until it knows.',
  problems: {
    ASSETS_UNAVAILABLE: 'This version of Chicory cannot make an asset wallet here.',
    ORDINARY_WALLET_FIRST: 'Make a bitcoin wallet first. The asset wallet comes beside it.',
    REGISTRY_UNREADABLE: 'The list of wallets on this Umbrel cannot be read. Restart Chicory and try again.',
    NO_ELECTRUM: 'No Bitcoin server is set. Choose one in Settings, under Network & servers.',
    BAD_ELECTRUM: 'The address of your Bitcoin server is not valid. Correct it in Settings, under Network & servers.',
    ELECTRUM_UNREACHABLE: 'Your Bitcoin server does not answer. Check that it runs and try again.',
    ELECTRUM_WRONG_CHAIN: (network: string) =>
      `Your Bitcoin server does not say that it is on ${network}. Change it in Settings, under Network & servers.`,
    NO_PORT: 'This Umbrel has no room for another wallet. Remove one that you do not use.',
    DISK_UNSUPPORTED: 'This disk cannot keep an asset wallet safely, so none was made. If it is full, make room and try again.',
    MAKING_BUSY: 'The wallet is still being made. Try again in two minutes.',
    MAKING_FAILED: 'The wallet could not be made. Try again.',
    BAD_PRIMARY: 'This is not the address of a node. Copy all of it: a long ID, an @ and where the node is.',
    IROH_UNSUPPORTED: 'This Umbrel cannot use such an address. Use another address of this node.',
    PORCH_UNSUPPORTED: 'This Umbrel cannot use such an address. Use another address of this node.',
    NO_SEED: 'The recovery phrase of this wallet cannot be found on this Umbrel.',
    PHRASE: 'The words could not be read. Try again.',
    NOT_FOUND: 'This wallet is not on the list of this Umbrel any more.',
    NOT_READY: 'This wallet is not ready now. Try again when it is.',
    NOT_SYNCED: 'What this wallet holds is not known now. Try again in a minute.',
    BAD_ADDRESS: (network: string) => `This is not a bitcoin address on ${network}.`,
    NO_COINS: 'There are no confirmed coins to send.',
    NO_FEE: 'The fee cannot be worked out now. Try again in a minute.',
    SEND_REFUSED:
      'The wallet could not make this transaction. Nothing was sent. If the amount is small, the fee may be more than it.',
    REVIEW_OLD: 'This is older than ten minutes. Look at the fee again.',
    REVIEW_GONE: 'This was changed in another window. Look at it again.',
    ALREADY_SENDING: 'The wallet is already sending the coins.',
    NAME_MISMATCH: 'Type the name exactly as it is shown.',
    CHANNELS_UNKNOWN: 'What it holds cannot be read now, so it cannot be removed. Try again in a minute.',
    COINS_UNKNOWN: 'What it holds cannot be read now, so it cannot be removed. Try again in a minute.',
    WALLET_HAS_CHANNELS: 'It still has a channel, so it cannot be removed.',
    WALLET_HAS_COINS: 'This wallet still holds money. Send the coins back first, once they are confirmed.',
    STILL_SENDING: 'The coins you sent are not confirmed yet. Remove it after that.',
    LOST: 'No answer came. If nothing changes here, try again.',
    OTHER: 'That did not work. Try again.',
  } as Record<string, string | ((network: string) => string)>,
  /** Where the same refusal means something else. */
  problemsOf: {
    primary: {
      CHANNELS_UNKNOWN: 'What it holds cannot be read now, so its primary cannot be changed. Try again in a minute.',
      WALLET_HAS_CHANNELS: 'The primary cannot be changed while the wallet has a channel.',
    },
    review: {
      CHANNELS_UNKNOWN: 'What this wallet holds cannot be read now. Try again in a minute.',
      WALLET_HAS_CHANNELS: 'This wallet holds more than bitcoin on the chain, so it cannot be emptied here.',
    },
    send: {
      LOST: 'It was not sent. Try again.',
      SEND_REFUSED: 'The wallet could not send this transaction. Nothing was sent. Look at the fee again.',
    },
  } as Partial<Record<ActName, Record<string, string>>>,
};

export function problemText(act: ActName, code: string, network: string): string {
  const text = words.problemsOf[act]?.[code] ?? words.problems[code] ?? words.problems.OTHER;
  return typeof text === 'string' ? text : text(network);
}

/** `code` is null when nobody answered: then it is not known what became of the request. */
export type Answer<T> = { result: T } | { code: string | null };

export async function ask<T>(method: string, path: string, body?: object, ms = READ_MS): Promise<Answer<T>> {
  try {
    const response = await fetch(path, {
      method, cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout?.(ms),
      headers: {
        'x-chicory-asset-wallet': '1',
        ...(method === 'DELETE' && { 'x-chicory-remove-wallet': '1' }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const packet = await response.json();
    if (packet.ok === true) return { result: packet.result };
    // Chicory answered, and the wallet behind it did not.
    return { code: packet.error?.code === 'NO_ANSWER' ? null : packet.error?.code ?? null };
  } catch {
    return { code: null };
  }
}

/** Settings has the row only where Chicory has such a wallet on this network, or can make one. */
export function rowShown({ networks, making, wallets }: Overview, network: string): boolean {
  return networks.includes(network) || making.includes(network) || wallets.some(wallet => wallet.network === network);
}

export const readOverview = () => ask<Overview>('GET', PATH);

export function walletOf({ overview, network }: Seen): AssetWalletState | undefined {
  return overview?.wallets.find(wallet => wallet.network === network);
}

const sameServer = (a?: Server, b?: Server) =>
  !!a && !!b && a.host === b.host && a.port === b.port && !!a.tls === !!b.tls;

const unread = { coins: null, coinsKnown: false, address: null, addressFor: null, offers: null, offersAt: 0 };

export const nothingSeen = (network: string): Seen =>
  ({ network, online: true, unreadable: false, overview: null, other: null, ...unread });

/** What the server says now. Nothing that was read of one wallet is kept for another. */
export async function look(last: Seen, otherId: string): Promise<Seen> {
  const listed = await readOverview();
  if (!('result' in listed)) return { ...last, online: false, unreadable: listed.code === 'REGISTRY_UNREADABLE' };
  const next: Seen = { ...last, online: true, unreadable: false, overview: listed.result };
  if (!next.other) {
    const other = await ask<any>('GET', '/api/wallets/' + encodeURIComponent(otherId));
    if ('result' in other) {
      const { name, electrum, lfbw } = other.result;
      next.other = { name, electrum, primary: lfbw?.primaries?.[0]?.uri ?? lfbw?.primaryUri ?? null };
    }
  }
  const wallet = walletOf(next);
  if (wallet?.id !== walletOf(last)?.id || wallet?.primary !== walletOf(last)?.primary) Object.assign(next, unread);
  if (!wallet?.ready || wallet.phrasePending) return Object.assign(next, unread);

  const own = `${PATH}/${wallet.id}`;
  const node = wallet.module?.primary;
  const [coins, offers] = await Promise.all([
    ask<Coins>('GET', own + '/coins'),
    node?.connected && node.converts && Date.now() - next.offersAt >= OFFERS_MS
      ? ask<Offer[]>('GET', `/wallets/${wallet.id}/api/x/assets/assets`) : null,
  ]);
  next.coinsKnown = 'result' in coins;
  // Without any answer the last ones stay: they are read in turn, and an act of another window can take longer.
  if ('result' in coins) next.coins = coins.result;
  else if (coins.code !== null) next.coins = null;
  if (offers && 'result' in offers) Object.assign(next, { offers: offers.result, offersAt: Date.now() });
  const sum = next.coins && next.coins.confirmedSats + next.coins.arrivingSats;
  if (wallet.primary && sum !== null && sum !== next.addressFor) {
    const given = await ask<{ address: string }>('POST', own + '/deposit-address', {});
    if ('result' in given) Object.assign(next, { address: given.result.address, addressFor: sum });
  }
  return next;
}

/** One press: the request, and how the server's state shows that it happened. Null is that it cannot tell yet. */
export type Act = { method: string; path: string; body: object; done(now: Seen): boolean | null };

export function actOf(name: ActName, seen: Seen, value = ''): Act {
  const wallet = walletOf(seen);
  const own = `${PATH}/${wallet?.id}`;
  const sending = ({ coins, coinsKnown }: Seen, done: (sending: Sending | null) => boolean) =>
    coins && coinsKnown ? done(coins.sending) : null;
  switch (name) {
    case 'make':
      return {
        method: 'POST', path: PATH, body: { network: seen.network, electrum: seen.other?.electrum },
        done: now => !!walletOf(now) || (now.overview?.making.includes(seen.network) ? null : false),
      };
    case 'saved':
      // Of the wallet whose words were shown, whichever is there now.
      return { method: 'POST', path: `${PATH}/${value}/phrase-saved`, body: {}, done: now => walletOf(now)?.phrasePending === false };
    case 'start':
      return { method: 'POST', path: own + '/start', body: {}, done: now => walletOf(now)?.reason?.code !== 'STOPPED' };
    case 'server':
      return {
        method: 'PATCH', path: own, body: { electrum: seen.other?.electrum },
        done: now => sameServer(walletOf(now)?.electrum, seen.other?.electrum),
      };
    case 'primary':
      return { method: 'PATCH', path: own, body: { primary: value }, done: now => walletOf(now)?.primary !== wallet?.primary };
    case 'review':
      return { method: 'POST', path: own + '/sending', body: { address: value }, done: now => sending(now, last => last?.status === 'review') };
    case 'send':
      return {
        method: 'POST', path: own + '/sending/confirm', body: { requestId: value },
        done: now => sending(now, last => !!last && last.status !== 'review'),
      };
    case 'cancel':
      return {
        method: 'POST', path: own + '/sending/cancel', body: { requestId: value },
        done: now => sending(now, last => last?.requestId !== value),
      };
    case 'remove':
      return { method: 'DELETE', path: '/api/wallets/' + wallet?.id, body: { name: value }, done: now => walletOf(now)?.id !== wallet?.id };
  }
}

export const askAct = ({ method, path, body }: Act) => ask<unknown>(method, path, body, ACT_MS);

export async function readPhrase(id: string): Promise<string> {
  const answer = await ask<{ mnemonic: string }>('POST', `${PATH}/${id}/recovery-phrase`, {});
  if ('result' in answer) return answer.result.mnemonic;
  const text = (answer.code && words.problems[answer.code]) || words.problems.PHRASE;
  throw new Error(String(text));
}

export type WalletFace = {
  kind: 'wallet';
  wallet: Pick<AssetWalletState, 'id' | 'name' | 'network' | 'primary'>;
  status: string;
  /** Whether the status needs somebody to look at it. */
  wrong: boolean;
  /** What a press can do about it. */
  help: 'start' | 'server' | null;
  /** The words are still to be written down, or can be read again. */
  phrase: 'first' | 'again';
  primary: { uri: string | null; says: string; wrong: boolean; offers: Offer[] | null; converts: boolean } | null;
  deposit: { says: string | null; address: string | null; confirmed: string | null; arriving: string | null; note: string | null } | null;
  sending: { form: boolean; says: string; last: Sending | null } | null;
  removable: boolean;
};
export type Face =
  | { kind: 'reading' | 'making'; status: string }
  | { kind: 'before'; status: string; makes: boolean }
  | WalletFace;

function primaryFace({ module, primary: uri }: AssetWalletState, offers: Offer[] | null): WalletFace['primary'] {
  const node = module?.primary;
  const { primary } = words;
  if (!uri) return { uri, says: primary.none, wrong: false, offers: null, converts: false };
  if (!node?.connected) return { uri, says: primary.away, wrong: true, offers: null, converts: false };
  if (node.converts === false) return { uri, says: primary.cannot, wrong: true, offers: null, converts: false };
  if (!node.converts) return { uri, says: primary.connected, wrong: false, offers: null, converts: false };
  return { uri, says: primary.converts, wrong: false, offers, converts: true };
}

function depositFace({ coins, address }: Seen): WalletFace['deposit'] {
  const { deposit } = words;
  if (!coins) return { says: null, address: null, confirmed: null, arriving: null, note: deposit.unknown };
  const { confirmedSats, arrivingSats, minSats, maxSats } = coins;
  const sum = confirmedSats + arrivingSats;
  return {
    says: address && (sum ? deposit.most(maxSats) : deposit.send(minSats, maxSats)),
    address,
    confirmed: sats(confirmedSats),
    arriving: arrivingSats ? sats(arrivingSats) : null,
    note: sum > 0 && sum < minSats ? deposit.small(minSats) : null,
  };
}

function sendingFace({ coins }: Seen): WalletFace['sending'] {
  const last = coins?.sending ?? null;
  if (!coins || (!coins.confirmedSats && !last)) return null;
  const { sending } = words;
  if (!last) return { form: true, says: sending.how, last };
  return {
    form: coins.confirmedSats > 0 && last.status === 'confirmed',
    says: last.status === 'review' ? sending.amounts(last.amountSats, last.feeSats) : sending[last.status],
    last,
  };
}

/** What the page shows for what the server said, and never more than that. */
export function faceOf(seen: Seen): Face {
  const { overview, online, other, network } = seen;
  const wallet = walletOf(seen);
  const away = seen.unreadable
    ? wallet ? words.unreadableNow : problemText('make', 'REGISTRY_UNREADABLE', network)
    : wallet ? words.awayNow : words.away;
  if (!overview) return { kind: 'reading', status: online ? words.reading : away };
  if (!wallet) {
    if (overview.making.includes(network)) return { kind: 'making', status: online ? words.making : away };
    return { kind: 'before', status: online ? '' : away, makes: overview.networks.includes(network) };
  }
  const { id, name, ready, reason, phrasePending, primary, electrum } = wallet;
  // It speaks of the network, and can as well be a wallet that a later version made.
  const code = reason?.code === 'WRONG_NETWORK' ? 'UPDATE_NEEDED' : reason?.code ?? '';
  const usable = ready && !phrasePending;
  return {
    kind: 'wallet',
    wallet: { id, name, network, primary },
    status: !online ? away : ready ? words.running : words.reasons[code] ?? words.notReady,
    wrong: !online || (!ready && code !== 'STARTING'),
    help: code === 'STOPPED' ? 'start'
      : code === 'ELECTRUM_UNREACHABLE' && other && !sameServer(electrum, other.electrum) ? 'server' : null,
    phrase: phrasePending ? 'first' : 'again',
    primary: usable ? primaryFace(wallet, seen.offers) : null,
    deposit: usable && primary ? depositFace(seen) : null,
    sending: usable ? sendingFace(seen) : null,
    removable: ready || code === 'CANNOT_START_HERE',
  };
}
