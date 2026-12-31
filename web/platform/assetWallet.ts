/*
 * The asset wallet's page as data: every sentence it can say, what Chicory's
 * server answers, the one face that the page has for each state of the server,
 * and what each press asks of it. AssetWalletDialog.tsx draws this. The channel
 * and the way out of it are in assetChannel.ts.
 */
import { sats } from './assetAmounts.ts';
import type { Unit, Units } from './assetAmounts.ts';
import { channelFace, channelWords, leavingFace, leavingWords } from './assetChannel.ts';
import type { Agreed, Channel, ChannelFace, Leaving, LeavingFace, Opening } from './assetChannel.ts';
import { asksCoin, blindBy, chainFace, switchFace, switchWords } from './assetSwitch.ts';
import type { Asks, ChainFace, SwitchFace, Switching } from './assetSwitch.ts';

const PATH = '/api/asset-wallets';
const READ_MS = 10000;
const ACT_MS = 180000;
// A primary is asked what it offers no more often than this, also when it gives no answer.
const OFFERS_MS = 60000;

export type Server = { host: string; port: number; tls?: boolean };
export type Offer = { assetId: string; shortId: string; name: string | null; ticker: string | null };
/** What the network limits of one switch to an asset. On mainnet there are such limits, and a primary sells only to wallets that are named. */
export type Limits = { leastSats: number; mostSats: number };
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
  module: {
    primary: { peer: string; connected: boolean; converts: boolean | null } | null;
    limits?: Limits | null;
    /** What it cannot do now, and why. */
    failing?: { step: string; code: string }[];
  } | null;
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
  /** The confirmed ones that a channel does not need. */
  freeSats: number;
  /** What the wallet holds of the confirmed ones, which could be sent without that, and what it holds them for. */
  held?: { sats: number; by: 'END' | 'OPENING' | 'VAIN' | 'FEES' } | null;
  minSats: number;
  maxSats: number;
  keptSats: number;
  sending: Sending | null;
  channel: Channel | null;
  /** What stands in the way of a channel that the wallet opens next. */
  opening: Opening | null;
  leaving: Leaving | null;
  /** The switch that somebody looks at, that is under way, or that came to nothing. */
  switching: Switching | null;
  /** What the primary node offers for the bitcoin in the open channel. */
  offers: Unit[];
  /** What came back from a channel and is no bitcoin. Null is not known now. */
  onChain: Units[] | null;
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
  /** Why it cannot say what the wallet holds. */
  coinsCode: string | null;
  address: string | null;
  /** The sum of coins for which the address was asked. A new one comes after each deposit. */
  addressFor: number | null;
  offers: Offer[] | null;
  offersAt: number;
  /** The ID of this wallet, once somebody has to be given it. */
  nodeId: string | null;
  /** The bitcoin wallet from whose Settings this page was opened. */
  other: { name: string; electrum: Server; primary: string | null } | null;
};

export type ActName = 'make' | 'saved' | 'start' | 'server' | 'primary' | 'review' | 'send' | 'cancel' | 'remove'
  | 'channel' | 'quote' | 'switch' | 'putAway' | 'leave' | 'agree' | 'stay' | 'force';

