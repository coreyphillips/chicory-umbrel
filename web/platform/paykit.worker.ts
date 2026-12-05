import { getPaymentList } from '@coreyphillips/paykit-discovery';

/** Only public identity lookups run here. Resolving payment details never calls the wallet. */
self.onmessage = async ({ data: pubky }: MessageEvent<string>) => {
  try {
    self.postMessage(await getPaymentList(pubky));
  } catch {
    self.postMessage(null);
  }
};
