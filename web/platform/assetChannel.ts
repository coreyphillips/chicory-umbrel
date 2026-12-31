/*
 * The one channel of the asset wallet and the way out of it, as data: what
 * Chicory's server says of them, and what the page says of each state.
 */
import { nameOf, sats, unitsText, waitText } from './assetAmounts.ts';
import type { Units } from './assetAmounts.ts';
import { asksCoin, refusalText, switchWords, waitNotes } from './assetSwitch.ts';
import type { Waits } from './assetSwitch.ts';
import type { Coins, Limits } from './assetWallet.ts';

export type Channel = {
  step: 'opening' | 'confirming' | 'open' | 'waiting' | 'switching' | 'held' | 'closing' | 'unread' | 'trouble' | 'closed' | 'forced';
  sizeSats: number;
  /** Null after an end of which only the chain says what came back, and both where nobody here knows what it holds. */
  oursSats: number | null;
  theirsSats?: number | null;
  /** How many payments are on their way through it. */
  payments?: number;
  blocks?: number | null;
  needed?: number;
  /** Of one that is over: what is still on its way to the wallet. Null is not known. */
  owedSats?: number | null;
  /** Of one that is over: whether an asset comes back. Null is not known. */
  units?: boolean | null;
  /** Of one that is over: the wallet has not asked yet what came of it. */
  looks?: boolean;
  /** This disk has only older data of it, and nobody here knows what it holds. What it held says how it can end. */
  lost?: 'asset' | 'bitcoin';
  /** Of such a one that is over: the wallet cannot tell what of it is its own, and nothing comes back by itself. */
  untold?: boolean;
  waits?: Waits;
  /** What it holds, where that is an asset, and about what more can be paid to it. */
  asset: Units & { receivableUnits: string | null } | null;
  reserve: { sats: number; status: 'due' | 'paying' | 'failed' | 'asks' } | null;
};
export type Opening = {
  waits: 'ENDED' | 'FAILED' | 'SENDING' | 'REVIEW' | 'PRIMARY_AWAY' | 'PRIMARY_CANNOT' | 'PRIMARY_SILENT' | 'NO_OFFERS' | 'SERVER'
    | 'NO_FEE' | 'FEE_HIGH' | 'BLOCK' | 'ARRIVING' | 'AGAIN' | 'NOW';
  tries: number;
  /** The last channel is over, and the wallet could not tell what of it was its own. */
  untold?: boolean;
  amountSats?: number;
  feeSats?: number;
  keptSats?: number;
  reserveSats?: number;
  laterSats?: number;
  /** The highest fee that is paid for this. */
  mostSats?: number;
  /** How long it still waits for coins that are on their way. */
  blocks?: number;
};
type Arrives = { aboutSats: number; leastSats: number };
/** What somebody agrees to. Null is that no amount could be named yet. */
export type Agreed = { requestId: string; leastSats: number | null };
type Review = Arrives & {
  /** All that is here, with what the asset gives. */
  heldSats: number;
  openSats: number;
  closeSats: number;
  sendSats: number;
  /**
   * What an asset gives, after the fee of the switch, and how many requests nobody can pay after that. Below nothing is
   * what the bitcoin in the channel pays of the fee, because the asset is worth less.
   */
  assetSats?: number;
  switchSats?: number;
  /** Whether that fee is more than a tenth of what the switch moves, where the wallet minds. */
  highFee?: boolean;
  unpaid?: number;
};
export type Leaving = { requestId: string; address: string } & (
  | ({ status: 'review' } & Review)
  | {
    status: 'review';
    heldSats: null;
    leastSats: null;
    /** Why the primary node made no offer for the asset. */
    code: string | null;
  }
  | {
    status: 'agreed';
    leastSats: number | null;
    waits: 'OPENING' | 'BLOCKS' | 'PAYMENT' | 'PRIMARY' | 'SWITCHING' | 'STUCK' | 'UNREAD' | 'OFFER' | 'CLOSING' | 'BUSY' | 'CLOSED' | 'FORCED'
      | 'LOOKING' | 'UNKNOWN' | 'UNSURE' | 'NO_FEE' | 'LESS' | 'HELD' | 'KEPT' | 'SENDING' | 'REFUSED' | 'SENT' | 'EARLIER' | 'NOT_WORTH' | 'TROUBLE';
    blocks?: number | null;
    /** Why there was no offer, what the channel lacks for one, and when the wallet asks for the next. */
    code?: string | null;
    shortSats?: number | null;
    nextMs?: number | null;
    why?: 'FIRST' | 'FEE' | 'SPENT' | 'PRICE' | 'CHANGED' | 'UNITS' | 'FORCED';
    /** What would arrive now, where that is less than was agreed to, and whether the fee of a switch for it is more than a tenth of what that moves. */
    now?: Arrives;
    highFee?: boolean;
    /** What the wallet still keeps for fees, or for the end of the channel. */
    keptSats?: number;
    by?: NonNullable<Coins['held']>['by'];
    /** The end without the primary node, whether an asset comes back by it, and why it is offered. */
    force?: Arrives & { units: boolean | null; why: 'HOLDS' | 'OFFERS' | 'SHORT' };
  }
);

