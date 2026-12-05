import type { Unit } from '../theme';
import { cachedAmountFormat, loadAmountFormat, saveAmountFormat } from '../../../platform/amountFormat';
import type { AmountFormat } from '../../../platform/amountFormat';

export interface Face {
  unit: Unit;
  symbol: boolean;
}

export const DEFAULT_FACE: Face = { unit: 'sats', symbol: true };
const formats: Record<AmountFormat, Face> = {
  symbol: DEFAULT_FACE,
  sats: { unit: 'sats', symbol: false },
  btc: { unit: 'btc', symbol: false },
};

export const cachedFacePreference = async () => formats[await cachedAmountFormat()];
export const loadFacePreference = async () => formats[await loadAmountFormat()];
export const saveFacePreference = (face: Face) =>
  saveAmountFormat(face.unit === 'btc' ? 'btc' : face.symbol ? 'symbol' : 'sats');
