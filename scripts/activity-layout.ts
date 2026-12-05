import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';

/** Exercise a visible desktop history column and the phone's collapsible Activity sheet. */
export async function checkActivityLayout(page: Page, origin: string) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const nav = (name: string) => page.getByRole('navigation', { name: 'Wallet' })
    .getByRole('button', { name, exact: true });
  const coffee = page.getByRole('button', { name: /Payment sent, 4,200 sats/ });
  const latest = page.getByRole('button', { name: /Payment received, 150,000 sats/ });
  const search = page.getByRole('textbox', { name: 'Search activity' });
  for (const { width, height } of [{ width: 1360, height: 900 }, { width: 990, height: 640 }, { width: 320, height: 568 }]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/?demo');
    const wide = width >= 900;
    if (!wide) {
      await button('Activity').focus();
      await page.keyboard.press('Tab');
      await expect(latest).toBeFocused();
    }
    await (wide ? nav('Activity') : button('Activity')).click();
    await button('Search activity').click();
    await expect(search).toBeFocused();
    await expect(page.locator('[data-activity-search]')).toHaveCSS('outline-style', 'solid');
    await expect(search).toHaveCSS('outline-style', 'none');
    await page.keyboard.type('coffee');
    await page.keyboard.press('Tab');
    await expect(button('Clear search')).toBeFocused();
    await expect(button('Clear search')).toHaveCSS('outline-style', 'solid');
    await expect(page.locator('[data-activity-search]')).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Shift+Tab');
    await expect(search).toBeFocused();
    await expect(coffee).toBeVisible();
    await expect(latest).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
    await expect(button('Search activity')).toBeFocused();
    await expect(latest).toBeVisible();
    const filter = await button('Sent').boundingBox();
    assert.ok(filter && filter.width >= 44 && filter.height >= 44);
    const column = page.locator('[data-pane="activity"]');
    const previous = wide ? await column.boundingBox() : null;
    await coffee.click();
    await expect(button('Add a private note')).toBeVisible();
    if (wide) {
      assert.deepEqual(await column.boundingBox(), previous);
      await expect(coffee).toHaveAttribute('aria-current', 'true');
      await latest.click();
      await expect(latest).toHaveAttribute('aria-current', 'true');
      await expect(coffee).not.toHaveAttribute('aria-current', 'true');
    }
    await page.keyboard.press('Escape');
    await expect(button('Add a private note')).toHaveCount(0);
    await expect(coffee).toBeInViewport();
  }
  // A previously filtered desktop sidebar becomes an unfiltered preview on the phone.
  await page.setViewportSize({ width: 990, height: 640 });
  await page.goto(origin + '/?demo');
  await button('Search activity').click();
  await expect(search).toBeFocused();
  await page.keyboard.type('coffee');
  await expect(latest).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(button('Activity')).toBeVisible();
  await expect(latest).toBeVisible();
}