export const words = {
  title: 'Asset wallet',
  close: 'Close',
  reading: 'Looking for your asset wallet…',
  away: 'Chicory on your Umbrel does not answer. This page keeps trying.',
  awayNow: 'Chicory on your Umbrel does not answer. This page keeps trying, and shows what it read last.',
  unreadableNow: 'The list of wallets on this Umbrel cannot be read. Restart Chicory. This page shows what it read last.',
  about:
    'This wallet holds bitcoin or one asset, and can switch between them. It has recovery words of its own; your other wallet is not touched.',
  /** Of a wallet with real money: what else is true of it, before and after what is true of any. */
  mainnet: {
    first: 'This kind of wallet is new, and has hardly been used with real money.',
    last:
      'Never leave Chicory off for more than a few hours while there is a channel, and never while a payment is on its way: the primary node could then take what is yours in it. An older version of Chicory cannot run this wallet, and nobody watches its channel then, so take the money out before you go back to one.',
    understood: 'I understand that I can lose the money in the channel of this wallet.',
  },
  warning:
    'The money in its channel lives on this Umbrel’s disk alone. If the disk is lost, or you uninstall Chicory, restore Umbrel from a backup or move it, that money is lost: the words bring back only bitcoin on the chain. Keep small amounts here, and take the money out first. Never start a copy of this disk beside the original.',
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
      'This wallet can never start here again. Its files were copied, moved, restored or damaged. Write its words down before you remove it: another bitcoin wallet app that takes these words shows the bitcoin on the chain. An asset, and what was in a channel, do not come back that way.',
  } as Record<string, string>,
  /** It runs, and its Bitcoin server does not give what it goes by, or does not take what it sends. */
  blind: {
    CHAIN_NO_ANSWER: 'Its Bitcoin server does not do what this wallet needs of it. What waits for the server goes on when it does.',
    CHAIN_SILENT: 'The newest block that this wallet knows is more than a day old. What waits for a block goes on when its Bitcoin server gives new ones.',
  },
  start: 'Start the wallet',
  server: 'Use the server of your other wallet',
  otherServer:
    'If this stays so, choose another Bitcoin server for your other wallet in Settings, under Network & servers. This page then offers to use it here too.',
  phrase: { only: 'These words bring back only bitcoin on the chain. They bring back no asset, and nothing of what is in a channel.' },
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
    cannot: 'Connected, but it cannot switch between bitcoin and assets.',
    other: 'Choose another node.',
    away: 'Not connected. The wallet keeps trying.',
    offers: 'It offers:',
    nothing: 'It offers nothing now.',
    unknown: 'What it offers is not known yet.',
    proof: 'A name proves nothing. Compare the ID with the one that the issuer gives.',
    names: 'This node sells an asset only to wallets that its operator has named. Give the operator the ID of this wallet before you deposit.',
  },
  id: { label: 'ID of this wallet', copy: 'Copy the ID', copied: 'ID copied.', manual: 'Select the ID and copy it.' },
  deposit: {
    title: 'Deposit',
    send: (min: number, max: number) =>
      `Send at least ${sats(min)} to this address. More than ${sats(max)} is of no use here.`,
    most: (max: number) => `More than ${sats(max)} in all is of no use here.`,
    fits: ({ leastSats, mostSats }: Limits) =>
      `That fits a first switch of ${leastSats.toLocaleString('en-US')} to ${sats(mostSats)}, the least and the most that one takes for now.`,
    help: (about: number) =>
      `Send about ${sats(about)} to this address. The wallet goes on by itself once a block has them. What the fee does not take is still yours.`,
    comes: 'What you sent is on its way. The wallet goes on by itself once a block has it.',
    code: 'QR code of the deposit address',
    copy: 'Copy the address',
    copied: 'Address copied.',
    manual: 'Select the address and copy it.',
    seeking: 'Looking for an address…',
    confirmed: 'Confirmed',
    arriving: 'On its way',
    small: (min: number) => `This is less than the smallest deposit, ${sats(min)}. Add to it, or send it back.`,
    unknown: 'What this wallet holds is not known now.',
    beside: 'Coins on the chain',
    enough: 'The channel needs a part of these coins until it is closed. More coins would only lie here beside it.',
  },
  channel: channelWords,
  switch: switchWords,
  leaving: leavingWords,
  sending: {
    title: 'Send the coins back',
    how: 'All confirmed coins go to one address. You see the fee first.',
    beside: 'The confirmed coins that the channel does not need go to one address. You see the fee first.',
    all: 'The coins here are',
    some: (part: number) => `${sats(part)} of the coins here are`,
    held: {
      END: 'held for the end of the channel, in case it needs a higher fee. They are free once that has six blocks, about an hour after its first.',
      OPENING: 'held for the opening of the channel. What the channel does not need is free once that is in a block.',
      VAIN: 'still held for a channel that did not open. They are free again in about ten minutes.',
      FEES: 'held for a fee that the wallet may have to pay. They are free in some minutes, after one of the next blocks.',
    } satisfies Record<NonNullable<Coins['held']>['by'], string>,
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
  phones: {
    title: 'Phones',
    about: 'Chicory on your phone can show this wallet. Whether it may also pay and switch, you decide when you pair it.',
    open: 'Paired phones',
  },
  remove: {
    title: 'Remove this wallet',
    loses:
      'Chicory forgets this wallet and its history. Its words still bring back bitcoin on the chain, so keep them. Its files stay on this Umbrel, with the words in them. Do not remove it while a deposit is on its way.',
    notNow: 'What it holds cannot be read now, so it cannot be removed.',
    channel: 'This wallet cannot be removed while money is in its channel or on its way out. Take the money out first.',
    trouble: 'This wallet cannot be removed, because money of yours can still be in its channel.',
    asset: 'This wallet cannot be removed while an asset of yours lies on the chain. This version of Chicory cannot send it.',
    all: 'Remove it all the same',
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
    channel: 'Asking the wallet…',
    quote: 'Asking the primary node for an offer…',
    switch: 'Starting the switch…',
    putAway: 'Putting it away…',
    leave: 'Working out what arrives…',
    agree: 'Starting…',
    stay: 'Stopping…',
    force: 'Ending the channel…',
  } satisfies Record<ActName, string>,
  unknown: (act: ActName) =>
    act === 'send'
      ? 'It is not known yet whether it was sent. This page asks until it knows. It is never sent twice.'
      : act === 'switch' ? 'It is not known yet whether the switch has begun. This page asks until it knows. It never begins twice.'
      : 'It is not known yet whether that worked. This page asks until it knows.',
  problems: {
    ASSETS_UNAVAILABLE: 'This version of Chicory cannot make an asset wallet here.',
    NOT_UNDERSTOOD: 'Read the warning and tick the box under it first.',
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
    SERVER_AWAY: 'The Bitcoin server of this wallet does not answer now. Try again when it does.',
    BAD_ADDRESS: (network: string) => `This is not a bitcoin address on ${network}.`,
    NO_COINS: 'There are no confirmed coins to send.',
    COINS_HELD: 'The wallet holds these coins now, as this page says. Try again when they are free.',
    NO_FEE: 'The fee cannot be worked out now. Try again in a minute.',
    SEND_REFUSED:
      'The wallet could not make this transaction. Nothing was sent. If the amount is small, the fee may be more than it.',
    REVIEW_OLD: 'This is older than ten minutes. Look at it again.',
    REVIEW_GONE: 'This is too old, or was changed in another window. Look at it again.',
    ALREADY_SENDING: 'The wallet is already sending the coins.',
    ALREADY_LEAVING: 'The wallet is already taking the money out.',
    NO_CHANNEL: 'This wallet has no channel any more. Send its coins back instead.',
    CHANNEL_UNREAD: channelWords.steps.unread,
    CHANNEL_HELD: channelWords.steps.held,
    SWITCHING: 'A switch is under way. Try again when it is done.',
    NOT_OPEN: 'The channel is not open now. Try again when it is.',
    PAYMENT_FIRST: 'A payment is on its way through the channel. Try again after it.',
    RESERVE_FIRST: 'The wallet has to pay its primary node first, as this page says under Channel. Try again after that.',
    NOT_OFFERED: 'The primary node does not offer this now.',
    OFFER_OVER: 'This offer has run out, and nothing was switched. Ask for another one.',
    CHANNEL_TROUBLE: 'The data of this wallet is older than its channel, so its money cannot be taken out from here now. This page says more under Channel.',
    CHANNEL_OPENING: 'A channel is opening with these coins. Try again in some minutes.',
    CHANNEL_CLOSING:
      'The end of its channel is not settled on the chain yet. That takes about an hour, or a day and longer when one side ended it alone. Try again after that.',
    PAYMENT_LATE: 'A payment was on its way when the channel ended, and can come back for about a month. Try again after that.',
    NOT_WORTH: 'The fees would take nearly all of it now. Try again when they are lower.',
    FORCE_NOT_NOW: 'That is not possible now. This page says what the wallet waits for.',
    FORCE_REFUSED: 'The wallet could not end the channel. Nothing has changed. Try again.',
    FEE_CHANGED: 'Less would arrive now than this page said. Look at the amounts again.',
    NAME_MISMATCH: 'Type the name exactly as it is shown.',
    CHANNELS_UNKNOWN: 'What it holds cannot be read now, so it cannot be removed. Try again in a minute.',
    COINS_UNKNOWN: 'What it holds cannot be read now, so it cannot be removed. Try again in a minute.',
    WALLET_HAS_CHANNELS: 'It still has a channel, so it cannot be removed. Take the money out first.',
    WALLET_HAS_COINS: 'This wallet still holds money. Send the coins back first, once they are confirmed.',
    WALLET_HAS_ASSETS: 'An asset of yours lies on the chain, and the words do not bring it back. This version of Chicory cannot send it, so the wallet cannot be removed.',
    END_UNDECIDED: 'Nobody can say for certain what came back of a channel of this wallet. If something of it still comes, it is lost once the wallet is removed.',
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
      CHANNEL_CLOSING: 'The channel is closing. Try again when its money has come back.',
      WALLET_HAS_CHANNELS: 'Something of a channel is still on its way back, and may need these coins. Try again when it is here.',
    },
    send: {
      LOST: 'It was not sent. Try again.',
      SEND_REFUSED: 'The wallet could not send this transaction. Nothing was sent. Look at the fee again.',
    },
    leave: { CHANNELS_UNKNOWN: 'What became of the channel cannot be read now. Try again in a minute.' },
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

const unread = { coins: null, coinsKnown: false, coinsCode: null, address: null, addressFor: null, offers: null, offersAt: 0, nodeId: null };

/** Coins that arrive beside a channel, or while the money is taken out, are of no use here, but for one that its end asks for. */
const takesDeposits = ({ channel, leaving }: Coins) => !channel && leaving?.status !== 'agreed';
/** Whether the primary node said that its operator has not named this wallet. */
const notNamed = ({ coins }: Seen) => coins?.switching?.status === 'refused' && coins.switching.code === 'WALLET_NOT_NAMED';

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
  const due = node?.connected && node.converts && Date.now() - next.offersAt >= OFFERS_MS;
  if (due) next.offersAt = Date.now();
  const [coins, offers] = await Promise.all([
    ask<Coins>('GET', own + '/coins'), due ? ask<Offer[]>('GET', `/wallets/${wallet.id}/api/x/assets/assets`) : null,
  ]);
  next.coinsKnown = 'result' in coins;
  // Without any answer the last ones stay: they are read in turn, and an act of another window can take longer.
  if ('result' in coins) Object.assign(next, { coins: coins.result, coinsCode: null });
  else if (coins.code !== null) Object.assign(next, { coins: null, coinsCode: coins.code });
  if (offers && 'result' in offers) next.offers = offers.result;
  if (!next.nodeId && wallet.primary && (wallet.module?.limits || notNamed(next))) {
    const own = await ask<{ nodeId: string }>('GET', `/wallets/${wallet.id}/api/info`);
    if ('result' in own) next.nodeId = own.result.nodeId;
  }
  const sum = next.coins && next.coins.confirmedSats + next.coins.arrivingSats;
  if (wallet.primary && next.coins && (takesDeposits(next.coins) || asksCoin(next.coins.channel?.waits)) && sum !== next.addressFor) {
    const given = await ask<{ address: string }>('POST', own + '/deposit-address', {});
    if ('result' in given) Object.assign(next, { address: given.result.address, addressFor: sum });
  }
  return next;
}

