import assert from 'node:assert/strict';
import { expect, type Browser, type Locator } from '@playwright/test';

const viewports = [
  { width: 320, height: 568, beside: false },
  { width: 390, height: 844, beside: false },
  { width: 667, height: 375, beside: true },
  { width: 990, height: 640, beside: true },
  { width: 1360, height: 900, beside: false },
];

async function checkKeypad(form: Locator, beside: boolean, label: string) {
  const fields = form.locator('[data-amount-fields]');
  const keypad = form.locator('[data-amount-keypad]');
  const keys = keypad.getByRole('button');
  await expect(keys).toHaveCount(11);
  await expect(keypad, label + ' keypad').toBeInViewport({ ratio: 0.99 });
  const boxes = await keys.evaluateAll(elements => elements.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height, name: element.getAttribute('aria-label') };
  }));
  assert.deepEqual(boxes.map(box => box.name), [...'1234567890', 'Delete last digit'], label);
  const rows = Map.groupBy(boxes, box => Math.round(box.y));
  assert.deepEqual([...rows.values()].map(row => row.length), [3, 3, 3, 2], label);
  for (const key of boxes) {
    assert.ok(key.width >= 44 && key.height >= 44, label + ' target is too small for ' + key.name);
  }
  const field = await fields.boundingBox();
  const pad = await keypad.boundingBox();
  assert.ok(field && pad, label);
  if (beside) assert.ok(field.x + field.width <= pad.x + 1, label + ' fields and keypad should be side by side');
  else assert.ok(field.y + field.height <= pad.y + 1, label + ' keypad should be below the fields');
}

/** Exercise the fitted form before any input or automatic scrolling can bring a clipped key into view. */
export async function checkPaymentLayout(browser: Browser, origin: string) {
  const context = await browser.newContext({ hasTouch: true, reducedMotion: 'reduce' });
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !/^\/(?:api|wallets)\b/.test(url.pathname) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const { width, height, beside } of viewports) {
      await page.setViewportSize({ width, height });
      await page.goto(origin + '/?demo');
      await page.getByRole('button', { name: 'Receive', exact: true }).first().click();
      for (const scene of ['Receive', 'Send']) {
        if (scene === 'Send') {
          await page.evaluate(() => { location.hash = 'pay=' + encodeURIComponent('bitcoin:1BoatSLRHtKNngkdXEeobR76b53LETtpyT'); });
        }
        const actionName = scene === 'Send' ? 'Review payment' : 'Continue';
        const form = page.locator('[data-amount-form]').filter({ has: page.getByRole('button', { name: actionName, exact: true }) });
        const amount = form.locator('[data-amount-entry]');
        const action = form.getByRole('button', { name: actionName, exact: true });
        const label = scene + ' at ' + width + 'x' + height;
        await expect(amount, label + ' amount').toBeInViewport({ ratio: 0.99 });
        await expect(action, label + ' action').toBeInViewport({ ratio: 0.99 });
        await checkKeypad(form, beside, label);
        const presets = form.locator('[data-amount-fields] [data-amount-presets]').getByRole('button');
        await expect(presets).toHaveCount(scene === 'Receive' ? 3 : 1);
        for (const chip of await presets.all()) {
          await expect(chip, label + ' preset').toBeInViewport({ ratio: 1 });
        }
        await form.getByRole('button', { name: '7', exact: true }).tap();
        await expect(amount).toHaveText(/7(?: sats)?$/);
        await amount.focus();
        await page.keyboard.press('8');
        await expect(amount).toHaveText(/78(?: sats)?$/);
        await page.keyboard.press('Backspace');
        await expect(amount).toHaveText(/7(?: sats)?$/);
        await expect(action).toBeEnabled();
        if (scene === 'Receive') {
          await form.getByRole('button', { name: '1,000', exact: true }).tap();
          await expect(amount).toHaveText(/1,000(?: sats)?$/);
          const pencil = form.getByRole('button', { name: 'Add a note', exact: true });
          await pencil.tap();
          const note = form.getByRole('textbox', { name: 'Note · optional' });
          await expect(note, label + ' note').toBeInViewport({ ratio: 1 });
          await expect(note).toBeFocused();
          await page.keyboard.type('Coffee');
          await expect(note).toHaveValue('Coffee');
          await expect(note, label + ' active note').toBeInViewport({ ratio: 1 });
          await expect(action, label + ' action with note').toBeInViewport({ ratio: 1 });
          await checkKeypad(form, beside, label + ' with note');
          await pencil.tap();
          await expect(note).toHaveCount(0);
          await pencil.tap();
          await expect(note).toBeFocused();
          await expect(note).toHaveValue('Coffee');
          if (width === 1360) {
            // Returning from a quote remounts the editor with its draft intact.
            await action.click();
            await page.getByRole('button', { name: 'Edit amount' }).click();
            await expect(note).toHaveValue('Coffee');
            await expect(note).not.toBeFocused();
            await note.fill('');
            await pencil.click();
            await expect(note).toHaveCount(0);
            await pencil.click();
            await expect(note).toBeFocused();
            await expect(note).toHaveValue('');
            const nav = page.getByRole('navigation', { name: 'Wallet' });
            await nav.getByRole('button', { name: 'Activity' }).click();
            await expect(nav.getByRole('button', { name: 'Activity' })).toHaveAttribute('aria-current', 'page');
            await expect(note).toHaveCount(0);
            await nav.getByRole('button', { name: 'Receive' }).click();
            await expect(nav.getByRole('button', { name: 'Receive' })).toHaveAttribute('aria-current', 'page');
            await expect(page.locator('input[aria-label="Note · optional"]:focus')).toHaveCount(0);
          }
        }
      }
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
