/*
 * The switch of the asset wallet's channel between bitcoin and an asset, as
 * data: what Chicory's server says of it, and what the page says of each state.
 * Every amount is the one that the wallet itself names.
 */
import { lastedText, nameOf, sats, unitsText, waitText } from './assetAmounts.ts';
import type { Unit } from './assetAmounts.ts';
import type { Coins } from './assetWallet.ts';

type Amount = { sats: number } | { assetId: string; units: string };
/** What the wallet named beside a refusal: a fee that is much, with its rate, or the least and the most of a switch and about what this one would give. */
type Facts = { feeSats?: number; satPerVbyte?: number; leastSats?: number; mostSats?: number; givesSats?: number };
type Asked = { id: string | null; to: string; unit: Unit; code: string | null; shortSats: number | null; retryMs: number | null; facts?: Facts };
export type Switching = {
  status: 'offer';
  id: string;
  to: string;
  unit: Unit;
  gives: Amount;
  gets: Amount;
  feeSats: number;
  /** What of the fee the bitcoin in the channel pays, because the asset is worth less. */
  ownFeeSats: number;
  keepsSats: number;
  /** About what the wallet can be paid right after a switch to an asset. */
  receiveUnits: string | null;
  /** How many requests nobody can pay any more after it. */
  unpaid: number;
  leftMs: number;
} | {
  status: 'agreed';
  /** Null is not known now. */
  phase: string | null;
  confirmations: number | null;
  needed: number;
  to: string | null;
  unit: Unit | null;
  feeSats: number | null;
  ownFeeSats: number;
  gives: Amount | null;
  gets: Amount | null;
  waits?: Waits;
} | ({ status: 'refused' | 'over' } & Asked);

/** What the wallet says that a switch or the end of a channel waits for beside its blocks, and for how long by now. */
export type Waits = {
  code: string;
  sinceMs: number;
  /** About how much a coin for it has to have, and whether coins that are on their way have that much. */
  helpSats?: number;
  comes?: boolean;
};

const BITCOIN = 'bitcoin';

const waiting: Record<string, string | ((waits: Waits) => string)> = {
  EXIT_COIN_SHORT: waits =>
    `What brings the money of the channel back to this wallet needs a confirmed coin that pays its fee, and there is none.${asksCoin(waits) ? ' Send some bitcoin to this wallet, as this page says under Deposit.' : ''}`,
  EXIT_FEES_HIGH: 'Blocks cost much now. This goes on by itself once they cost less.',
  CHAIN_NO_ANSWER: 'This waits for the Bitcoin server, as this page says at the top.',
  CHAIN_SILENT: 'This waits for the Bitcoin server, as this page says at the top.',
  PEER_UNREACHABLE: 'This waits for the primary node, which does not answer.',
  CLOSE_FEE_SHORT: 'What the channel holds in bitcoin does not pay for closing it together with the primary node now.',
  CLOSE_NOT_OFFERED: 'The primary node cannot close this channel together with the wallet.',
  RECORDS_UNREADABLE: 'The wallet cannot read what it knows of this channel.',
  PAYMENTS_UNDER_WAY: 'A payment is on its way through the channel.',
};
const SAID_AFTER_MS = 600000;
/** What a person is told of that. Nothing where this version has no words for it. */
export function waitNotes(waits: Waits | undefined): string[] {
  const found = waits && waiting[waits.code];
  if (!found) return [];
  const says = typeof found === 'function' ? found(waits) : found;
  return waits.sinceMs >= SAID_AFTER_MS ? [says, `It has been so for about ${lastedText(waits.sinceMs)}.`] : [says];
}
/** Whether somebody has to send a coin for it: there is none, and none is on its way. */
export const asksCoin = (waits: Waits | undefined) => waits?.code === 'EXIT_COIN_SHORT' && !waits.comes;
/** Whether it waits for the Bitcoin server. The line at the top says what to do about that. */
export const blindBy = (waits: { code: string } | undefined) =>
  waits?.code === 'CHAIN_NO_ANSWER' || waits?.code === 'CHAIN_SILENT' ? waits.code : null;

const amountText = (amount: Amount, unit: Unit | null) =>
  'sats' in amount ? sats(amount.sats) : unit ? unitsText(amount.units, unit) : amount.units;

const block = 'A block comes about every ten minutes.';

