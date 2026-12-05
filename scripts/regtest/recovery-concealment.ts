import { expect, type Page } from '@playwright/test';

export async function checkRecoveryConcealment(page: Page) {
  const reveal = page.getByRole('button', { name: 'Reveal recovery phrase', exact: true });
  const hide = page.getByRole('button', { name: 'Hide phrase', exact: true });
  const lastWord = page.locator('[aria-label="12. about"]');
  const phraseRoute = '**/api/wallets/*/recovery-phrase';
  const delayed = Promise.withResolvers<void>();
  // Only a public test vector reaches the browser. Do not read the host's seed.
  await page.route(phraseRoute, async route => {
    await delayed.promise;
    await route.fulfill({ json: { ok: true, result: { mnemonic: 'abandon '.repeat(11) + 'about' } } });
  });
  try {
    await page.getByRole('navigation', { name: 'Wallet' }).getByRole('button', { name: 'Settings', exact: true }).click();
    const requested = page.waitForRequest(phraseRoute);
    await reveal.click();
    await requested;
    await expect(reveal).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    delayed.resolve();
    await expect(reveal).toBeEnabled();
    await expect(hide).toHaveCount(0);
    await expect(lastWord).toHaveCount(0);
    await reveal.click();
    await expect(hide).toBeVisible();
    await expect(lastWord).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect(hide).toHaveCount(0);
    await expect(lastWord).toHaveCount(0);
    await expect(reveal).toBeEnabled();
  } finally {
    delayed.resolve();
    await page.unroute(phraseRoute);
  }
}