const block = 'A block comes about every ten minutes.';
const alone = 'The channel was ended by one side alone.';
const late = 'That can take a day or longer, and Chicory has to run all that time.';
const older = 'The data of this wallet is older than its channel, so the wallet cannot close the channel itself.';
const stays = 'because its data is older than the channel. This version of Chicory cannot bring that back. Keep this wallet.';
const dear = 'If the fees rise, they could take all of it. It is better to wait until they are lower.';

export const channelWords = {
  title: 'Channel',
  what:
    'A channel is bitcoin that this wallet and its primary node hold together. One transaction on the chain opens it and one closes it, each for a fee.',
  before: (min: number, kept: number) =>
    `When ${sats(min)} or more are confirmed here and the primary node is ready, the wallet opens a channel by itself. Everything goes in but the fee and ${sats(kept)}. Then the wallet pays about a hundredth of it to the primary node.`,
  part: 'The primary node needs a part of its own in the channel before the channel can hold an asset. This payment is for that, and you do not get it back.',
  stays: 'What stays beside the channel is for later fees, and is still yours. Coins that arrive later stay there too, and the amount they add can be sent back.',
  into: 'Into the channel',
  openFee: 'Fee of the opening now',
  beside: 'Beside the channel',
  toPrimary: 'Then to the primary node',
  waits: {
    NOW: 'The wallet opens a channel now.',
    BLOCK: `The wallet opens a channel by itself once enough of these coins are confirmed. ${block} With all of them:`,
    ARRIVING: ({ blocks = 0 }) =>
      `Some coins are still on their way. The wallet waits for them, but for no more than ${blocks === 1 ? 'one more block' : blocks + ' more blocks'}. Then it opens a channel with what is confirmed. ${block} With all of them:`,
    AGAIN: 'The channel did not open. The wallet tries again by itself within about ten minutes.',
    ENDED: 'The last channel has ended. The wallet opens another one only when you ask for it.',
    FAILED: 'The channel did not open after three tries. The wallet tries again when you ask for it.',
    SENDING: 'The wallet opens no channel before the transaction it sent is confirmed.',
    REVIEW: 'The wallet opens no channel while you look at sending the coins back.',
    PRIMARY_AWAY: 'The wallet opens no channel while its primary node is not connected.',
    PRIMARY_CANNOT: 'The wallet opens no channel with a node that cannot switch between bitcoin and assets.',
    PRIMARY_SILENT: 'The wallet does not know yet whether it can open a channel with this primary node. It keeps asking.',
    NO_OFFERS: 'The primary node offers nothing now. The wallet opens no channel before it does, and keeps asking.',
    SERVER: 'The wallet opens no channel while its Bitcoin server does not give what the wallet needs.',
    NO_FEE: 'The fee cannot be estimated now. The wallet opens no channel before it can.',
    FEE_HIGH: ({ feeSats = 0, mostSats = 0 }) =>
      `Opening a channel costs ${sats(feeSats)} now, which is much for these coins. The wallet waits until it costs ${sats(mostSats)} or less.`,
  } satisfies Record<Opening['waits'], string | ((opening: Opening) => string)>,
  another: 'Open another channel',
  again: 'Try again',
  steps: {
    opening: 'The wallet and its primary node are preparing the channel.',
    confirming: ({ blocks, needed }) => `The channel opens when its transaction has ${needed} blocks. It has ${blocks}. ${block}`,
    open: 'The channel is open.',
    waiting: 'The channel cannot be used now. The wallet waits for its primary node.',
    closing: 'The channel is closing. What is yours in it comes back to this wallet.',
    closed: 'The channel is closed. What is yours in it comes back to this wallet once the closing is confirmed.',
    forced: ({ lost }) => `${alone} What is yours in it comes back to this wallet${lost ? ', but for a payment that was on its way' : ''}. ${late}`,
    switching: 'The channel is switching, and carries no payment until that is done.',
    held: 'The channel is held because of a switch, and carries no payment any more. Take the money out.',
    unread: 'What is in the channel cannot be read now. The wallet keeps trying.',
    trouble: ({ lost }) =>
      lost
        ? `${older} ${lost === 'asset' ? 'Ask the operator of the primary node to end it. If you still hold the asset in it, this version of Chicory can bring back neither the asset nor the bitcoin beside it.'
          : 'The primary node has to end it. Then the bitcoin of yours in it comes back by itself, but for a payment that was on its way, and unless the channel was switched after this data was written.'} Keep this wallet, and let Chicory run.`
        : 'The data of this wallet is older than its channel, so the primary node ends the channel. This version of Chicory cannot bring back what is yours in it yet. Keep this wallet.',
  } satisfies Record<Channel['step'], string | ((channel: Channel) => string)>,
  /** The end of a channel that went further than this disk, where the wallet does not find its part. */
  untold: {
    forced: `${alone} The wallet cannot find what is yours in it, ${stays}`,
    ended: `The last channel has ended. The wallet could not find what was yours in it, ${stays} It opens another channel only when you ask for it.`,
  },
  looks: 'The channel is closed. The wallet is looking for what came back of it.',
  unknown: 'What became of the channel is not known now. The wallet keeps asking your Bitcoin server.',
  slow: 'If the fee turns out too low, this takes much longer, and nothing here can raise it.',
  raised: 'If the fee turns out too low, the wallet raises it by itself with the bitcoin beside the channel.',
  size: 'Size',
  yours: 'Yours',
  notKnown: 'not known now',
  theirs: 'The primary node’s',
  owed: 'Coming back',
  asset: 'Asset',
  receive: 'You can be paid now, about',
  bitcoin: 'Bitcoin in the channel',
  lies: 'Then the asset lies on the chain. It is still yours, and this version of Chicory cannot send it from there.',
  /** After an end by one side alone one output holds both. */
  liesWith:
    'Then the asset lies on the chain, with the bitcoin of yours that was in the channel. Both are still yours, and this version of Chicory can send neither from there.',
  payment: 'A payment is on its way through the channel.',
  reserve: {
    due: (due: number) => `Next the wallet pays ${sats(due)} to its primary node.`,
    paying: (due: number) => `The wallet is paying ${sats(due)} to its primary node.`,
    failed: (due: number) => `The payment of ${sats(due)} to the primary node did not work. The wallet tries again by itself.`,
    asks: (due: number) => `The payment of ${sats(due)} to the primary node did not work after five tries. The wallet tries again when you ask for it.`,
  } satisfies Record<NonNullable<Channel['reserve']>['status'], (due: number) => string>,
};

