import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';
import { decodeQrPixels } from '../../web/platform/decodeQrImage.ts';

/** Run in a disposable hosted wallet's Paired phones dialog. Keep invitations off the system clipboard. */
export async function checkPairingCode(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Paired phones' });
  await page.clock.install();
  const makeInvite = page.waitForResponse(reply =>
    reply.request().method() === 'POST' && new URL(reply.url()).pathname.endsWith('/phones/invite'));
  await dialog.getByRole('button', { name: 'Pair a phone' }).press('Enter');
  const issued = await (await makeInvite).json();
  assert.ok(issued.ok && issued.result.uri.startsWith('chicory://pair?'), 'The manager must issue a pairing invitation.');
  const code = dialog.getByRole('button', { name: 'Copy pairing code' });
  await expect(code).toBeFocused();
  const qr = await code.locator('img').evaluate(async image => {
    await image.decode();
    const canvas = document.createElement('canvas');
    const side = Math.round(image.getBoundingClientRect().width);
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0, side, side);
    return { side, bytes: Array.from(ctx.getImageData(0, 0, side, side).data) };
  });
  const decoded = decodeQrPixels({ width: qr.side, height: qr.side, data: Uint8ClampedArray.from(qr.bytes) } as ImageData);
  assert.ok(decoded.length === 1 && decoded[0] === issued.result.uri, 'The visible QR must encode the issued invitation.');

  // Simulate both clipboard APIs without putting even a disposable invite on the user's clipboard.
  const clipboard = await page.evaluateHandle(() => {
    const state = { mode: 'modern', text: '' };
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const command = document.execCommand;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      get: () => state.mode === 'legacy' ? undefined : {
        async writeText(text: string) {
          if (state.mode !== 'modern') throw new Error('Clipboard permission denied');
          state.text = text;
        },
      },
    });
    document.execCommand = action => {
      const field = document.activeElement;
      if (action !== 'copy' || state.mode !== 'legacy' || !(field instanceof HTMLTextAreaElement) ||
        !field.closest('dialog[open]')) return false;
      state.text = field.value.slice(field.selectionStart, field.selectionEnd);
      return true;
    };
    return { state, restore() {
      document.execCommand = command;
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    } };
  });
  try {
    for (const mode of ['modern', 'legacy', 'denied']) {
      await clipboard.evaluate(({ state }, next) => { state.mode = next; state.text = ''; }, mode);
      if (mode === 'modern') await code.click();
      else await code.press('Enter');
      if (mode === 'denied') {
        const field = dialog.getByRole('textbox', { name: 'Pairing code' });
        await field.focus();
        assert.ok(await field.evaluate(input => input.selectionStart === 0 && input.selectionEnd === input.value.length));
        assert.ok(await field.inputValue() === decoded[0], 'Manual copy must select the QR payload.');
      } else {
        await expect(dialog.getByRole('status').filter({ hasText: 'Pairing code copied.' })).toBeVisible();
        await expect.poll(async () => await clipboard.evaluate(({ state }) => state.text) === decoded[0]).toBe(true);
      }
    }
    await page.clock.fastForward(Math.max(0, issued.result.expires - Date.now()) + 500);
    await expect(code).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: 'Pairing code' })).toHaveCount(0);
    await expect(dialog.getByText('Pairing code expired.', { exact: true })).toBeVisible();
    // The manager still uses real time. Align the test browser before issuing the replacement.
    await page.clock.setSystemTime(new Date());
    const replacement = page.waitForResponse(reply =>
      reply.request().method() === 'POST' && new URL(reply.url()).pathname.endsWith('/phones/invite'));
    await dialog.getByRole('button', { name: 'Create a new code' }).press('Enter');
    const renewed = await (await replacement).json();
    assert.ok(renewed.ok && renewed.result.uri !== issued.result.uri);
    await expect(code).toBeFocused();
  } finally {
    await clipboard.evaluate(clipboard => clipboard.restore());
    await clipboard.dispose();
  }
}