/** Why there is no offer, or why nothing was switched. Each is true at any later time too. */
const refusals: Record<string, string | ((facts: Facts) => string)> = {
  SWITCH_NOTHING: 'There is nothing to switch: the channel holds too little, or holds that already.',
  SWITCH_FEE_SHORT: 'What is in the channel does not pay the fee of a switch.',
  SWITCH_BELOW_RESERVE: 'One side of the channel holds too little bitcoin for a switch. A payment through the channel can change that.',
  SWITCH_BUSY: 'The channel or its primary node was busy with something else.',
  OFFER_RUNS: 'An earlier offer for this channel had not run out yet.',
  SWITCH_IN_PROGRESS: 'Another switch was under way.',
  PRIMARY_DAILY_LIMIT: 'The primary node had no more offers for this day.',
  QUOTE_EXPIRED: 'The offer had run out.',
  PEER_GAVE_NO_PRICE: 'The primary node had no price then. It can have one again in a few minutes.',
  PEER_UNREACHABLE: 'The primary node did not answer.',
  ASSETS_STARTING: 'The wallet was still starting.',
  SERVICE_DRAINING: 'The wallet was starting again.',
  SWITCH_FEERATE: 'The fee could not be estimated.',
  SWITCH_CHANGED: 'What is in the channel had changed since the offer.',
  SWITCH_NOT_OFFERED: 'The primary node makes no such switch with this wallet.',
  SWITCH_UNFIT: 'This channel cannot be switched. That takes a new channel.',
  SWITCH_PROOFS_TOO_BIG: 'The history of this asset has become too long for a switch.',
  PRIMARY_SHORT: 'The primary node has too little for this switch.',
  PRIMARY_DECLINED: 'This wallet and its primary node did not agree on the switch.',
  SWITCH_RECORDS: 'The wallet could not read what it knows of this channel.',
  RECORDS_UNREADABLE: 'The wallet could not read what it knows of this channel.',
  WALLET_ERROR: 'The wallet could not read what it holds.',
  SWITCH_FAILED: 'One of its steps did not work.',
  PRIMARY_FULL: 'The wallets of the primary node hold about as much together as they may for now. Try again later, or ask its operator.',
  WALLET_NOT_NAMED: 'The primary node sells assets only to wallets that its operator has named, and this one is not among them. Give the operator the ID of this wallet.',
  ASSET_NOT_TAKEN: 'This asset cannot be held here: it was issued too early, or more of it can be issued later. Ask the operator of the primary node.',
  ONE_ASSET_ONLY: 'The primary node can sell only one asset.',
  WALLET_UNSUPPORTED: 'This wallet was not made for assets. Only a new one can hold them.',
  CHAIN_NO_ANSWER: 'Its Bitcoin server did not give this wallet what it needs to check blocks.',
  CHAIN_SILENT: 'The newest block that this wallet knew was more than a day old.',
  // An offer can be a little less than what the wallet would give, and is then the one that passes the bound.
  SWITCH_BELOW_LIMIT: ({ leastSats = 0, givesSats = 0 }) =>
    leastSats
      ? `A switch to an asset takes at least ${sats(leastSats)}${givesSats < leastSats ? `, and this one would give about ${sats(givesSats)}` : ''}. A payment to this wallet can change that.`
      : 'This wallet has too little for a switch to an asset. A payment to it can change that.',
  SWITCH_ABOVE_LIMIT: ({ mostSats = 0, givesSats = 0 }) =>
    mostSats
      ? `A switch to an asset takes at most ${sats(mostSats)}${givesSats > mostSats ? `, and this one would give about ${sats(givesSats)}` : ''}. Pay some of it out first.`
      : 'This wallet has too much for one switch to an asset. Pay some of it out first.',
  SWITCH_FEE_HIGH: ({ feeSats }) =>
    feeSats
      ? `The network fee of this switch is ${sats(feeSats)} now. That is more than a tenth of what it moves.`
      : 'The network fee is more than a tenth of what this switch moves.',
};
/** `shortSats` is the bitcoin that the channel lacks for it, where the wallet knows that. Words with figures of their own say it by them. */
export function refusalText(code: string | null, shortSats?: number | null, facts: Facts = {}): string {
  const says = refusals[code ?? ''] ?? 'The primary node or this wallet refused it.';
  return typeof says === 'function' ? says(facts) : says + (shortSats ? ` It lacks at least ${sats(shortSats)}.` : '');
}