export const leavingWords = {
  title: 'Take the money out',
  how: {
    bitcoin: 'The wallet closes the channel and sends everything to one address. You see first what arrives.',
    asset: 'The wallet switches the channel back to bitcoin, closes it and sends everything to one address. You see first what arrives.',
    switching: 'The wallet waits until the switch is done. Then it brings everything back to bitcoin and sends it to one address. You see first what arrives.',
    held: 'This channel has to be ended. After that the wallet sends the bitcoin that is here to one address. You see first what that means.',
    rest: 'The wallet waits until the money of the channel has come back, and sends everything to one address. You see first what arrives.',
    units: 'The wallet waits until what was in the channel has come back, and sends the bitcoin to one address. You see first what arrives.',
  },
  see: 'See what arrives',
  cannot: 'The money in this channel cannot be taken out from here now.',
  review: ({ aboutSats, leastSats }: Arrives) =>
    leastSats
      ? `About ${sats(aboutSats)} arrive at this address. If it would be less than ${sats(leastSats)}, nothing is sent there, and this page asks you again.`
      : `About ${sats(aboutSats)} would arrive at this address now. ${dear}`,
  unsaid: {
    offer: (code: string | null) => `What arrives is not known now, because there is no offer for the switch back to bitcoin. ${code ? refusalText(code) : 'The primary node has to make one.'}`,
    switching: 'What arrives is not known before the switch is done.',
    held: 'What arrives is not known, because the channel is held.',
    begin: 'You can begin without an amount. Then the wallet switches, closes and sends nothing before this page has shown you one and you agreed to it.',
  },
  open: 'What comes back of the channel is not in this sum, because it is not known yet. If it is bitcoin, it goes to this address too.',
  held: 'Bitcoin here now',
  openFee: 'Fee of the opening',
  steps: {
    wait: 'The wallet waits until the channel can be closed.',
    turn: (worth: number, fee: number) =>
      `The wallet switches the asset back to bitcoin. That gives ${sats(worth)} now, after a fee of ${sats(fee)}. The primary node sets the price, which can change until then.`,
    turnFor: (cost: number, fee: number) =>
      `The wallet switches the channel back to bitcoin, for a fee of ${sats(fee)}. The bitcoin in the channel pays ${cost < fee ? sats(cost) + ' of it, and the asset the rest' : 'it'}.`,
    close: (fee: number) => `The wallet and its primary node close the channel, for a fee of about ${sats(fee)}.`,
    back: 'What is yours in the channel comes back to this wallet.',
    late: (fee: number) => `What is yours in the channel comes back to this wallet${fee ? `, for a fee of about ${sats(fee)}` : ''}. ${late}`,
    send: (what: string, fee: number) => `The wallet sends ${what} to this address, for a fee of about ${sats(fee)}.`,
  },
  time: `Each step waits for a block. ${block} All of it takes much longer when a fee is too low or the primary node is away. It goes on when you close this page.`,
  longer: `The switch waits for three blocks and each other step for one. ${block} All of it takes much longer when a fee is too low, or the primary node is away or makes no offer. It goes on when you close this page.`,
  highFee: 'The fee of the switch is more than a tenth of what it moves now. If you wait until fees are lower, more arrives.',
  confirm: 'Take everything out',
  confirmBitcoin: 'Take the bitcoin out',
  begin: 'Begin without an amount',
  cancel: 'Not now',
  waits: {
    OPENING: 'The wallet waits for the channel that is being prepared. If nothing comes of it, it sends the coins as they are.',
    BLOCKS: `The channel can be closed once its opening has three blocks. ${block}`,
    PAYMENT: 'A payment is on its way through the channel. The wallet closes the channel after it.',
    PRIMARY: 'The wallet waits for its primary node, which has to close the channel with it.',
    SWITCHING: 'The wallet waits until the switch is done.',
    STUCK: 'The channel is held because of a switch. If that lasts for an hour, this page offers to end the channel without the primary node.',
    UNREAD: channelWords.steps.unread,
    OFFER: ({ code, shortSats, nextMs }) =>
      code
        ? `The wallet has no offer yet to switch the channel back to bitcoin. ${refusalText(code, shortSats)} ${nextMs ? `It asks again by itself in ${waitText(nextMs)}.` : 'It asks again now.'}`
        : 'The wallet asks its primary node for an offer, to switch the channel back to bitcoin.',
    CLOSING: 'The wallet and its primary node are closing the channel.',
    BUSY: 'A switch of this channel was still being signed, so the channel is not closing yet. The wallet tries again by itself.',
    CLOSED: 'The channel is closed. The wallet waits until its money has come back.',
    FORCED: `${alone} The wallet waits until its money has come back. ${late}`,
    LOOKING: channelWords.looks,
    UNKNOWN: channelWords.unknown,
    UNSURE: 'Nobody can say for certain what came back of the channel, so the wallet sends nothing by itself. Stop here, and send the coins back.',
    NO_FEE: 'The fee cannot be estimated now. The wallet waits until it can.',
    LESS: 'Less would arrive now than you agreed to.',
    HELD: 'The wallet takes back coins that it held for a channel that did not open.',
    KEPT: ({ keptSats = 0, by, now }) =>
      (by === 'END'
        ? `The wallet still keeps ${sats(keptSats)} for the end of the channel, and waits until they are free. That is once the end has six blocks, about an hour after its first.`
        : `The wallet still keeps ${sats(keptSats)} for fees, and waits until they are free. That takes some minutes, until one of the next blocks.`) +
      (now ? ` If you go on without them, about ${sats(now.aboutSats)} arrive, and they stay in this wallet.` : ''),
    SENDING: 'The wallet is sending all its bitcoin to this address.',
    REFUSED: 'The wallet cannot make the last transaction, and does not try again by itself. Stop here, and send the coins back.',
    SENT: 'Sent. It waits for its first confirmation.',
    EARLIER: 'The wallet waits until the transaction it sent before is confirmed. Then it sends the rest.',
    NOT_WORTH: 'What is left is not worth the fee of sending it now.',
    // How a channel in trouble can end goes by what it held, so its own words say it here too.
  } satisfies Record<Exclude<Going['waits'], 'TROUBLE'>, string | ((leaving: Going) => string)>,
  offered: 'It is not certain yet that the network has the last transaction. The wallet offers the same one again by itself.',
  less: {
    FIRST: '',
    FEE: 'The fees are higher than they were.',
    SPENT: 'Some of the money was spent in the meantime.',
    PRICE: 'The primary node gives less for the asset than before.',
    CHANGED: 'The price, the fees or what is in this wallet have changed.',
    UNITS: `${alone} The asset has come back to this wallet and lies on the chain. Only bitcoin can go to your address.`,
    FORCED: `${alone} That costs more.`,
  } satisfies Record<NonNullable<Going['why']>, string>,
  first: ({ aboutSats, leastSats }: Arrives) =>
    `About ${sats(aboutSats)} would arrive now. The wallet goes on when you agree to it.${leastSats ? '' : ' ' + dear}`,
  instead: ({ aboutSats, leastSats }: Arrives, least: number) =>
    `About ${sats(aboutSats)} would arrive, and you agreed to ${sats(least)} or more. Nothing is sent before you agree again.${leastSats ? '' : ' ' + dear}`,
  accept: (least: number) => (least ? `Go on with ${sats(least)} or more` : 'Go on with what the fees leave'),
  least: 'You agreed to at least',
  sent: 'Arrives there',
  fee: 'Fee',
  goesOn: 'This goes on when you close this page, and when Chicory starts again.',
  stop: 'Stop here',
  stops: {
    channel: 'If you stop here, the wallet goes on with its channel.',
    closing: 'If you stop here, the channel can still close. Its money then stays in this wallet.',
    coins: 'If you stop here, the money stays in this wallet.',
    switching: 'If you stop here, the switch still goes on, and the channel stays.',
    nothing: 'If you stop here, nothing changes.',
  },
  alone: {
    why: {
      HOLDS: 'For an hour now the channel could not be closed together with the primary node. You can end it without the primary node.',
      OFFERS: 'For two days in all the primary node has made no offer that you agreed to. You can end the channel without the primary node.',
      SHORT: 'For two days in all the channel could not be switched back to bitcoin, and now what is in it does not pay the fee of that. You can end the channel without the primary node.',
    },
    /** With all of the asset spent it does not: the way back takes a fee of its own. */
    costs: ({ aboutSats, leastSats }: Arrives, spent: boolean) =>
      `That ${spent ? '' : 'costs more and '}cannot be undone. About ${sats(aboutSats)} would arrive${leastSats ? `, and at least ${sats(leastSats)}.` : ` now. ${dear}`}`,
    asset: 'That cannot be undone. The asset comes back to this wallet and then lies on the chain, and the bitcoin of yours in the channel lies there with it. This version of Chicory can send neither from there, and you cannot remove the wallet while it holds the asset.',
    either: 'That cannot be undone. The chain decides whether bitcoin comes back or the asset. If it is the asset, it then lies on the chain with the bitcoin of yours in the channel, and this version of Chicory can send neither from there.',
    beside: ({ aboutSats, leastSats }: Arrives) =>
      aboutSats
        ? `After that the bitcoin beside the channel goes to your address, about ${sats(aboutSats)}${leastSats ? ` and at least ${sats(leastSats)}` : ''}. Sending the asset later will need some bitcoin for the fee.`
        : 'What lies beside the channel is not worth the fee of sending it.',
    late: 'The money is away for about a day, sometimes longer. A payment that is on its way can come back later still. Chicory has to run all that time.',
    // The engine sends the end that this disk knows, also when the primary has a newer state, and then the primary can take all of it.
    restored:
      'If this app was restored from a backup and the primary node has not been connected since, do not end the channel alone: you can lose everything in it. Wait until it connects, or ask its operator to end the channel.',
    press: 'End the channel alone',
  },
};

