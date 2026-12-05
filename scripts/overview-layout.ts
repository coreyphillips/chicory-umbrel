import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';

export async function checkOverviewLayout(page: Page, origin: string) {
  const main = page.getByRole('main');
  const home = main.locator('[data-pane="home"]');
  const button = (name: string) => main.getByRole('button', { name, exact: true });
  const balance = home.getByRole('button', { name: /^Total balance / });

  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto(origin + '/?demo');
  const privacy = button('Hide balances');
  const target = await privacy.boundingBox();
  assert.ok(target && target.height >= 44 && target.width >= 44);
  await privacy.press('Enter');
  await expect(home.getByRole('button', { name: 'Balance hidden' })).toBeVisible();
  await button('Show balances').press('Enter');
  await expect(balance).toBeInViewport({ ratio: 0.99 });

  const fullBalance = await home.getByTestId('home-total').boundingBox();
  assert.ok(fullBalance);

  // Resize this same wallet so the measured sheet and action positions must
  // follow the window. Check every target before Playwright can scroll to it.
  for (const viewport of [{ width: 390, height: 844 }, { width: 667, height: 375 }, { width: 320, height: 430 }]) {
    await page.setViewportSize(viewport);
    const grip = button('Activity');
    const firstPayment = main.getByRole('button', { name: /^Payment received, 150,000 sats/ }).first();
    for (const control of [balance, home.getByRole('button', { name: 'Send', exact: true }),
      button('Scan a payment request'), home.getByRole('button', { name: 'Receive', exact: true }), grip, firstPayment]) {
      await expect(control).toBeInViewport({ ratio: 0.99 });
    }
    if (viewport.height === 375) {
      const compactBalance = await home.getByTestId('home-total').boundingBox();
      assert.ok(compactBalance && compactBalance.height < fullBalance.height);
    }
    const scan = await button('Scan a payment request').boundingBox();
    const sheet = await grip.boundingBox();
    assert.ok(scan && sheet && scan.y + scan.height <= sheet.y);
    await grip.click();
    await expect(button('Search activity')).toBeVisible();
    await button('Close').click();
    await expect(button('Settings')).toBeVisible();
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(privacy).toBeVisible();
  await expect.poll(async () => (await home.getByTestId('home-total').boundingBox())?.height).toBe(fullBalance.height);
}