/** What a press is given: an address, a name or an ID, that somebody has understood, or what somebody asks for or agrees to. */
export type Value = string | Asks | Agreed | { name: string; giveUp: true };
/** One press: the request, and how the server's state shows that it happened. Null is that it cannot tell yet. */
export type Act = { method: string; path: string; body: object; done(now: Seen): boolean | null };

export function actOf(name: ActName, seen: Seen, value: Value = ''): Act {
  const wallet = walletOf(seen);
  const own = `${PATH}/${wallet?.id}`;
  const known = ({ coins, coinsKnown }: Seen, done: (coins: Coins) => boolean) => (coins && coinsKnown ? done(coins) : null);
  const sending = (now: Seen, done: (sending: Sending | null) => boolean) => known(now, coins => done(coins.sending));
  switch (name) {
    case 'make':
      return {
        method: 'POST', path: PATH, body: { network: seen.network, electrum: seen.other?.electrum, ...(value && { understood: true }) },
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
    case 'channel':
      return {
        method: 'POST', path: own + '/channel', body: {},
        done: now => known(now, ({ channel, opening }) =>
          channel?.reserve?.status !== 'asks' && opening?.waits !== 'ENDED' && opening?.waits !== 'FAILED'),
      };
    case 'quote': {
      const { to, satPerVbyte } = value as Asks;
      // Where a rate is named the fee is no reason any more, so that one is from before.
      const old = (one: Switching) => !!satPerVbyte && 'code' in one && one.code === 'SWITCH_FEE_HIGH';
      return {
        method: 'POST', path: own + '/switch', body: value as Asks,
        done: now => known(now, ({ switching }) => !!switching && switching.to === to && !old(switching)),
      };
    }
    case 'switch':
      // One that came to nothing at once is an answer too.
      return {
        method: 'POST', path: own + '/switch/confirm', body: { id: value },
        done: now => known(now, ({ switching }) => !!switching && switching.status !== 'offer'),
      };
    case 'putAway':
      return {
        method: 'POST', path: own + '/switch/cancel', body: { id: value },
        done: now => known(now, ({ switching }) => !switching || !('id' in switching) || switching.id !== value),
      };
    case 'leave':
      return { method: 'POST', path: own + '/leaving', body: { address: value }, done: now => known(now, ({ leaving }) => leaving?.status === 'review') };
    case 'agree':
      return {
        method: 'POST', path: own + '/leaving/confirm', body: value as Agreed,
        done: now => known(now, ({ leaving }) => leaving?.status === 'agreed' && leaving.leastSats === (value as Agreed).leastSats),
      };
    case 'force':
      return {
        method: 'POST', path: own + '/leaving/force', body: value as Agreed,
        done: now => known(now, ({ channel }) => !channel || channel.step === 'closed' || channel.step === 'forced'),
      };
    case 'stay':
      return {
        method: 'POST', path: own + '/leaving/cancel', body: { requestId: value },
        done: now => known(now, ({ leaving }) => leaving?.requestId !== value),
      };
    case 'remove':
      return { method: 'DELETE', path: '/api/wallets/' + wallet?.id, body: typeof value === 'string' ? { name: value } : value, done: now => walletOf(now)?.id !== wallet?.id };
  }
}

export const askAct = ({ method, path, body }: Act) => ask<unknown>(method, path, body, ACT_MS);

/** Whether what a refusal spoke of has passed since. What only answers its press never does. */
export function hasPassed({ act, code }: { act: ActName; code: string }, now: Seen): boolean {
  const { coins, coinsKnown, unreadable } = now;
  if (code === 'REGISTRY_UNREADABLE') return !unreadable;
  if (code === 'NOT_READY') return !!walletOf(now)?.ready;
  if (!coins || !coinsKnown) return false;
  const { channel, opening, leaving, sending, switching, onChain } = coins;
  switch (code) {
    case 'NOT_SYNCED': case 'SERVER_AWAY': case 'CHANNELS_UNKNOWN': case 'COINS_UNKNOWN': return true;
    case 'WALLET_HAS_CHANNELS': return act !== 'review' && !channel;
    case 'CHANNEL_CLOSING': return act === 'review' && !channel;
    case 'CHANNEL_OPENING': return channel?.step !== 'opening';
    case 'WALLET_HAS_COINS': return !(coins.confirmedSats + coins.arrivingSats);
    case 'STILL_SENDING': case 'ALREADY_SENDING': return sending?.status !== 'waiting' && sending?.status !== 'sent';
    case 'ALREADY_LEAVING': return leaving?.status !== 'agreed';
    case 'NO_COINS': case 'COINS_HELD': return coins.freeSats > 0;
    case 'CHANNEL_UNREAD': return channel?.step !== 'unread';
    case 'CHANNEL_HELD': return channel?.step !== 'held';
    case 'SWITCHING': return channel?.step !== 'switching' && switching?.status !== 'agreed';
    case 'NOT_OPEN': return channel?.step === 'open';
    case 'PAYMENT_FIRST': return !channel?.payments;
    case 'RESERVE_FIRST': return !channel?.reserve;
    case 'OFFER_OVER': return switching?.status === 'offer' && switching.leftMs > 0;
    case 'WALLET_HAS_ASSETS': return onChain?.length === 0;
    case 'NO_CHANNEL': return !!channel || !!opening;
    default: return false;
  }
}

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
  /** What a press can do about it, and what somebody can do elsewhere. */
  help: 'start' | 'server' | null;
  advice: string | null;
  /** The words are still to be written down, or can be read again. */
  phrase: 'first' | 'again';
  primary: {
    uri: string | null; says: string; wrong: boolean; offers: Offer[] | null; converts: boolean;
    /** Whether another one can be named. */
    free: boolean;
    /** Whether its operator has to name this wallet before there is a use for a deposit. */
    names: boolean;
  } | null;
  /** The ID of this wallet, for such an operator. Null while it is not known, or of no use. */
  nodeId: string | null;
  channel: ChannelFace | null;
  deposit: {
    title: string; says: string | null; address: string | null; seeks: boolean;
    confirmed: string | null; arriving: string | null; note: string | null;
  } | null;
  switching: SwitchFace | null;
  onChain: ChainFace | null;
  leaving: LeavingFace | null;
  sending: {
    form: boolean; how: string; says: string; last: Sending | null;
    /** What of the coins is held, beside others that can be sent. */
    note: string | null;
  } | null;
  /** Why it cannot be removed. */
  kept: string | null;
};
export type Face =
  | { kind: 'reading' | 'making'; status: string }
  | { kind: 'before'; status: string; makes: boolean }
  | WalletFace;