type Figure = [label: string, value: string];
type Going = Extract<Leaving, { status: 'agreed' }>;
export type ChannelFace = {
  about: string | null;
  says: string;
  /** Whether somebody should look at it. */
  wrong: boolean;
  figures: Figure[];
  notes: string[];
  press: string | null;
};
export type LeavingFace = {
  form: boolean;
  says: string;
  wrong: boolean;
  steps: string[];
  figures: Figure[];
  notes: string[];
  address: string | null;
  txid: string | null;
  agree: { label: string; value: Agreed } | null;
  stop: { says: string | null; label: string; requestId: string } | null;
  force: { notes: string[]; value: Agreed } | null;
};

/** Without a sentence for what a newer server says there is none, rather than a wrong one. */
const say = <T>(text: string | ((of: T) => string) | undefined, of: T) => (typeof text === 'function' ? text(of) : text ?? '');

/** The channels of which nobody can say now who holds what. */
const SIZE_ONLY = new Set<Channel['step']>(['opening', 'switching', 'held', 'unread', 'trouble']);
/** What a channel that stands holds, where the wallet knows it. */
function inside({ step, sizeSats, oursSats, theirsSats = 0, asset, lost }: Channel): Figure[] {
  const text = channelWords;
  if (SIZE_ONLY.has(step) || oursSats === null || theirsSats === null) return [[text.size, sats(sizeSats)], ...(lost ? [[text.yours, text.notKnown] as Figure] : [])];
  if (!asset) return [[text.yours, sats(oursSats)], [text.theirs, sats(theirsSats)]];
  return [
    [text.yours, unitsText(asset.units, asset)],
    [text.asset, `${nameOf(asset)} ${asset.shortId}`],
    ...(step === 'open' && asset.receivableUnits !== null ? [[text.receive, unitsText(asset.receivableUnits, asset)] as Figure] : []),
    [text.bitcoin, sats(oursSats)],
  ];
}

