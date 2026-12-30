/*
 * The switch of the asset wallet's channel between bitcoin and an asset, as
 * data: what Chicory's server says of it, and what the page says of each state.
 * Every amount is the one that the wallet itself names.
 */
import { nameOf, sats, unitsText, waitText } from './assetAmounts.ts';
import type { Unit } from './assetAmounts.ts';
import type { Coins } from './assetWallet.ts';

type Amount = { sats: number } | { assetId: string; units: string };
type Asked = { id: string | null; to: string; unit: Unit; code: string | null; shortSats: number | null; retryMs: number | null };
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
} | ({ status: 'refused' | 'over' } & Asked);

const BITCOIN = 'bitcoin';

const amountText = (amount: Amount, unit: Unit | null) =>
  'sats' in amount ? sats(amount.sats) : unit ? unitsText(amount.units, unit) : amount.units;

const block = 'A block comes about every ten minutes.';

/** Why there is no offer, or why nothing was switched. Each is true at any later time too. */
const refusals: Record<string, string> = {
  SWITCH_NOTHING: 'There is nothing to switch: the channel holds too little, or holds that already.',
  SWITCH_FEE_SHORT: 'What is in the channel does not pay the fee of a switch.',
  SWITCH_BELOW_RESERVE: 'One side of the channel holds too little bitcoin for a switch. A payment through the channel can change that.',
  SWITCH_BUSY: 'The channel or its primary node was busy with something else.',
  OFFER_RUNS: 'An earlier offer for this channel had not run out yet.',
  SWITCH_IN_PROGRESS: 'Another switch was under way.',
  PRIMARY_DAILY_LIMIT: 'The primary node had no more offers for this day.',
  QUOTE_EXPIRED: 'The offer had run out.',
  PEER_GAVE_NO_PRICE: 'The primary node named no price.',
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
};
/** `shortSats` is the bitcoin that the channel lacks for it, where the wallet knows that. */
export const refusalText = (code: string | null, shortSats?: number | null) =>
  `${refusals[code ?? ''] ?? 'The primary node or this wallet refused it.'}${shortSats ? ` It lacks at least ${sats(shortSats)}.` : ''}`;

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
    stays: 'The recovery words do not bring it back. Keep this wallet and the disk of this Umbrel. Sending it will need some bitcoin for the fee.',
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
  /** What can be asked for. */
  choices: { to: string; label: string; unit: Unit | null }[];
  agree: string | null;
  forget: { id: string; label: string } | null;
};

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
    ? [{ to: BITCOIN, label: spent ? text.cost : text.see(null), unit: null }]
    : offers.map(unit => ({ to: unit.assetId, label: text.see(unit), unit }));
  const plain = { wrong: false, figures: [], asset: null, notes: [], choices: [], agree: null, forget: null };
  if (!switching) return choices.length ? { ...plain, says: !asset ? text.to : spent ? text.spent : text.back(asset), choices } : null;
  const { status, to, unit } = switching;
  if (status === 'agreed') {
    const { phase, confirmations, needed, gives, gets, feeSats, ownFeeSats } = switching;
    const known = phase === 'confirming' && confirmations !== null;
    return {
      ...plain,
      says: known ? text.blocks(confirmations, needed) : text.phases[phase ?? ''] ?? text.unknown,
      wrong: channel?.step === 'held',
      figures: [...amounts(gives, gets, unit), ...fees(feeSats, ownFeeSats)],
      notes: channel?.step === 'held' || phase === 'closed' || phase === 'done' ? [] : [text.goesOn],
    };
  }
  if (status === 'offer') {
    const { id, gives, gets, feeSats, ownFeeSats, keepsSats, receiveUnits, unpaid, leftMs } = switching;
    const cancel = { id, label: text.cancel };
    if (leftMs <= 0) return { ...plain, says: text.ranOut, choices: [{ to, label: text.another, unit: null }], forget: cancel };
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
  const { id, code, shortSats, retryMs } = switching;
  return {
    ...plain, choices,
    says: `${status === 'over' ? text.over : text.refused} ${refusalText(code, shortSats)}`,
    notes: choices.length && retryMs !== null ? [text.later(retryMs)] : [],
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
