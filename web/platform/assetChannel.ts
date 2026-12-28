/*
 * The one channel of the asset wallet and the way out of it, as data: what
 * Chicory's server says of them, and what the page says of each state.
 */
import type { Coins } from './assetWallet.ts';

export type Channel = {
  step: 'opening' | 'confirming' | 'open' | 'waiting' | 'closing' | 'trouble' | 'asset' | 'closed' | 'forced';
  sizeSats: number;
  oursSats: number;
  theirsSats?: number;
  /** How many payments are on their way through it. */
  payments?: number;
  blocks?: number | null;
  needed?: number;
  /** Of one that is over: what is still on its way to the wallet. Null is not known. */
  owedSats?: number | null;
  reserve: { sats: number; status: 'due' | 'paying' | 'failed' | 'asks' } | null;
};
export type Opening = {
  waits: 'ENDED' | 'FAILED' | 'SENDING' | 'REVIEW' | 'PRIMARY_AWAY' | 'PRIMARY_CANNOT' | 'PRIMARY_SILENT' | 'NO_OFFERS'
    | 'NO_FEE' | 'FEE_HIGH' | 'BLOCK' | 'ARRIVING' | 'AGAIN' | 'NOW';
  tries: number;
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
/** What somebody agrees to. */
export type Agreed = { requestId: string; leastSats: number };
export type Leaving = Agreed & { address: string } & ({
  status: 'review';
  heldSats: number;
  openSats: number;
  closeSats: number;
  sendSats: number;
  aboutSats: number;
} | {
  status: 'agreed';
  waits: 'OPENING' | 'BLOCKS' | 'PAYMENT' | 'PRIMARY' | 'CLOSING' | 'CLOSED' | 'FORCED' | 'UNKNOWN' | 'NO_FEE' | 'LESS'
    | 'HELD' | 'SENDING' | 'REFUSED' | 'SENT' | 'EARLIER' | 'NOT_WORTH' | 'ASSET' | 'TROUBLE';
  blocks?: number | null;
  why?: 'FEE' | 'SPENT' | 'FORCED';
  /** What would arrive now, where that is less than was agreed to. */
  now?: Arrives;
  force?: Arrives;
});

export const sats = (amount: number) => amount.toLocaleString('en-US') + ' sats';
const block = 'A block comes about every ten minutes.';
const alone = 'The channel was ended by one side alone.';
const late = 'That can take a day or longer, and Chicory has to run all that time.';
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
    forced: `${alone} What is yours in it comes back to this wallet by itself. ${late}`,
    trouble: 'The data of this wallet is older than its channel, so the primary node ends the channel. This version of Chicory cannot bring back what is yours in it yet. Keep this wallet.',
    asset: 'This channel holds an asset or is switching. This version of Chicory does nothing with it.',
  } satisfies Record<Channel['step'], string | ((channel: Channel) => string)>,
  unknown: 'What became of the channel is not known now. The wallet keeps asking your Bitcoin server.',
  slow: 'If the fee turns out too low, this takes much longer, and nothing here can raise it.',
  size: 'Size',
  yours: 'Yours',
  theirs: 'The primary node’s',
  owed: 'Coming back',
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
  how: 'The wallet closes the channel and sends everything to one address. You see first what arrives.',
  rest: 'The wallet waits until the money of the channel has come back, and sends everything to one address. You see first what arrives.',
  see: 'See what arrives',
  cannot: 'The money in this channel cannot be taken out from here now.',
  review: ({ aboutSats, leastSats }: Arrives) =>
    leastSats
      ? `About ${sats(aboutSats)} arrive at this address. If it would be less than ${sats(leastSats)}, nothing is sent there, and this page asks you again.`
      : `About ${sats(aboutSats)} would arrive at this address now. ${dear}`,
  held: 'Here now',
  openFee: 'Fee of the opening',
  steps: {
    wait: 'The wallet waits until the channel can be closed.',
    close: (fee: number) => `The wallet and its primary node close the channel, for a fee of about ${sats(fee)}.`,
    back: 'What is yours in the channel comes back to this wallet.',
    late: (fee: number) => `What is yours in the channel comes back to this wallet${fee ? `, for a fee of about ${sats(fee)}` : ''}. ${late}`,
    send: (fee: number) => `The wallet sends everything to this address, for a fee of about ${sats(fee)}.`,
  },
  time: `Each step waits for a block. ${block} All of it takes much longer when a fee is too low or the primary node is away. It goes on when you close this page.`,
  confirm: 'Take everything out',
  cancel: 'Not now',
  waits: {
    OPENING: 'The wallet waits for the channel that is being prepared. If nothing comes of it, it sends the coins as they are.',
    BLOCKS: `The channel can be closed once its opening has three blocks. ${block}`,
    PAYMENT: 'A payment is on its way through the channel. The wallet closes the channel after it.',
    PRIMARY: 'The wallet waits for its primary node, which has to close the channel with it.',
    CLOSING: 'The wallet and its primary node are closing the channel.',
    CLOSED: 'The channel is closed. The wallet waits until its money has come back.',
    FORCED: `${alone} The wallet waits until its money has come back. ${late}`,
    UNKNOWN: channelWords.unknown,
    NO_FEE: 'The fee cannot be estimated now. The wallet waits until it can.',
    LESS: 'Less would arrive now than you agreed to.',
    HELD: 'The wallet takes back coins that it held for a channel that did not open.',
    SENDING: 'The wallet is sending everything to this address.',
    REFUSED: 'The wallet cannot make the last transaction, and does not try again by itself. Stop here, and send the coins back.',
    SENT: 'Sent. It waits for its first confirmation.',
    EARLIER: 'The wallet waits until the transaction it sent before is confirmed. Then it sends the rest.',
    NOT_WORTH: 'What is left is not worth the fee of sending it now.',
    ASSET: channelWords.steps.asset,
    TROUBLE: channelWords.steps.trouble,
  } satisfies Record<Extract<Leaving, { status: 'agreed' }>['waits'], string>,
  offered: 'It is not certain yet that the network has the last transaction. The wallet offers the same one again by itself.',
  less: {
    FEE: 'The fees are higher than they were.',
    SPENT: 'Some of the money was spent in the meantime.',
    FORCED: `${alone} That costs more.`,
  },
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
    nothing: 'If you stop here, nothing changes.',
  },
  alone: {
    why: 'For an hour now the channel could not be closed together with the primary node. You can end it without the primary node.',
    costs: ({ aboutSats, leastSats }: Arrives) =>
      `That costs more and cannot be undone. About ${sats(aboutSats)} would arrive${leastSats ? `, and at least ${sats(leastSats)}.` : ` now. ${dear}`}`,
    late: 'The money is away for about a day, sometimes longer. A payment that is on its way can come back later still. Chicory has to run all that time.',
    press: 'End the channel alone',
  },
};