/** What is still to come from one that is over. What the wallet has seen already stands with its coins. */
function owed({ owedSats, units, asset, lost }: Channel): Figure[] {
  if (lost) return [[channelWords.owed, channelWords.notKnown]];
  if (units) return asset ? [[channelWords.owed, unitsText(asset.units, asset)]] : [];
  return owedSats ? [[channelWords.owed, sats(owedSats)]] : [];
}

/**
 * What becomes of a fee that turns out too low. Where the network has rules for this wallet it raises the one of an end by one
 * side, unless it says just now what that lacks.
 */
function feeNotes(step: Channel['step'] | undefined, limits: Limits | null, waits?: Waits): string[] {
  if (step !== 'forced' || !limits) return [channelWords.slow];
  return waits?.code === 'EXIT_COIN_SHORT' || waits?.code === 'EXIT_FEES_HIGH' ? [] : [channelWords.raised];
}

export function channelFace({ channel, opening, leaving, minSats, keptSats }: Coins, limits: Limits | null = null): ChannelFace | null {
  const text = channelWords;
  const plain = { about: null, wrong: false, figures: [], notes: [], press: null };
  if (channel) {
    const { step, payments = 0, blocks, owedSats, units, looks, reserve, lost, untold, waits } = channel;
    const over = step === 'closed' || step === 'forced';
    if (over && owedSats == null && units == null) return { ...plain, says: looks ? text.looks : text.unknown };
    const asks = reserve?.status === 'asks';
    return {
      ...plain,
      says: untold ? text.untold.forced : say(text.steps[step], channel),
      wrong: step === 'trouble' || step === 'held' || asks || !!untold || asksCoin(waits),
      figures: untold ? [] : over ? owed(channel) : inside(channel),
      notes: [...new Set([
        ...waitNotes(waits),
        // Of one that went further than this disk nobody here says who raises its fee.
        ...((over && !lost) || (step === 'confirming' && !blocks) ? feeNotes(step, limits, waits) : []),
        ...(units ? [step === 'forced' ? text.liesWith : text.lies] : []),
        ...(payments ? [text.payment] : []),
        ...(reserve ? [say(text.reserve[reserve.status], reserve.sats), text.part] : []),
      ])],
      press: asks ? text.again : null,
    };
  }
  if (opening) {
    const { waits, amountSats, feeSats = 0, keptSats: beside = 0, reserveSats = 0, untold = false } = opening;
    const says = untold ? text.untold.ended : say(text.waits[waits], opening);
    const wrong = waits === 'FAILED' || waits === 'PRIMARY_CANNOT' || untold;
    const press = waits === 'ENDED' ? text.another : waits === 'FAILED' ? text.again : null;
    if (amountSats === undefined) return { ...plain, says, wrong, press };
    return {
      ...plain, about: text.what, says, wrong, press,
      figures: [
        [text.into, sats(amountSats)], [text.openFee, sats(feeSats)], [text.beside, sats(beside)], [text.toPrimary, sats(reserveSats)],
      ],
      notes: [text.part, text.stays],
    };
  }
  if (leaving) return null;
  return { ...plain, about: text.what, says: text.before(minSats, keptSats), notes: [text.part] };
}