/** What can be lost. It stands in every state of a wallet, and where one can be made. */
export function warningOf(face: Face, network: string): string | null {
  if (face.kind === 'before' && !face.makes) return null;
  return network === 'mainnet' ? [words.mainnet.first, words.warning, words.mainnet.last].join(' ') : words.warning;
}

function primaryFace({ module, primary: uri }: AssetWalletState, { offers, coins }: Seen): WalletFace['primary'] {
  const node = module?.primary;
  const { primary } = words;
  const free = !coins?.channel;
  const face = { uri, wrong: false, offers: null, converts: false, free, names: free && !!uri && !!module?.limits };
  if (!uri) return { ...face, says: primary.none };
  if (!node?.connected) return { ...face, says: primary.away, wrong: true };
  if (node.converts === false) return { ...face, says: face.free ? `${primary.cannot} ${primary.other}` : primary.cannot, wrong: true };
  if (!node.converts) return { ...face, says: primary.connected };
  return { ...face, says: primary.converts, offers, converts: true };
}

function depositFace(limits: Limits | null, { coins, address }: Seen): WalletFace['deposit'] {
  const { deposit } = words;
  const { title } = deposit;
  if (!coins) return { title, says: null, address: null, seeks: false, confirmed: null, arriving: null, note: deposit.unknown };
  const { confirmedSats, arrivingSats, minSats, maxSats, channel } = coins;
  const sum = confirmedSats + arrivingSats;
  const amounts = { confirmed: sats(confirmedSats), arriving: arrivingSats ? sats(arrivingSats) : null };
  const waits = channel?.waits;
  if (waits?.comes) return { title, says: deposit.comes, address: null, seeks: false, ...amounts, note: null };
  if (asksCoin(waits))
    return { title, says: address && waits?.helpSats ? deposit.help(waits.helpSats) : null, address, seeks: !address, ...amounts, note: null };
  if (!takesDeposits(coins))
    return { title: deposit.beside, says: null, address: null, seeks: false, ...amounts, note: channel && STANDS.has(channel.step) ? deposit.enough : null };
  return {
    title,
    says: address && (sum ? deposit.most(maxSats) : deposit.send(minSats, maxSats) + (limits ? ' ' + deposit.fits(limits) : '')),
    address,
    seeks: !address,
    ...amounts,
    note: sum > 0 && sum < minSats ? deposit.small(minSats) : null,
  };
}