type Figure = [label: string, value: string];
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

export function channelFace({ channel, opening, leaving, minSats, keptSats }: Coins): ChannelFace | null {
  const text = channelWords;
  const plain = { about: null, wrong: false, figures: [], notes: [], press: null };
  if (channel) {
    const { step, sizeSats, oursSats, theirsSats = 0, payments = 0, blocks, owedSats, reserve } = channel;
    const over = step === 'closed' || step === 'forced';
    if (over && owedSats == null) return { ...plain, says: text.unknown };
    const asks = reserve?.status === 'asks';
    return {
      ...plain,
      says: say(text.steps[step], channel),
      wrong: step === 'trouble' || asks,
      figures: over ? [[text.owed, sats(owedSats!)]]
        : step === 'opening' || step === 'trouble' ? [[text.size, sats(sizeSats)]]
        : [[text.yours, sats(oursSats)], [text.theirs, sats(theirsSats)]],
      notes: [
        ...(over || (step === 'confirming' && !blocks) ? [text.slow] : []),
        ...(payments ? [text.payment] : []),
        ...(reserve ? [say(text.reserve[reserve.status], reserve.sats), text.part] : []),
      ],
      press: asks ? text.again : null,
    };
  }
  if (opening) {
    const { waits, amountSats, feeSats = 0, keptSats: beside = 0, reserveSats = 0 } = opening;
    const says = say(text.waits[waits], opening);
    const wrong = waits === 'FAILED' || waits === 'PRIMARY_CANNOT';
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

const ENDS = new Set<Channel['step']>(['closing', 'closed', 'forced']);

/** What stays true for somebody who does not go on. */
function stopped(step: Channel['step'] | undefined, waits: string): string {
  const { stops } = leavingWords;
  if (!step || step === 'closed' || step === 'forced') return stops.coins;
  if (step === 'trouble' || step === 'asset') return stops.nothing;
  return waits === 'CLOSING' || step === 'closing' ? stops.closing : stops.channel;
}

export function leavingFace({ channel, leaving, sending }: Coins): LeavingFace | null {
  const text = leavingWords;
  const step = channel?.step;
  const plain = { form: false, wrong: false, steps: [], figures: [], notes: [], address: null, txid: null, agree: null, stop: null, force: null };
  if (!leaving) {
    if (!step) return null;
    const cannot = step === 'asset' || step === 'trouble';
    return { ...plain, form: !cannot, says: cannot ? text.cannot : ENDS.has(step) ? text.rest : text.how };
  }
  const { requestId, address, leastSats } = leaving;
  if (leaving.status === 'review') {
    const { heldSats, openSats, closeSats, sendSats } = leaving;
    const { steps } = text;
    return {
      ...plain, address, says: text.review(leaving), wrong: !leastSats,
      steps: [
        ...(step === 'opening' || step === 'confirming' || step === 'waiting' ? [steps.wait] : []),
        ...(step === 'forced' ? [steps.late(closeSats)] : closeSats ? [steps.close(closeSats)] : step ? [steps.back] : []),
        steps.send(sendSats),
      ],
      figures: [[text.held, sats(heldSats)], ...(openSats ? [[text.openFee, sats(openSats)] as Figure] : [])],
      notes: [text.time],
      agree: { label: text.confirm, value: { requestId, leastSats } },
      stop: { says: null, label: text.cancel, requestId },
    };
  }
  const { waits, why, now, force } = leaving;
  if (waits === 'SENT') {
    const left = sending && sending.status !== 'review' ? sending : null;
    return {
      ...plain, says: left?.status === 'waiting' ? text.offered : text.waits.SENT, address, txid: left?.txid ?? null, notes: [channelWords.slow],
      figures: left ? [[text.sent, sats(left.amountSats)], [text.fee, sats(left.feeSats)]] : [],
    };
  }
  return {
    ...plain, address, wrong: waits === 'LESS' || waits === 'REFUSED' || !!force,
    says: now && why ? `${text.less[why]} ${text.instead(now, leastSats)}` : say(text.waits[waits], leaving),
    figures: waits === 'NOT_WORTH' || !leastSats ? [] : [[text.least, sats(leastSats)]],
    notes: [
      ...(waits === 'CLOSED' || waits === 'FORCED' || waits === 'EARLIER' || (waits === 'BLOCKS' && !leaving.blocks) ? [channelWords.slow] : []),
      ...(waits === 'LESS' || waits === 'REFUSED' ? [] : [text.goesOn]),
    ],
    agree: now ? { label: text.accept(now.leastSats), value: { requestId, leastSats: now.leastSats } } : null,
    stop: { says: stopped(step, waits), label: text.stop, requestId },
    force: force ? { notes: [text.alone.why, text.alone.costs(force), text.alone.late, channelWords.slow], value: { requestId, leastSats: force.leastSats } } : null,
  };
}
