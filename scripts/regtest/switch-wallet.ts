import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

export async function switchWallet(page: Page, record: { id: string; name: string; network: string }) {
  const rail = page.getByRole('navigation', { name: 'Wallet' });
  const area = await rail.isVisible() ? rail : page.getByRole('main');
  await area.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Switch wallet', exact: true }).click();
  await page.getByRole('button', { name: record.name + ' · ' + record.network, exact: true }).click();
  await expect(page.locator('.browser-wallet-identity')).toHaveAttribute('data-wallet', record.id);
  await expect(page.getByRole('main').getByRole('button', { name: 'Send', exact: true }).first()).toBeEnabled();
}
