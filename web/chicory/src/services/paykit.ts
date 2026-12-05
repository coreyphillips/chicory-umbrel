import type { PaymentEndpoint } from '@coreyphillips/paykit-discovery';
export type { PaymentEndpoint } from '@coreyphillips/paykit-discovery';

/** Read a public Payment List in an isolated worker. Terminating it cancels its outstanding reads. */
export function lookupPaymentList(pubky: string, signal?: AbortSignal): Promise<PaymentEndpoint[]> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL('../../../platform/paykit.worker.ts', import.meta.url), { type: 'module' });
    function clean() {
      worker.terminate();
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    function abort() {
      clean();
      reject(new Error('The payment lookup was cancelled.'));
    }
    function fail(message: string) {
      clean();
      reject(new Error(message));
    }
    const timer = setTimeout(() => fail('The payment lookup timed out.'), 20_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onerror = () => fail('The public Payment List could not be read.');
    worker.onmessage = ({ data }: MessageEvent<PaymentEndpoint[] | null>) => {
      clean();
      if (Array.isArray(data)) resolve(data);
      else reject(new Error('The public Payment List could not be read.'));
    };
    worker.postMessage(pubky);
  });
}
