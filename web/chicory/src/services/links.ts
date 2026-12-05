import { useEffect } from 'react';
import { consumePaymentFragment } from '../../../platform/paymentLink';

/**
 * `bitcoin:` and `lightning:` links handed to the app by another app, a browser
 * or a scanned code elsewhere on the phone.
 *
 * A link only ever *fills in* the send form. It never prepares or sends a
 * payment: the amount and fee still go through the same review the user has to
 * confirm, so an app that can open a URL cannot move money.
 *
 * Links that arrive before a wallet is open are dropped rather than queued.
 * Holding one across an unlock would mean acting on an intent from a moment the
 * user may not remember, and the sender can simply tap it again.
 */
const PAYMENT_SCHEME = /^(bitcoin|lightning):/i;

export function normalizePaymentLink(url: string | null | undefined) {
  if (!url) return '';
  const value = url.trim();
  if (!PAYMENT_SCHEME.test(value)) return '';
  // A bare `lightning:` prefix is not part of the invoice the parser reads.
  return value.replace(/^lightning:/i, '');
}

export function usePaymentLinks(ready: boolean, onRequest: (value: string) => void) {
  useEffect(() => {
    const read = () => {
      const value = consumePaymentFragment(new URL(window.location.href), path => {
        window.history.replaceState(window.history.state, '', path);
      });
      const request = normalizePaymentLink(value);
      if (ready && request && !document.querySelector('dialog[open]')) onRequest(request);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [ready, onRequest]);
}
