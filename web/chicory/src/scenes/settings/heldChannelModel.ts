import type { FundingHold } from '@beignet/wallet-core';
import { copy } from '../../design/copy';
import type { ForceCloseQuote } from '../../services/recovery';
import type { StatusWords } from './hubModel';

/*
 * A channel on hold after a cancelled transfer, or being checked for one, as
 * Channel recovery shows it (REDESIGN.md 6, Settings), as plain data, so each
 * case is a table test: what the row says, what is held and why, and, per
 * channel, the way out or the reason there is none.
 */

const words = copy.settings.hold;

/** What was cancelled, and how much when that is known. */
type Cancelled = { kind: FundingHold['cancelled']['kind']; sats: number | null };

/** One held or checked channel. */
export interface HeldChannelRow {
  channelId: string;
  /** Names it where there are several. */
  name: string | null;
  /** The wallet can close it by itself. */
  close: boolean;
  /** Something comes back to the wallet with that. */
  returns: boolean;
  /** What can be done, or why nothing can. */
  words: string;
  /** Payments that were under way in it, which wait with it. */
  waiting: string | null;
}

/** All that Channel recovery says of a hold. */
export interface HeldPanel {
  glyph: 'onHold' | 'checking';
  title: string;
  /** Said once, above the channels; while checking each channel says it. */
  why: string | null;
  figures: { label: string; sats: number }[];
  /** Set while the figure still counts what was cancelled. */
  includes: Cancelled | null;
  channels: HeldChannelRow[];
}

const shortId = (id: string) =>
  id.length > 16 ? `${id.slice(0, 8)}...${id.slice(-6)}` : id;

/** The Channel recovery row's value while a channel is on hold or being checked, or null. */
export function holdValue(hold: FundingHold | undefined): StatusWords | null {
  if (!hold) return null;
  const checking = hold.state === 'checking';
  const said = words.value[checking ? 'checking' : hold.exit ?? 'none'];
  return {
    words: said,
    look: checking ? 'seeking' : 'stopped',
    attention: true,
    said,
  };
}

function rowWords(
  channel: FundingHold['channels'][number],
  kind: Cancelled['kind'],
  returns: boolean,
): string {
  if (channel.state === 'checking')
    return words.checking(kind, channel.confirmations);
  if (channel.exit === 'close')
    return returns ? words.exit(kind) : words.exitEmpty;
  switch (channel.blockedBy) {
    case 'used-since':
    case 'not-kept':
    case 'earlier-unconfirmed':
      return words.blocked[channel.blockedBy](kind);
    default:
      return words.blocked.other();
  }
}

/** What Channel recovery says of `hold`. */
export function heldPanel(hold: FundingHold): HeldPanel {
  const checking = hold.state === 'checking';
  const named = hold.channels.length > 1;
  const several = hold.channels.filter(c => c.state === 'held').length > 1;
  const { kind } = hold.cancelled;
  const sats = hold.cancelled.sats ?? null;
  const returns = hold.sats > 0;
  return {
    glyph: checking ? 'checking' : 'onHold',
    title: checking ? words.checkingTitle : words.title(several),
    why: checking ? null : words.why(kind, several),
    figures: [
      { label: checking ? words.checked : words.amount, sats: hold.sats },
      ...(!checking && !hold.includesCancelled && sats !== null
        ? [{ label: words.cancelled(kind), sats }]
        : []),
    ],
    includes: hold.includesCancelled ? { kind, sats } : null,
    channels: hold.channels.map(channel => ({
      channelId: channel.channelId,
      name: named ? words.channel(shortId(channel.channelId)) : null,
      close: channel.state === 'held' && channel.exit === 'close',
      returns,
      words: rowWords(channel, kind, returns),
      waiting: channel.paymentsUnderWay ? words.waiting : null,
    })),
  };
}

/** How long `blocks` take, in words: 6 an hour. */
function about(blocks: number): string {
  const hours = Math.max(1, Math.round(blocks / 6));
  if (hours < 24) return hours === 1 ? 'about an hour' : `about ${hours} hours`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'about a day' : `about ${days} days`;
}

/** What a force close costs and how long it takes, as far as that is known. */
export function closeTerms(quote: ForceCloseQuote | null): {
  feeSats: number | null;
  time: string;
} {
  const blocks = quote?.delayBlocks ?? null;
  return {
    feeSats: quote?.feeSats ?? null,
    time: words.wait(blocks, blocks === null ? '' : about(blocks)),
  };
}

/** The engine's own answers that it did not start the close. */
const REFUSED = new Set([
  'FORCE_CLOSE_FAILED',
  'FORCE_CLOSE_REVOKED',
  'CHANNEL_NOT_FOUND',
  'INVALID_PARAMS',
]);

/** What to say of a force close that did not answer with success. */
export function closeRefusal(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && REFUSED.has(code)
    ? words.refused
    : words.uncertain;
}