export const switchWords = {
  title: 'Switch',
  to: 'The wallet can switch the bitcoin in its channel to an asset, and back to bitcoin later. You see first what you get.',
  back: (unit: Unit) => `The wallet can switch all its ${nameOf(unit)} back to bitcoin. You see first what you get.`,
  spent: 'All of the asset is spent. The wallet can switch the channel back to bitcoin, for a fee. You see first what it costs.',
  see: (unit: Unit | null) => (unit ? `See what you get in ${nameOf(unit)}` : 'See what you get in bitcoin'),
  cost: 'See what it costs',
  offer: 'The primary node offers this for all that can be switched.',
  nothing: 'All of the asset is spent, so this switch brings nothing. It only costs its fee.',
  gives: 'You give',
  gets: 'You get about',
  fee: 'Fee, already taken off',
  wholeFee: 'Fee',
  ownPart: 'Of that, from the bitcoin in the channel',
  ownFee: 'Fee, from the bitcoin in the channel',
  keeps: 'Bitcoin that stays in the channel',
  stays: 'What stays in the channel is still yours. Payments need some of it, and it can pay the fee of a switch back when the asset does not.',
  receive: 'You can be paid after it, about',
  id: 'ID of the asset',
  proof: 'A name proves nothing, and another asset can have an ID that looks alike. Compare all of it with the one that the issuer gives.',
  price: 'The primary node sets the price. This page cannot say whether it is a good one.',
  time: `The switch needs three blocks. ${block} Until then the channel carries no payment. It goes on when you close this page.`,
  unpaid: (count: number) =>
    count === 1
      ? 'One request of this wallet is not paid yet. Nobody can pay it after the switch.'
      : `${count} requests of this wallet are not paid yet. Nobody can pay them after the switch.`,
  left: (ms: number) => `This offer lasts ${ms > 1000 ? `${Math.ceil(ms / 1000)} seconds` : 'one second'} more.`,
  ranOut: 'This offer has run out. Nothing was switched.',
  another: 'Ask for another offer',
  confirm: 'Switch now',
  cancel: 'Not now',
  refused: 'There was no offer.',
  over: 'Nothing was switched.',
  later: (ms: number) => (ms > 0 ? `You can ask again in ${waitText(ms)}.` : 'You can ask again now.'),
  highFee: 'You can wait until fees are lower, or ask for the offer with this fee.',
  withFee: 'Ask for the offer with this fee',
  read: 'All right',
  phases: {
    starting: 'The wallet asks its primary node to begin the switch.',
    agreeing: 'The wallet and its primary node prepare the switch.',
    confirming: 'The switch is on its way. How many blocks it has is not known now.',
    done: 'The switch is done. The channel is ready in a moment.',
    cancelling: 'The switch is being taken back. The wallet waits until that is certain.',
    closed: 'The channel ended in the middle of the switch.',
    stuck: 'This switch cannot be done any more, and the channel carries no payment. Take the money out.',
  } as Record<string, string>,
  blocks: (has: number, needs: number) =>
    has < needs
      ? `The switch is done when its transaction has ${needs} blocks. It has ${has}. ${block}`
      : `The transaction of the switch has its ${needs} blocks. The switch is done once the wallet and its primary node have taken it up.`,
  unknown: 'How the switch stands is not known now. The wallet keeps asking.',
  goesOn: 'The channel carries no payment until then. This goes on when you close this page, and when Chicory starts again.',
  chain: {
    title: 'On the chain',
    unknown: 'Whether an asset of this wallet lies on the chain cannot be read now. The wallet keeps trying.',
    holds: 'This came back from a channel. It is still yours, and this version of Chicory cannot send it.',
    stays: 'The recovery words do not bring it back. Keep this wallet and the disk of this Umbrel. Sending it will need some bitcoin for the fee. If one side alone ended the channel, the bitcoin of yours that was in it lies there too.',
  },
};

type Figure = [label: string, value: string];
export type SwitchFace = {
  says: string;
  wrong: boolean;
  figures: Figure[];
  /** The asset that somebody is about to get, to be compared by all of its ID. */
  asset: Unit | null;
  notes: string[];
  /** Whether the operator of the primary node has to be given the ID of this wallet. */
  names: boolean;
  /** What can be asked for: a switch to this, at a fee rate where somebody has to name one. */
  choices: { asks: Asks; label: string }[];
  agree: string | null;
  forget: { id: string; label: string } | null;
};
export type Asks = { to: string; satPerVbyte?: number };

/** A channel whose asset is all spent is switched back all the same. */
const nothing = (gives: Amount | null) => !!gives && 'units' in gives && gives.units === '0';

