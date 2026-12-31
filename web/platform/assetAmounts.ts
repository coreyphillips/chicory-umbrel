/* Amounts of bitcoin and of an asset, and waits, in words. */
import { formatUnits } from '@beignet/wallet-core';

export type Unit = {
  assetId: string;
  /** The first and the last characters of the ID, which another asset can have too. */
  shortId: string;
  /** What its issuer calls it. Null is not known yet. */
  name: string | null;
  ticker: string | null;
  decimals: number | null;
};
export type Units = Unit & { units: string | null };

export const sats = (amount: number) => amount.toLocaleString('en-US') + ' sats';
/** What somebody else named stays by itself, whichever way it is written. */
const apart = (name: string) => `\u{2068}${name}\u{2069}`;
export const nameOf = ({ name, ticker, shortId }: Unit) => apart(name ?? ticker ?? shortId);
/** Without its decimals an amount can only be told in the smallest parts. */
export const unitsText = (units: string | null, { ticker, name, shortId, decimals }: Unit) =>
  units === null ? 'not known now' : `${formatUnits(units, decimals)}${decimals === null ? ' smallest parts of' : ''} ${apart(ticker ?? name ?? shortId)}`;

/** About how long something has lasted by now. */
export function lastedText(ms: number): string {
  const minutes = Math.round(ms / 60000);
  const hours = Math.round(ms / 3600000);
  if (minutes < 60) return `${minutes} minutes`;
  if (hours < 48) return hours === 1 ? 'an hour' : `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

/** A wait in words, never shorter than it is. */
export function waitText(ms: number): string {
  const minutes = Math.ceil(ms / 60000);
  if (ms <= 60000) return 'a minute';
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? 'an hour' : `${hours} hours`;
}
