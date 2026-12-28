import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { answers, config, wallet as bitcoinWallet } from './held-channel.ts';
import { coins, depositAddress, electrum, failing, Host, node, PHRASE, sending, TO, wallet } from '../web/platform/assetWallet.fixture.ts';
import { words } from '../web/platform/assetWallet.ts';
import { decodeQrPixels } from '../web/platform/decodeQrImage.ts';

/*
 * The asset wallet's dialog in a browser, over a stand-in for Chicory's server
 * that can lose an answer. The demo has no such wallet. CHICORY_SHOTS names a
 * folder for a picture of every state, as wide as a desktop and as a phone.
 */
const shots = process.env.CHICORY_SHOTS;
const DESKTOP = { width: 1360, height: 900 };
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 320, height: 568 };
const PRIMARY = bitcoinWallet.lfbw.primaryUri;
const WORD = PHRASE.split(' ')[5];
// What the recovery phrase of every wallet says.
const recovery = {
  pending: 'Save your recovery phrase.', heading: 'Recovery phrase', reveal: 'Reveal recovery phrase',
  saved: 'I saved my recovery phrase', channels: /current channel state/,
};

/** Opens a bitcoin wallet on this network. `host` answers for the asset wallet, or this Chicory has none. */
async function openWallet(page: Page, origin: string, network: string, host: Host | null) {
  const own = { ...bitcoinWallet, id: 'other', name: 'Spending', network, electrum };
  const engine = answers({ state: 'open', onChain: 0, closed: [] });
  const known: Record<string, unknown> = {
    '/api/config': { ...config, defaultNetwork: network, supportedNetworks: ['mainnet', 'regtest'] },
    '/api/wallets': [own], '/api/wallets/other': own, '/api/wallets/other/start': own, '/api/wallets/other/activity': [],
    '/api/wallets/first-open': own, '/api/peers': [],
    ...Object.fromEntries(Object.entries(engine).map(([path, result]) => ['/wallets/other/api' + path, result])),
  };
  await page.unroute('**/*');
  await page.route('**/*', async route => {
    const request = route.request();
    const { origin: from, pathname } = new URL(request.url());
    if (from !== origin) return route.abort();
    if (!/^\/(?:api|wallets)\//.test(pathname)) return route.continue();
    if (pathname in known) return route.fulfill({ json: { ok: true, result: known[pathname] } });
    if (!host || !/^\/api\/asset-wallets|\/w1\b/.test(pathname))
      return route.fulfill({ status: 404, json: { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } } });
    try {
      const reply = await host.fetch(pathname, {
        method: request.method(), headers: request.headers(), body: request.postData() ?? undefined, redirect: 'error',
      });
      await route.fulfill({ status: reply.status, contentType: 'application/json', body: await reply.text() });
    } catch { await route.abort().catch(() => {}); }
  });
  await page.goto(origin + '/');
}

