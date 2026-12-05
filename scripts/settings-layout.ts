import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';

export async function checkSettingsLayout(page: Page, origin: string) {
  for (const [width, height] of [[1360, 900], [990, 650], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/?demo');
    const area = width >= 900 ? page.getByRole('navigation', { name: 'Wallet' }) : page.getByRole('main');
    await area.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const panel = page.getByTestId('scene-settings');
    const title = panel.getByText('Settings', { exact: true });
    const primary = panel.getByRole('button', { name: 'Primary nodes', exact: true });
    await expect(title).toBeInViewport();
    await expect(primary).toBeVisible();
    const network = panel.getByRole('button', { name: 'Change network or Bitcoin server' });
    for (const [row, name, value] of [
      [primary, 'Primary nodes', 'Connected'],
      [network, 'Network & servers', 'mainnet'],
    ] as const) {
      const label = await row.getByText(name, { exact: true }).boundingBox();
      const status = await row.getByText(value, { exact: true }).boundingBox();
      assert.ok(label && status);
      if (width === 320) {
        assert.ok(status.y >= label.y + label.height, name + ' value should be below the label');
      } else {
        assert.ok(status.x >= label.x + label.width - 1, name + ' value should be beside the label');
      }
    }
    const control = panel.getByRole('switch', { name: 'Pay scanned Lightning codes without holding' });
    await expect(control).not.toBeChecked();
    await panel.getByText('Auto-pay', { exact: true }).click();
    await expect(control).toBeChecked();
    await control.press('Space');
    await expect(control).not.toBeChecked();
    const report = panel.getByRole('button', { name: 'Diagnostics', exact: true });
    await report.click();
    await expect(panel.getByRole('heading', { name: 'Wallet report' })).toBeInViewport();
    await expect(title).toBeInViewport();
    await report.click();
    await expect(report).toHaveAttribute('aria-expanded', 'false');
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel).toHaveCount(0);
  }
}
