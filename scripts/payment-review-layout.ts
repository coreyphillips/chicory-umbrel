import { expect, type Page } from '@playwright/test';

export async function checkPaymentReviewLayout(page: Page, origin: string, request: string) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(origin + '/?demo');
  await expect(button('Refresh wallet')).toBeVisible();
  await page.evaluate(value => { location.hash = 'pay=' + encodeURIComponent(value); }, request);
  await button('Review payment').click();
  await expect(button('Send 1,000 sats')).toBeInViewport({ ratio: 1 });

  await page.goto(origin + '/?demo');
  await button('Receive').click();
  await button('1,000').click();
  await button('Continue').click();
  await expect(button('Create request')).toBeInViewport({ ratio: 1 });
  await button('Create request').click();
  const qr = button('Payment request QR code');
  for (const control of [qr, button('Share request'), button('Copy request'), button('Create another request')]) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await qr.click();
  const enlarged = page.getByRole('img', { name: 'Payment request QR code', exact: true });
  await expect(enlarged).toBeInViewport({ ratio: 1 });
  // Desktop keeps Activity alongside the wallet. The whole code must fit its
  // own pane even when the browser window is much wider.
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(enlarged).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 990, height: 650 });
  await expect(enlarged).toBeInViewport({ ratio: 1 });
  await button('Close enlarged QR code').click();
  await expect(qr).toBeInViewport({ ratio: 1 });
  await expect(button('Copy request')).toBeInViewport({ ratio: 1 });
}