/** The channels that keep a coin beside them, and let the others go. */
const STANDS = new Set<Channel['step']>(['confirming', 'open', 'waiting', 'closing']);

function sendingFace({ coins }: Seen): WalletFace['sending'] {
  // What is sent at the end of the way out is told there.
  if (!coins || coins.leaving) return null;
  const { channel, freeSats, sending: last, held } = coins;
  const { sending } = words;
  const keeps = !!channel && STANDS.has(channel.step);
  const sends = !channel || keeps || channel.step === 'trouble';
  const free = freeSats > 0 && sends;
  const note = held && (sends || channel.step === 'opening') ? `${free ? sending.some(held.sats) : sending.all} ${sending.held[held.by]}` : null;
  if (!free && !last && !note) return null;
  const how = keeps ? sending.beside : sending.how;
  if (!last) return free ? { form: true, how, says: how, last, note } : { form: false, how, says: note ?? '', last, note: null };
  return {
    form: free && last.status === 'confirmed',
    how,
    says: last.status === 'review' ? sending.amounts(last.amountSats, last.feeSats) : sending[last.status],
    last,
    note,
  };
}

/** Why nothing goes on that the Bitcoin server has a part in: what the module could not do last, or what a channel or a switch waits for. */
function blindness({ module }: AssetWalletState, coins: Coins | null) {
  const { channel, switching } = coins ?? {};
  const found = [...(module?.failing ?? []), channel?.waits, switching?.status === 'agreed' ? switching.waits : undefined];
  return found.map(blindBy).find(Boolean) ?? null;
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
  const code = reason?.code ?? '';
  const usable = ready && !phrasePending;
  const lost = ready && seen.coinsCode === 'SERVER_AWAY';
  const coins = usable ? seen.coins : null;
  const limits = wallet.module?.limits ?? null;
  const blind = online && ready && !lost ? blindness(wallet, coins) : null;
  const elsewhere = !!other && !sameServer(electrum, other.electrum);
  return {
    kind: 'wallet',
    wallet: { id, name, network, primary },
    status: !online ? away : lost ? words.reasons.ELECTRUM_UNREACHABLE : blind ? words.blind[blind] : ready ? words.running
      : words.reasons[code] ?? words.notReady,
    wrong: !online || lost || !!blind || (!ready && code !== 'STARTING'),
    help: code === 'STOPPED' ? 'start' : (lost || blind || code === 'ELECTRUM_UNREACHABLE') && elsewhere ? 'server' : null,
    advice: blind && other && !elsewhere ? words.otherServer : null,
    phrase: phrasePending ? 'first' : 'again',
    primary: usable ? primaryFace(wallet, seen) : null,
    nodeId: usable ? seen.nodeId : null,
    channel: coins && primary ? channelFace(coins, limits) : null,
    deposit: usable && primary ? depositFace(limits, seen) : null,
    switching: coins && switchFace(coins),
    onChain: coins && chainFace(coins),
    leaving: coins && leavingFace(coins, limits),
    sending: usable ? sendingFace(seen) : null,
    kept: !ready && code !== 'CANNOT_START_HERE' ? words.remove.notNow
      : coins?.channel?.step === 'trouble' ? words.remove.trouble
      : coins?.channel || coins?.leaving?.status === 'agreed' ? words.remove.channel
      : coins?.onChain?.length ? words.remove.asset : null,
  };
}