/** Settings of that wallet, once nothing in it moves any more. */
async function openSettings(page: Page) {
  await expect(page.getByRole('button', { name: /^Total balance / })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const panel = page.getByTestId('scene-settings');
  await expect(panel.getByRole('button', { name: 'Paired phones', exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  return panel;
}

/** Where everything is, and what it says. */
const drawing = (panel: Locator) => panel.evaluate(scene => [...scene.querySelectorAll('*')].map(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return [node.tagName, x, y, width, height, node.childElementCount ? '' : node.textContent].join(' ');
}));

/** Text or controls that are cut off, too small to touch or without a name, at this size of text. */
const flaws = (dialog: Locator, size: string) => dialog.evaluate((node, fontSize) => {
  document.documentElement.style.fontSize = fontSize;
  const found = [...node.querySelectorAll<HTMLElement>('*')].flatMap(each => {
    const control = each.matches('button, [role="button"], input, textarea');
    const name = each.ariaLabel || each.innerText || (each as HTMLInputElement).labels?.[0]?.innerText;
    // One pixel wide is a line that is only read out.
    const flaw = !each.matches('input, textarea') && each.clientWidth > 1 && each.scrollWidth > each.clientWidth + 1 ? 'is cut off'
      : control && each.getBoundingClientRect().height < 43.5 ? 'is too small'
      : control && !name ? 'has no name' : null;
    return flaw ? [`${each.outerHTML.slice(0, 120)} ${flaw}`] : [];
  });
  if (node.scrollWidth > node.clientWidth) found.push('the dialog scrolls sideways');
  document.documentElement.style.fontSize = '';
  return found;
}, size);

export async function checkAssetWallet(browser: Browser, origin: string) {
  if (shots) mkdirSync(shots, { recursive: true });
  const context = await browser.newContext({ viewport: DESKTOP, reducedMotion: 'reduce' });
  const errors: string[] = [];
  const logged: string[] = [];
  const newTab = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => logged.push(message.text()));
    return page;
  };
  try {
    // On mainnet nothing is new, whatever this Chicory can do on another network.
    const drawn: string[][] = [];
    for (const host of [null, new Host()]) {
      const page = await newTab();
      for (const size of [DESKTOP, { width: 990, height: 650 }, PHONE, NARROW]) {
        await page.setViewportSize(size);
        await openWallet(page, origin, 'mainnet', host);
        const panel = await openSettings(page);
        await expect(panel.getByRole('button', { name: words.title })).toHaveCount(0);
        drawn.push(await drawing(panel));
      }
      await page.close();
    }
    assert.deepEqual(drawn.slice(4), drawn.slice(0, 4));

    const host = new Host();
    const page = await newTab();
    await openWallet(page, origin, 'regtest', host);
    const dialog = page.getByRole('dialog', { name: words.title });
    const alert = dialog.getByRole('alert');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    const heading = (name: string) => dialog.getByRole('heading', { name, exact: true });
    const field = (name: string) => dialog.getByRole('textbox', { name });
    const says = (text: string) => expect(dialog.getByText(text, { exact: true }).first()).toBeVisible();
    const show = (one: ReturnType<typeof wallet>, its: Host['coins'] = coins({ confirmedSats: 0 })) => {
      host.overview = { ...host.overview, wallets: [one] };
      host.coins = its;
    };
    let pictures = 0;
    const picture = async (name: string, whole?: Locator) => {
      if (!shots) return;
      const number = String(++pictures).padStart(2, '0');
      for (const [label, { width, height }] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
        await page.setViewportSize({ width, height });
        // High enough for all of it.
        const needs = whole ? await whole.evaluate(node => node.scrollHeight + 34) : 0;
        await page.setViewportSize({ width, height: Math.max(height, needs) });
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(shots, `${number}-${name}-${label}.png`) });
      }
      await page.setViewportSize(DESKTOP);
    };
    /** What holds in every state, at every width and with text of twice the size. */
    const sound = async (name: string) => {
      // The words take it after they have come in.
      await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement)), name + ': the focus is in the dialog').toBe(true);
      for (const size of [DESKTOP, PHONE, NARROW]) {
        await page.setViewportSize(size);
        for (const text of ['100%', '200%'])
          assert.deepEqual(await flaws(dialog, text), [], `${name}, ${size.width} wide, text at ${text}`);
      }
      await page.setViewportSize(DESKTOP);
      await picture(name, dialog);
    };

    // Settings names it below the phones, and the keyboard opens it.
    const row = (await openSettings(page)).getByRole('button', { name: words.title, exact: true });
    await expect(row).toBeVisible();
    let tell!: () => void;
    host.next.set('GET list', new Promise<void>(resolve => { tell = resolve; }));
    await row.press('Enter');
    await expect(heading(words.title)).toBeFocused();
    await says(words.reading);
    await sound('reading');
    host.away = true;
    tell();
    await says(words.away);
    await sound('reading-away');
    host.away = false;
    await says(words.about);
    await says(words.bitcoinOnly);
    await says(words.warning);
    await sound('before');

    // It is made once. The page can be closed and loaded again while it is.
    host.next.set('POST list', { code: 'ELECTRUM_UNREACHABLE' });
    await button(words.make).press('Enter');
    await expect(alert).toHaveText(words.problems.ELECTRUM_UNREACHABLE as string);
    await sound('before-refused');
    let finish!: () => void;
    host.next.set('POST list', new Promise<void>(resolve => { finish = resolve; }));
    await button(words.make).press('Enter');
    await expect(button(words.busy.make)).toBeFocused();
    await expect(dialog.getByRole('status').filter({ hasText: words.busy.make })).toHaveCount(1);
    await sound('before-busy');
    host.overview.making = ['regtest'];
    await says(words.making);
    await sound('making');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeFocused();
    await page.reload();
    await (await openSettings(page)).getByRole('button', { name: words.title, exact: true }).click();
    await says(words.making);
    await expect(button(words.make)).toHaveCount(0);
    host.overview.making = [];
    finish();

    // Then its words, and nothing else before they are written down, in any window.
    const second = await newTab();
    await openWallet(second, origin, 'regtest', host);
    await (await openSettings(second)).getByRole('button', { name: words.title, exact: true }).click();
    const other = second.getByRole('dialog', { name: words.title });
    for (const each of [dialog, other]) {
      await expect(each.getByRole('heading', { name: recovery.pending })).toBeVisible();
      await expect(each.getByText(words.warning)).toBeVisible();
      await expect(each.getByRole('heading', { name: words.primary.title })).toHaveCount(0);
      await expect(each.getByRole('heading', { name: words.deposit.title })).toHaveCount(0);
    }
    await page.bringToFront();
    await sound('words-hidden');
    const word = dialog.getByText(WORD, { exact: true });
    await button(recovery.reveal).press('Enter');
    await expect(word).toBeVisible();
    await says(words.phrase.only);
    await expect(dialog.getByText(recovery.channels)).toHaveCount(0);
    await sound('words');
    const kept = await page.evaluate(() =>
      JSON.stringify([location.href, history.state, document.title, document.cookie, { ...localStorage }, { ...sessionStorage }]));
    assert.ok(!kept.includes(WORD), 'the words are kept in the browser');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(word).toHaveCount(0);
    assert.ok(!(await page.content()).includes(WORD), 'the words are still in the page');
    await button(recovery.reveal).press('Enter');
    await button(recovery.saved).click();
    await page.waitForTimeout(500);
    assert.deepEqual([host.of('POST phrase-saved'), host.of('POST deposit-address')], [[], []], 'a tap says nothing');
    // Its request is lost: they are not written down for the server, so they are asked for again.
    host.next.set('POST phrase-saved', 'lost request');
    await button(recovery.saved).click({ delay: 1100 });
    await expect(alert).toHaveText(words.problems.LOST as string);
    await expect(heading(recovery.pending)).toBeVisible();
    // They leave in a copy that keeps the width of the window they were in.
    await expect(word).toHaveCount(0);
    await sound('words-lost');
    await button(recovery.reveal).press('Enter');
    await button(recovery.saved).press('Enter', { delay: 1100 });
    await expect(heading(words.primary.title)).toBeFocused();
    await expect(heading(recovery.heading)).toBeVisible();
    await expect(other.getByRole('heading', { name: words.primary.title })).toBeVisible();

    // They can be read again, and nobody asks any more whether they are written down.
    host.next.set('POST recovery-phrase', { code: 'NO_SEED' });
    await button(recovery.reveal).press('Enter');
    await says(words.problems.NO_SEED as string);
    await expect(button(recovery.reveal)).toBeFocused();
    await sound('words-refused');
    await button(recovery.reveal).press('Enter');
    await expect(word).toBeVisible();
    await expect(button(recovery.saved)).toHaveCount(0);
    await sound('words-again');
    await button('Hide phrase').press('Enter');
    await expect(word).toHaveCount(0);

    // One node. The one of the wallet beside it is there already.
    const uri = field(words.primary.label);
    await expect(uri).toHaveValue(PRIMARY);
    await says(words.primary.suggested);
    await expect(heading(words.deposit.title)).toHaveCount(0);
    await sound('primary');
    host.next.set('PATCH state', { code: 'BAD_PRIMARY' });
    await uri.fill('somebody');
    await button(words.primary.use).press('Enter');
    await expect(alert).toHaveText(words.problems.BAD_PRIMARY as string);
    await expect(uri).toHaveValue('somebody');
    await sound('primary-refused');
    await uri.fill(` ${PRIMARY}\n`);
    await button(words.primary.use).press('Enter');
    await says(words.primary.converts);
    await expect(heading(words.primary.title)).toBeFocused();
    await expect(dialog.getByRole('listitem')).toHaveText('Regtest dollars a5a5a5\u{2026}a5a5a5');
    await says(words.primary.proof);

    // The code that is drawn holds the address that is written.
    const code = dialog.getByRole('img', { name: words.deposit.code });
    await says(depositAddress(0));
    const pixels = await code.evaluate(async node => {
      const image = node as HTMLImageElement;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = image.naturalWidth;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return { side: canvas.width, bytes: [...context.getImageData(0, 0, canvas.width, canvas.height).data] };
    });
    assert.deepEqual(decodeQrPixels({ width: pixels.side, height: pixels.side, data: Uint8ClampedArray.from(pixels.bytes) } as ImageData),
      ['bitcoin:' + depositAddress(0)]);
    await sound('deposit');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
    }));
    await button(words.deposit.copy).press('Enter');
    await says(words.deposit.copied);
    assert.equal(await page.evaluate(() => document.body.dataset.copied), depositAddress(0));

    // Another node can be named, or not after all.
    await button(words.primary.change).press('Enter');
    await expect(uri).toHaveValue('');
    await uri.focus();
    await sound('primary-change');
    await page.keyboard.press('Escape');
    await expect(uri).toHaveCount(0);
    await expect(heading(words.primary.title)).toBeFocused();
    show(wallet({ module: { primary: { ...node, connected: false } } }));
    await says(words.primary.away);
    await expect(dialog.getByRole('listitem')).toHaveCount(0);
    await sound('primary-away');
    show(wallet({ module: { primary: { ...node, converts: false } } }));
    await says(words.primary.cannot);
    await sound('primary-cannot-switch');

    // What arrives, and what is not known.
    show(wallet(), coins({ confirmedSats: 0, arrivingSats: 60000 }));
    await says('60,000 sats');
    await says(words.deposit.small(100000));
    await expect(heading(words.sending.title)).toHaveCount(0);
    await sound('deposit-arriving');
    show(wallet(), 'NOT_SYNCED');
    await says(words.deposit.unknown);
    await expect(code).toHaveCount(0);
    await sound('deposit-unknown');

    // Sent back: the fee first, and then once, though the answer is lost.
    show(wallet(), coins());
    await says('150,000 sats');
    const to = field(words.sending.label);
    host.next.set('POST sending', { code: 'BAD_ADDRESS' });
    await to.fill('bc1qmainnet');
    await to.press('Enter');
    await expect(alert).toHaveText('This is not a bitcoin address on regtest.');
    await sound('sending-refused');
    await to.fill(TO);
    await to.press('Enter');
    const amounts = words.sending.amounts(149780, 220);
    await says(amounts);
    await says(TO);
    await expect(heading(words.sending.title)).toBeFocused();
    await expect(other.getByText(amounts)).toBeVisible();
    await sound('sending-review');
    host.away = true;
    await says(words.awayNow);
    await expect(button(words.sending.send)).toHaveAttribute('aria-disabled', 'true');
    await button(words.sending.send).press('Enter');
    await sound('away');
    host.away = false;
    await says(words.running);
    assert.deepEqual(host.of('POST sending/confirm'), [], 'nothing is pressed while nobody answers');
    const answer = host.answer;
    host.answer = (route, ...rest) => {
      const result = answer.call(host, route, ...rest);
      return route === 'GET coins' ? 'NOT_SYNCED' : result;
    };
    host.next.set('POST sending/confirm', 'lost answer');
    // On a phone little of the page is in sight.
    await page.setViewportSize(PHONE);
    await button(words.sending.send).press('Enter');
    await expect(alert).toHaveText(words.unknown('send'));
    await expect(heading(words.sending.title)).toBeFocused();
    await expect(alert).toBeInViewport({ ratio: 1 });
    await sound('sending-unknown');
    host.answer = answer;
    await says(words.sending.sent);
    await expect(alert).toHaveCount(0);
    assert.equal(host.of('POST sending/confirm').length, 1);
    await sound('sending-sent');
    show(wallet(), coins({ confirmedSats: 0, sending: sending('waiting') }));
    await says(words.sending.waiting);
    await sound('sending-waiting');
    show(wallet(), coins({ confirmedSats: 0, sending: sending('confirmed') }));
    await says(words.sending.confirmed);
    await sound('sending-confirmed');

    // Every reason has its words, with the warning and without an address.
    for (const reason of ['STARTING', 'STOPPED', 'ELECTRUM_UNREACHABLE', 'START_FAILED', 'MODULE_FAILED', 'NOT_ANSWERING', 'UPDATE_NEEDED', 'CANNOT_START_HERE']) {
      show(failing(reason, reason === 'ELECTRUM_UNREACHABLE' ? { electrum: { ...electrum, port: 50009 } } : {}));
      await says(words.reasons[reason]);
      await says(words.warning);
      await expect(code).toHaveCount(0);
      await sound('state-' + reason.toLowerCase().replaceAll('_', '-'));
    }

    // Removed with its own name, unless the server says why not.
    const removal = button(words.remove.title);
    const name = field(words.remove.name('Asset wallet'));
    const remove = button(words.remove.remove);
    await removal.press('Enter');
    await expect(remove).toBeVisible();
    await sound('state-cannot-start-here-removal');
    show(failing('STARTING'));
    await says(words.remove.notNow);
    await expect(remove).toHaveCount(0);
    await sound('removal-not-now');
    await removal.press('Enter');
    show(wallet(), coins());
    await says(words.running);
    await removal.press('Enter');
    await says(words.remove.loses);
    await name.fill('asset wallet');
    await name.press('Enter');
    await expect(remove).toHaveAttribute('aria-disabled', 'true');
    assert.deepEqual(host.asked.filter(route => route.startsWith('DELETE')), []);
    await name.fill('Asset wallet');
    host.next.set('DELETE /api/wallets/w1', { code: 'WALLET_HAS_COINS' });
    await name.press('Enter');
    await expect(alert).toHaveText(words.problems.WALLET_HAS_COINS as string);
    await sound('removal-refused');
    await name.press('Escape');
    await expect(name).toHaveCount(0);
    await expect(removal).toBeFocused();
    await removal.press('Enter');
    await expect(alert).toHaveCount(0);
    await name.fill('Asset wallet');
    await sound('removal');
    await remove.press('Enter');
    await says(words.removed);
    await expect(button(words.make)).toBeVisible();
    await expect(other.getByText(words.removed)).toBeVisible();
    await sound('removed');
    host.overview = { ...host.overview, networks: [] };
    await says(words.problems.ASSETS_UNAVAILABLE as string);
    await expect(button(words.make)).toHaveCount(0);
    await sound('removed-for-good');
    await button(words.close).press('Enter');
    await expect(row).toBeFocused();
    await picture('settings');

    assert.deepEqual(errors, []);
    assert.ok(!logged.join('\n').includes(WORD), 'the words are in the log of the browser');
  } finally { await context.close(); }
}
