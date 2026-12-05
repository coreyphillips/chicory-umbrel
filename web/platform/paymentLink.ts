/** A payment fragment stays out of the request to the Umbrel gateway. */
export function consumePaymentFragment(url: URL, replace: (path: string) => void): string {
  if (!url.hash.startsWith('#pay=')) return '';
  replace(url.pathname + url.search);
  let value: string;
  try { value = decodeURIComponent(url.hash.slice(5)).trim(); } catch { return ''; }
  return value.length <= 16384 && /^(bitcoin|lightning):\S/i.test(value) ? value : '';
}