function amounts(gives: Amount | null, gets: Amount | null, unit: Unit | null): Figure[] {
  return nothing(gives) ? [] : [
    ...(gives ? [[switchWords.gives, amountText(gives, unit)] as Figure] : []),
    ...(gets ? [[switchWords.gets, amountText(gets, unit)] as Figure] : []),
  ];
}

function fees(feeSats: number | null, ownFeeSats: number): Figure[] {
  const text = switchWords;
  if (feeSats === null) return [];
  if (!ownFeeSats) return [[text.fee, sats(feeSats)]];
  return ownFeeSats === feeSats ? [[text.ownFee, sats(feeSats)]] : [[text.wholeFee, sats(feeSats)], [text.ownPart, sats(ownFeeSats)]];
}

/** Null where there is nothing to switch and nothing to tell. */
export function switchFace({ channel, switching, offers, leaving }: Coins): SwitchFace | null {
  const text = switchWords;
  const asset = channel?.asset ?? null;
  const spent = asset?.units === '0';
  const open = channel?.step === 'open' && !leaving;
  const choices = !open ? [] : asset
    ? [{ asks: { to: BITCOIN }, label: spent ? text.cost : text.see(null) }]
    : offers.map(unit => ({ asks: { to: unit.assetId }, label: text.see(unit) }));
  const plain = { wrong: false, figures: [], asset: null, notes: [], names: false, choices: [], agree: null, forget: null };
  if (!switching) return choices.length ? { ...plain, says: !asset ? text.to : spent ? text.spent : text.back(asset), choices } : null;
  const { status, to, unit } = switching;
  if (status === 'agreed') {
    const { phase, confirmations, needed, gives, gets, feeSats, ownFeeSats, waits } = switching;
    const known = phase === 'confirming' && confirmations !== null;
    return {
      ...plain,
      says: known ? text.blocks(confirmations, needed) : text.phases[phase ?? ''] ?? text.unknown,
      wrong: channel?.step === 'held',
      figures: [...amounts(gives, gets, unit), ...fees(feeSats, ownFeeSats)],
      notes: [
        ...(blindBy(waits) ? waitNotes(waits) : []),
        ...(channel?.step === 'held' || phase === 'closed' || phase === 'done' ? [] : [text.goesOn]),
      ],
    };
  }
  if (status === 'offer') {
    const { id, gives, gets, feeSats, ownFeeSats, keepsSats, receiveUnits, unpaid, leftMs } = switching;
    const cancel = { id, label: text.cancel };
    if (leftMs <= 0) return { ...plain, says: text.ranOut, choices: [{ asks: { to }, label: text.another }], forget: cancel };
    const toAsset = to !== BITCOIN;
    return {
      ...plain, says: nothing(gives) ? text.nothing : text.offer,
      figures: [
        ...amounts(gives, gets, unit),
        ...fees(feeSats, ownFeeSats),
        ...(toAsset || ownFeeSats ? [[text.keeps, sats(keepsSats)] as Figure] : []),
        ...(receiveUnits ? [[text.receive, unitsText(receiveUnits, unit)] as Figure] : []),
      ],
      asset: toAsset ? unit : null,
      notes: [...(nothing(gives) ? [] : [text.price]), ...(toAsset ? [text.stays] : []), ...(unpaid ? [text.unpaid(unpaid)] : []), text.time, text.left(leftMs)],
      agree: id, forget: cancel,
    };
  }
  const { id, code, shortSats, retryMs, facts } = switching;
  const satPerVbyte = code === 'SWITCH_FEE_HIGH' && open ? facts?.satPerVbyte : undefined;
  return {
    ...plain,
    choices: satPerVbyte ? [...choices, { asks: { to, satPerVbyte }, label: text.withFee }] : choices,
    says: `${status === 'over' ? text.over : text.refused} ${refusalText(code, shortSats, facts)}`,
    notes: satPerVbyte ? [text.highFee] : choices.length && retryMs !== null ? [text.later(retryMs)] : [],
    names: code === 'WALLET_NOT_NAMED',
    forget: id ? { id, label: text.read } : null,
  };
}

export type ChainFace = { says: string; figures: Figure[]; notes: string[] };

/** What came back from a channel and is no bitcoin. */
export function chainFace({ onChain }: Coins): ChainFace | null {
  const { chain } = switchWords;
  if (!onChain) return { says: chain.unknown, figures: [], notes: [] };
  if (!onChain.length) return null;
  return { says: chain.holds, figures: onChain.map(unit => [`${nameOf(unit)} ${unit.shortId}`, unitsText(unit.units, unit)]), notes: [chain.stays] };
}