/** Whether an asset comes back by the end of this channel, or may: then it stays in the wallet. */
const mayBring = (channel: Channel | null) => (channel?.step === 'closed' || channel?.step === 'forced') && channel.units !== false;

function howOut(channel: Channel): string {
  const { how } = leavingWords;
  const { step, asset } = channel;
  if (step === 'switching' || step === 'held') return how[step];
  if (step === 'closing' || step === 'closed' || step === 'forced') return mayBring(channel) ? how.units : how.rest;
  return asset ? how.asset : how.bitcoin;
}

/** What stays true for somebody who does not go on. */
function stopped(step: Channel['step'] | undefined, waits: string): string {
  const { stops } = leavingWords;
  if (!step || step === 'closed' || step === 'forced') return stops.coins;
  if (step === 'trouble' || step === 'held' || step === 'unread') return stops.nothing;
  if (step === 'switching') return stops.switching;
  return waits === 'CLOSING' || step === 'closing' ? stops.closing : stops.channel;
}

export function leavingFace({ channel, leaving, sending }: Coins, limits: Limits | null = null): LeavingFace | null {
  const text = leavingWords;
  const step = channel?.step;
  const plain = { form: false, wrong: false, steps: [], figures: [], notes: [], address: null, txid: null, agree: null, stop: null, force: null };
  if (!leaving) {
    if (!channel) return null;
    const cannot = step === 'unread' || step === 'trouble' || channel.untold;
    return { ...plain, form: !cannot, says: cannot ? text.cannot : howOut(channel) };
  }
  const { requestId, address, leastSats } = leaving;
  if (leaving.status === 'review') {
    const review = { ...plain, address, stop: { says: null, label: text.cancel, requestId } };
    if (leaving.heldSats === null) {
      const { unsaid } = text;
      return {
        ...review,
        says: step === 'switching' ? unsaid.switching : step === 'held' ? unsaid.held : unsaid.offer(leaving.code),
        notes: [unsaid.begin],
        agree: { label: text.begin, value: { requestId, leastSats: null } },
      };
    }
    const { heldSats, openSats, closeSats, sendSats, assetSats = 0, switchSats = 0, highFee, unpaid = 0 } = leaving;
    const { steps } = text;
    const stays = mayBring(channel);
    return {
      ...review, says: text.review(leaving), wrong: !leastSats,
      steps: [
        ...(step === 'opening' || step === 'confirming' || step === 'waiting' ? [steps.wait] : []),
        ...(switchSats ? [assetSats < 0 ? steps.turnFor(-assetSats, switchSats) : steps.turn(assetSats, switchSats)] : []),
        ...(step === 'forced' ? [steps.late(closeSats)] : closeSats ? [steps.close(closeSats)] : step ? [steps.back] : []),
        steps.send(stays ? 'the bitcoin' : 'everything', sendSats),
      ],
      figures: [[text.held, sats(heldSats - assetSats)], ...(openSats ? [[text.openFee, sats(openSats)] as Figure] : [])],
      notes: [
        ...(highFee ? [text.highFee] : []),
        ...(unpaid ? [switchWords.unpaid(unpaid)] : []),
        ...(step === 'forced' && !channel?.units && channel?.owedSats == null ? [text.open] : []),
        switchSats ? text.longer : text.time,
      ],
      agree: { label: stays ? text.confirmBitcoin : text.confirm, value: { requestId, leastSats } },
    };
  }
  const { waits, why, now, highFee, force } = leaving;
  if (waits === 'SENT') {
    const left = sending && sending.status !== 'review' ? sending : null;
    return {
      ...plain, says: left?.status === 'waiting' ? text.offered : text.waits.SENT, address, txid: left?.txid ?? null, notes: [channelWords.slow],
      figures: left ? [[text.sent, sats(left.amountSats)], [text.fee, sats(left.feeSats)]] : [],
    };
  }
  const less = now && why && (leastSats === null ? text.first(now) : `${text.less[why]} ${text.instead(now, leastSats)}`);
  const says = waits !== 'TROUBLE' ? say(text.waits[waits], leaving) : channel ? say(channelWords.steps.trouble, channel) : '';
  return {
    ...plain, address, wrong: waits === 'LESS' || waits === 'REFUSED' || waits === 'UNSURE' || !!force,
    says: less || says,
    figures: waits === 'NOT_WORTH' || !leastSats ? [] : [[text.least, sats(leastSats)]],
    notes: [
      ...(highFee ? [text.highFee] : []),
      ...(waits === 'FORCED' ? (channel?.lost ? [] : feeNotes('forced', limits, channel?.waits))
        : waits === 'CLOSED' || waits === 'EARLIER' || (waits === 'BLOCKS' && !leaving.blocks) ? [channelWords.slow] : []),
      ...(waits === 'LESS' || waits === 'REFUSED' || waits === 'UNSURE' ? [] : [text.goesOn]),
    ],
    agree: now ? { label: text.accept(now.leastSats), value: { requestId, leastSats: now.leastSats } } : null,
    stop: { says: stopped(step, waits), label: text.stop, requestId },
    force: force
      ? { notes: [...ending(force, !!channel?.asset), ...feeNotes('forced', limits), text.alone.restored], value: { requestId, leastSats: force.leastSats } }
      : null,
  };
}

/** What the end without the primary node means, before somebody presses for it. */
function ending({ units, why, ...arrives }: NonNullable<Going['force']>, hasAsset: boolean): string[] {
  const { alone } = leavingWords;
  return [alone.why[why], ...(units === false ? [alone.costs(arrives, hasAsset)] : [units ? alone.asset : alone.either, alone.beside(arrives)]), alone.late];
}
