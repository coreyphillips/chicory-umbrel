import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { answers, config, wallet as bitcoinWallet } from './held-channel.ts';
import { channelFace, leavingFace } from '../web/platform/assetChannel.ts';
import { switchFace } from '../web/platform/assetSwitch.ts';
import {
  agreed, beside, channel, coins, depositAddress, dollars, noDollars, electrum, failing, fits, Host, limits, node, offer, offered, opening, OWN_ID, PHRASE, plan, review,
  sending, TO, turning, wallet,
} from '../web/platform/assetWallet.fixture.ts';
import { words, type AssetWalletState, type Coins } from '../web/platform/assetWallet.ts';
import { decodeQrPixels } from '../web/platform/decodeQrImage.ts';
import { phoneWords } from '../web/platform/phoneAdmin.ts';

/*
 * The asset wallet's dialog in a browser, over a stand-in for Chicory's server
 * that can lose an answer. The demo has no such wallet. CHICORY_SHOTS names a
 * folder for a picture of every state, as wide as a desktop, a phone and a
 * narrow phone.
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
  saved: 'I saved my recovery phrase', channels: /current channel state/, first: `1. ${PHRASE.split(' ')[0]}`,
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
    const label = (each as HTMLInputElement).labels?.[0];
    const name = each.ariaLabel || each.innerText || label?.innerText;
    // A box is touched anywhere on its label.
    const touched = each.matches('[type="checkbox"]') && label ? label : each;
    // One pixel wide is a line that is only read out.
    const flaw = !each.matches('input, textarea') && each.clientWidth > 1 && each.scrollWidth > each.clientWidth + 1 ? 'is cut off'
      : control && touched.getBoundingClientRect().height < 43.5 ? 'is too small'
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
    // On mainnet nothing is new where this Chicory has no parts for it, whatever it can do on another network.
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

    let host = new Host();
    const page = await newTab();
    await openWallet(page, origin, 'regtest', host);
    const dialog = page.getByRole('dialog', { name: words.title });
    const alert = dialog.getByRole('alert');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    const heading = (name: string) => dialog.getByRole('heading', { name, exact: true });
    const field = (name: string) => dialog.getByRole('textbox', { name });
    const says = (text: string) => expect(dialog.getByText(text, { exact: true }).first()).toBeVisible();
    /** Holds what has the focus, or what is under the mouse, until the page has taken it, however slow the machine is. */
    const hold = async (device: { down(): Promise<void>; up(): Promise<void> }, taken: () => Promise<unknown>) => {
      await device.down();
      try { await taken(); } finally { await device.up(); }
    };
    const enter = { down: () => page.keyboard.down('Enter'), up: () => page.keyboard.up('Enter') };
    const show = (one: ReturnType<typeof wallet>, its: Host['coins'] = coins({ confirmedSats: 0 })) => {
      host.overview = { ...host.overview, wallets: [one] };
      host.coins = its;
    };
    let pictures = 0;
    const picture = async (name: string, whole?: Locator) => {
      if (!shots) return;
      const number = String(++pictures).padStart(2, '0');
      for (const [label, { width, height }] of [['desktop', DESKTOP], ['phone', PHONE], ['narrow', NARROW]] as const) {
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
    await button(recovery.saved).hover();
    await hold(page.mouse, () => expect(alert).toHaveText(words.problems.LOST as string));
    await expect(heading(recovery.pending)).toBeVisible();
    // They leave in a copy that keeps the width of the window they were in.
    await expect(word).toHaveCount(0);
    await sound('words-lost');
    await button(recovery.reveal).press('Enter');
    // The words take the focus once they stand, which can be after they are seen.
    await expect(dialog.getByLabel(recovery.first, { exact: true })).toBeFocused();
    await button(recovery.saved).focus();
    await expect(button(recovery.saved)).toBeFocused();
    await hold(enter, () => expect(heading(words.primary.title)).toBeFocused());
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

    // A phone gets the code of this wallet, and what it can do here is said before it is let do it.
    const paired = { pending: [] as object[], devices: [] as object[] };
    const asked: [string, unknown][] = [];
    await page.route('**/api/asset-wallets/w1/phones**', async route => {
      const request = route.request();
      const act = request.method() + ' ' + new URL(request.url()).pathname.split('/phones')[1];
      if (act !== 'GET ') asked.push([act, request.postDataJSON()]);
      assert.equal(request.headers()['x-chicory-pairing'], '1');
      if (act === 'POST /approve') Object.assign(paired, { pending: [], devices: [{ deviceId: 'd1', label: 'My phone', spend: true }] });
      await route.fulfill({ json: { ok: true, result: act === 'POST /invite' ? { uri: 'chicory://pair?v=2', expires: Date.now() + 300000 } : paired } });
    });
    const opener = button(words.phones.open);
    await opener.press('Enter');
    const phones = page.getByRole('dialog', { name: 'Paired phones' });
    await phones.getByRole('button', { name: 'Pair a phone', exact: true }).press('Enter');
    await expect(phones.getByText(phoneWords.asset.scan!)).toBeVisible();
    paired.pending = [{ deviceId: 'd1', label: 'My phone', code: '012345', expires: Date.now() + 300000 }];
    const consent = phones.getByRole('checkbox', { name: phoneWords.asset.spend });
    await expect(consent).not.toBeChecked();
    await expect(phones.getByText(phoneWords.asset.gives!)).toBeVisible();
    for (const size of [DESKTOP, PHONE, NARROW]) {
      await page.setViewportSize(size);
      assert.deepEqual(await flaws(phones, '100%'), [], `the phones, ${size.width} wide`);
    }
    await page.setViewportSize(DESKTOP);
    await picture('phones', phones);
    await consent.check();
    await phones.getByRole('button', { name: 'Codes match, approve phone' }).press('Enter');
    await expect(phones.getByText(phoneWords.asset.can)).toBeVisible();
    assert.deepEqual(asked, [['POST /invite', {}], ['POST /approve', { deviceId: 'd1', code: '012345', spend: true }]]);
    await page.keyboard.press('Escape');
    await expect(phones).toHaveCount(0);
    await expect(opener).toBeFocused();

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
    /** What this button copies, and that the page says so. */
    const copies = async (text: { copy: string; copied: string }) => {
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
      }));
      await button(text.copy).press('Enter');
      await says(text.copied);
      return page.evaluate(() => document.body.dataset.copied);
    };
    assert.equal(await copies(words.deposit), depositAddress(0));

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
    await says(`${words.primary.cannot} ${words.primary.other}`);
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
    show(wallet(), 'SERVER_AWAY');
    await says(words.reasons.ELECTRUM_UNREACHABLE);
    await says(words.deposit.unknown);
    await sound('deposit-server-away');

    // The channel says beforehand what it will do, and then where the money is. The address is there until it opens.
    const deposit = { confirmedSats: 0, arrivingSats: 300000 };
    const later = { confirmedSats: 300000, arrivingSats: 50000 };
    const there = { confirmedSats: 300000 };
    const inAsset = (step: NonNullable<Coins['channel']>['step'], over = {}) => channel(step, { oursSats: 7800, asset: dollars, ...over });
    const ended = { oursSats: null, owedSats: null };
    const reserve = (status: NonNullable<NonNullable<Coins['channel']>['reserve']>['status']) =>
      beside({ channel: channel('open', { reserve: { sats: plan.reserveSats, status } }) });
    for (const [name, its] of [
      ['before', coins({ confirmedSats: 0 })],
      ['block', coins({ ...deposit, opening: opening('BLOCK', plan) })],
      ['arriving', coins({ ...later, opening: opening('ARRIVING', { ...plan, amountSats: 324490, feeSats: 510, blocks: 4 }) })],
      ['now', coins({ ...there, opening: opening('NOW', plan) })],
      ['again', coins({ ...there, opening: opening('AGAIN', { ...plan, tries: 1 }) })],
      ['fee-high', coins({ ...there, opening: opening('FEE_HIGH', { feeSats: 24500, mostSats: 15000 }) })],
      ...(['PRIMARY_AWAY', 'PRIMARY_CANNOT', 'PRIMARY_SILENT', 'NO_OFFERS', 'NO_FEE', 'SENDING', 'REVIEW', 'FAILED', 'ENDED'] as const)
        .map(waits => [waits.toLowerCase().replaceAll('_', '-'), coins({ ...there, opening: opening(waits) })] as const),
      ['opening', beside({ ...there, freeSats: 0, channel: channel('opening', { oursSats: plan.amountSats, theirsSats: 0 }) })],
      ['confirming', beside({ confirmedSats: 0, arrivingSats: 25000, channel: channel('confirming', { oursSats: plan.amountSats, theirsSats: 0, blocks: 0 }) })],
      ['reserve-due', reserve('due')], ['reserve-paying', reserve('paying')], ['reserve-failed', reserve('failed')], ['reserve-asks', reserve('asks')],
      ['open', beside()],
      ['payment', beside({ channel: channel('open', { payments: 1 }) })],
      ['coins-beside', beside({ confirmedSats: 95000, freeSats: 70000 })],
      ['waiting', beside({ channel: channel('waiting') })],
      ['closing', beside({ channel: channel('closing') })],
      ['closed', beside({ channel: channel('closed', { owedSats: 271493 }) })],
      ['forced', beside({ channel: channel('forced', { owedSats: 270709 }) })],
      ['end-unknown', beside({ channel: channel('closed', { owedSats: null, units: null }) })],
      ['trouble', beside({ freeSats: 25000, channel: channel('trouble') })],
      ['asset', beside({ channel: inAsset('open') })],
      ['asset-waiting', beside({ channel: inAsset('waiting') })],
      ['switching', beside({ channel: channel('switching'), switching: turning() })],
      ['held', beside({ channel: channel('held'), switching: turning({ phase: 'stuck', confirmations: null }) })],
      ['unread', beside({ channel: channel('unread') })],
      ['forced-asset', beside({ channel: inAsset('forced', { ...ended, units: true }) })],
    ] as [string, Coins][]) {
      show(wallet(), its);
      await says(channelFace(its)!.says);
      await expect(code).toHaveCount(its.channel ? 0 : 1);
      await expect(heading(words.leaving.title)).toHaveCount(its.channel ? 1 : 0);
      await expect(button(words.primary.change)).toHaveCount(its.channel ? 0 : 1);
      await sound('channel-' + name);
    }
    show(wallet(), coins({ opening: opening('ENDED') }));
    await button(words.channel.another).press('Enter');
    await says(words.channel.waits.NOW);
    await expect(heading(words.channel.title)).toBeFocused();

    // Into an asset: what it gives and all of its ID first, and then one press, whose answer is lost.
    const honest = host.answer;
    /** While it does not know what the wallet holds, nothing says what became of a press. */
    const unread = () => {
      host.answer = (route, ...rest) => {
        const result = honest.call(host, route, ...rest);
        return route === 'GET coins' ? 'NOT_SYNCED' : result;
      };
    };
    const { switch: turns } = words;
    const ready = beside({ offers: [offer] });
    show(wallet(), ready);
    await says(turns.to);
    await sound('switch');
    host.next.set('POST switch', { code: 'PAYMENT_FIRST' });
    await button(turns.see(offer)).press('Enter');
    await expect(alert).toHaveText(words.problems.PAYMENT_FIRST as string);
    await sound('switch-refused');
    await button(turns.see(offer)).press('Enter');
    await says(turns.offer);
    await expect(heading(turns.title)).toBeFocused();
    await expect(dialog.getByText(offer.assetId.match(/.{4}/g)!.join(' '), { exact: true })).toBeVisible();
    await says(turns.proof);
    await expect(other.getByRole('button', { name: turns.confirm })).toBeVisible();
    await sound('switch-offer');
    await button(turns.cancel).press('Enter');
    await says(turns.to);
    await button(turns.see(offer)).press('Enter');
    await expect(button(turns.confirm)).toBeVisible();
    unread();
    host.next.set('POST switch/confirm', 'lost answer');
    await page.setViewportSize(PHONE);
    await button(turns.confirm).press('Enter');
    await expect(alert).toHaveText(words.unknown('switch'));
    await expect(heading(turns.title)).toBeFocused();
    await expect(alert).toBeInViewport({ ratio: 1 });
    await sound('switch-unknown');
    host.answer = honest;
    await says(turns.blocks(1, 3));
    await expect(alert).toHaveCount(0);
    assert.equal(host.of('POST switch/confirm').length, 1);
    const none = { status: 'refused', id: null, to: offer.assetId, unit: offer, code: 'PRIMARY_DAILY_LIMIT', shortSats: null, retryMs: 7000000 } as const;
    const turned = (over = {}) => beside({ channel: channel('switching'), switching: turning({ confirmations: null, ...over }) });
    const spent = inAsset('open', { oursSats: 7100, asset: noDollars });
    for (const [name, its] of [
      ['offer-to-bitcoin', beside({ channel: inAsset('open'), switching: offered({ to: 'bitcoin', gives: { assetId: offer.assetId, units: dollars.units },
        gets: { sats: 249880 }, receiveUnits: null, unpaid: 1 }) })],
      ['spent', beside({ channel: spent })],
      ['offer-spent', beside({ channel: spent, switching: offered({ to: 'bitcoin', gives: { assetId: offer.assetId, units: '0' },
        gets: { sats: 0 }, ownFeeSats: 4500, keepsSats: 2600, receiveUnits: null }) })],
      ['ran-out', { ...ready, switching: offered({ leftMs: 0 }) }],
      ['no-offer', { ...ready, switching: none }],
      ['over', { ...ready, switching: { ...none, status: 'over', id: 'q1', code: 'SWITCH_FAILED', retryMs: null } }],
      ...['starting', 'agreeing', 'confirming', 'cancelling', 'uncertain'].map(phase => [phase, turned({ phase })] as const),
      ['of-another-device', turned({ unit: null, feeSats: null, gets: null })],
      ['done', { ...ready, switching: turning({ phase: 'done', confirmations: 3 }) }],
      ['ended', beside({ channel: channel('forced', { ...ended, units: null }), switching: turning({ phase: 'closed' }) })],
    ] as [string, Coins][]) {
      show(wallet(), its);
      const { says: text, agree, choices } = switchFace(its)!;
      await says(text);
      await expect(button(turns.confirm)).toHaveCount(agree ? 1 : 0);
      for (const { label } of choices) await expect(button(label)).toBeVisible();
      await sound('switch-' + name);
    }

    // What came home as an asset stays in the wallet, and so does the wallet.
    for (const [name, onChain, text] of [['chain', [dollars], turns.chain.holds], ['chain-unread', null, turns.chain.unknown]] as const) {
      show(wallet(), coins({ onChain: onChain && [...onChain] }));
      await says(text);
      await sound(name);
    }
    show(wallet(), coins({ onChain: [dollars] }));
    await button(words.remove.title).press('Enter');
    await says(words.remove.asset);
    await expect(button(words.remove.remove)).toHaveCount(0);
    await sound('removal-not-with-an-asset');
    await button(words.remove.title).press('Enter');

    // Out again: what arrives first, and then one press, whose answer is lost.
    const { leaving: out } = words;
    const where = field(words.sending.label);
    show(wallet(), beside());
    await says(out.how.bitcoin);
    host.next.set('POST leaving', { code: 'BAD_ADDRESS' });
    await where.fill('bc1qmainnet');
    await where.press('Enter');
    await expect(alert).toHaveText('This is not a bitcoin address on regtest.');
    await sound('leaving-refused');
    await where.fill(TO);
    await where.press('Enter');
    await says(leavingFace(beside({ leaving: review() }))!.says);
    await expect(heading(out.title)).toBeFocused();
    await expect(other.getByRole('button', { name: out.confirm })).toBeVisible();
    await sound('leaving-review');
    await button(out.cancel).press('Enter');
    await says(out.how.bitcoin);
    await where.fill(TO);
    await button(out.see).press('Enter');
    await expect(button(out.confirm)).toBeVisible();
    unread();
    host.next.set('POST leaving/confirm', 'lost answer');
    await page.setViewportSize(PHONE);
    await button(out.confirm).press('Enter');
    await expect(alert).toHaveText(words.unknown('agree'));
    await expect(heading(out.title)).toBeFocused();
    await expect(alert).toBeInViewport({ ratio: 1 });
    await sound('leaving-unknown');
    host.answer = honest;
    await says(out.waits.CLOSING);
    await expect(alert).toHaveCount(0);
    assert.equal(host.of('POST leaving/confirm').length, 1);
    const less = (why: string) => agreed('LESS', { why, now: { aboutSats: 290000, leastSats: 283150 } });
    const alone = { force: { aboutSats: 294029, leastSats: 292349, why: 'HOLDS', units: false } };
    const few = { aboutSats: 23190, leastSats: 21380 };
    const back = turning({ to: 'bitcoin', gives: { assetId: offer.assetId, units: dollars.units }, gets: { sats: 249880 } });
    const unsaid = { requestId: 'l1', address: TO, status: 'review', heldSats: null, leastSats: null } as const;
    for (const [name, its] of [
      ['review-asset', beside({ channel: inAsset('open'),
        leaving: review({ heldSats: 282680, assetSats: 249880, switchSats: 4500, unpaid: 2, aboutSats: 281940, leastSats: 266702 }) })],
      ['review-spent', beside({ channel: spent,
        leaving: review({ heldSats: 27600, assetSats: -4500, switchSats: 4500, aboutSats: 26860, leastSats: 21620 }) })],
      ['review-no-offer', beside({ channel: inAsset('open'), leaving: { ...unsaid, code: 'PRIMARY_SHORT' } })],
      ['review-switching', beside({ channel: channel('switching'), switching: back, leaving: { ...unsaid, code: null } })],
      ['review-held', beside({ channel: channel('held'), leaving: { ...unsaid, code: null } })],
      ['review-forced-asset', beside({ channel: inAsset('forced', { ...ended, units: true }),
        leaving: review({ heldSats: 25000, closeSats: 0, aboutSats: 24620, leastSats: 24240 }) })],
      ['offer', beside({ channel: inAsset('open'), leaving: agreed('OFFER', { code: null, shortSats: null, nextMs: 0 }) })],
      ['offer-refused', beside({ channel: inAsset('open'), leaving: agreed('OFFER', { code: 'PRIMARY_SHORT', shortSats: null, nextMs: 230000 }) })],
      ['switching', beside({ channel: channel('switching'), switching: back, leaving: agreed('SWITCHING') })],
      ['stuck', beside({ channel: channel('held'), leaving: agreed('STUCK') })],
      ['unread', beside({ channel: channel('unread'), leaving: agreed('UNREAD') })],
      ['unsure', coins({ leaving: agreed('UNSURE') })],
      ['opening', beside({ ...there, freeSats: 0, channel: channel('opening'), leaving: agreed('OPENING') })],
      ['held', coins({ ...there, leaving: agreed('HELD') })],
      ['blocks', beside({ channel: channel('confirming', { blocks: 0 }), leaving: agreed('BLOCKS', { blocks: 0 }) })],
      ['payment', beside({ channel: channel('open', { payments: 1 }), leaving: agreed('PAYMENT') })],
      ['primary', beside({ channel: channel('waiting'), leaving: agreed('PRIMARY') })],
      ['no-fee', beside({ leaving: agreed('NO_FEE') })],
      ['closing', beside({ channel: channel('closing'), leaving: agreed('CLOSING') })],
      ['closed', beside({ channel: channel('closed', { owedSats: 271493 }), leaving: agreed('CLOSED') })],
      ['forced', beside({ channel: channel('forced', { owedSats: 270709 }), leaving: agreed('FORCED') })],
      ['end-unknown', beside({ channel: channel('closed', { owedSats: null, units: null }), leaving: agreed('UNKNOWN') })],
      ['forced-asset', beside({ channel: inAsset('forced', { ...ended, units: true }), leaving: agreed('FORCED') })],
      ['trouble', beside({ freeSats: 25000, channel: channel('trouble'), leaving: agreed('TROUBLE') })],
      ['earlier', coins({ confirmedSats: 271493, sending: sending('sent'), leaving: agreed('EARLIER') })],
      ['sending', coins({ confirmedSats: 296493, leaving: agreed('SENDING') })],
      ['refused-last', coins({ confirmedSats: 296493, leaving: agreed('REFUSED') })],
      ['sent', coins({ confirmedSats: 0, sending: { ...sending('sent'), amountSats: 296113, feeSats: 380 }, leaving: agreed('SENT') })],
      ['offered', coins({ confirmedSats: 0, sending: sending('waiting'), leaving: agreed('SENT') })],
      ['not-worth', coins({ confirmedSats: 900, leaving: agreed('NOT_WORTH') })],
      ['less-fee', beside({ leaving: less('FEE') })], ['less-spent', beside({ leaving: less('SPENT') })],
      ['less-forced', coins({ confirmedSats: 295709, leaving: less('FORCED') })],
      ['less-price', beside({ channel: inAsset('open'), leaving: less('PRICE') })],
      ['less-first', beside({ leaving: { ...less('FIRST'), leastSats: null } as Coins['leaving'] })],
      ['less-asset', coins({ confirmedSats: 24000, onChain: [dollars], leaving: agreed('LESS', { why: 'UNITS', now: few }) })],
      ['less-dear', beside({ leaving: agreed('LESS', { why: 'FEE', now: { aboutSats: 32253, leastSats: 0 } }) })],
      ['alone-asset', beside({ channel: inAsset('open'), leaving: agreed('OFFER',
        { code: 'PRIMARY_SHORT', shortSats: null, nextMs: 230000, force: { ...few, why: 'OFFERS', units: true } }) })],
      ['alone-held', beside({ channel: channel('held'), leaving: agreed('STUCK', { force: { ...few, why: 'HOLDS', units: null } }) })],
      ['alone-spent', beside({ channel: spent, leaving: agreed('OFFER',
        { code: 'SWITCH_FEE_SHORT', shortSats: 700, nextMs: 230000, force: { aboutSats: 29000, leastSats: 27400, why: 'SHORT', units: false } }) })],
      ['alone-closing', beside({ channel: channel('closing'), leaving: agreed('CLOSING', alone) })],
      ['alone', beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', alone) })],
    ] as [string, Coins][]) {
      show(wallet(), its);
      const { says: text, stop, force } = leavingFace(its)!;
      await says(text);
      await expect(code).toHaveCount(0);
      await expect(heading(words.sending.title)).toHaveCount(0);
      await expect(button(out.stop)).toHaveCount(stop?.label === out.stop ? 1 : 0);
      await expect(button(out.cancel)).toHaveCount(stop?.label === out.cancel ? 1 : 0);
      await expect(button(out.alone.press)).toHaveCount(force ? 1 : 0);
      if (force) await says(out.alone.restored);
      await sound('leaving-' + name);
    }
    await button(words.remove.title).press('Enter');
    await says(words.remove.channel);
    await expect(button(words.remove.remove)).toHaveCount(0);
    await sound('removal-not-with-a-channel');
    await button(words.remove.title).press('Enter');
    await button(out.alone.press).press('Enter');
    await says(out.waits.FORCED);
    assert.deepEqual(host.bodies.findLast(({ route }: any) => route === 'POST leaving/force'),
      { route: 'POST leaving/force', body: { requestId: 'l1', leastSats: 292349 } });
    show(wallet(), beside({ leaving: less('FEE') }));
    await button(out.accept(283150)).press('Enter');
    await says(out.waits.CLOSING);
    await button(out.stop).press('Enter');
    await says(out.how.bitcoin);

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
    unread();
    host.next.set('POST sending/confirm', 'lost answer');
    // On a phone little of the page is in sight.
    await page.setViewportSize(PHONE);
    await button(words.sending.send).press('Enter');
    await expect(alert).toHaveText(words.unknown('send'));
    await expect(heading(words.sending.title)).toBeFocused();
    await expect(alert).toBeInViewport({ ratio: 1 });
    await sound('sending-unknown');
    host.answer = honest;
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
    // What nobody can tell the end of is given up by a press of its own.
    const all = button(words.remove.all);
    await expect(all).toHaveCount(0);
    host.next.set('DELETE /api/wallets/w1', { code: 'END_UNDECIDED' });
    await remove.press('Enter');
    await expect(alert).toHaveText(words.problems.END_UNDECIDED as string);
    await sound('removal-undecided');
    await all.press('Enter');
    await says(words.removed);
    assert.deepEqual(host.bodies.findLast(({ route }: any) => route.startsWith('DELETE')),
      { route: 'DELETE /api/wallets/w1', body: { name: 'Asset wallet', giveUp: true } });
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

    // On mainnet, where this Chicory has its parts for that: nobody makes one before saying that they know what can be lost.
    await second.close();
    host = new Host();
    host.overview.networks = ['regtest', 'mainnet'];
    await openWallet(page, origin, 'mainnet', host);
    await (await openSettings(page)).getByRole('button', { name: words.title, exact: true }).press('Enter');
    const real = `${words.mainnet.first} ${words.warning} ${words.mainnet.last}`;
    /** There what can be lost is in sight too. */
    const soundThere = async (name: string) => {
      await says(real);
      await sound('mainnet-' + name);
    };
    const understood = dialog.getByRole('checkbox', { name: words.mainnet.understood });
    await expect(understood).not.toBeChecked();
    await expect(button(words.make)).toHaveAttribute('aria-disabled', 'true');
    await button(words.make).press('Enter');
    await soundThere('before');
    assert.deepEqual(host.of('POST list'), []);
    await understood.press('Space');
    await expect(understood).toBeChecked();
    await soundThere('understood');
    host.next.set('POST list', { code: 'NOT_UNDERSTOOD' });
    await button(words.make).press('Enter');
    await expect(alert).toHaveText(words.problems.NOT_UNDERSTOOD as string);
    await soundThere('not-understood');
    await button(words.make).press('Enter');
    await expect(heading(recovery.pending)).toBeVisible();
    assert.deepEqual(host.bodies.findLast(({ route }: any) => route === 'POST list'),
      { route: 'POST list', body: { network: 'mainnet', electrum, understood: true } });
    await soundThere('words');

    // The primary's operator gets its ID, and the deposit fits a switch.
    const main = (over: Partial<NonNullable<AssetWalletState['module']>> = {}, more: Partial<AssetWalletState> = {}) =>
      wallet({ network: 'mainnet', module: { primary: node, limits, ...over }, ...more });
    const id = dialog.getByText(OWN_ID, { exact: true });
    show(main(), coins({ ...fits, confirmedSats: 0 }));
    await says(words.primary.names);
    await expect(id).toBeVisible();
    assert.equal(await copies(words.id), OWN_ID);
    await expect(dialog.getByText(words.deposit.fits(limits))).toBeVisible();
    await expect(code).toHaveCount(1);
    await soundThere('deposit');
    show(main({}, { primary: null }));
    await expect(uri).toBeVisible();
    await expect(id).toHaveCount(0);
    await soundThere('primary');

    // Its Bitcoin server gives no blocks. The one of the other wallet is a press away, where that is another one.
    for (const [name, reason, server] of [['no-answer', 'CHAIN_NO_ANSWER', electrum], ['silent', 'CHAIN_SILENT', { ...electrum, port: 50009 }]] as const) {
      show(main({ failing: [{ step: 'blocks', code: reason }] }, { electrum: server }), coins({ ...fits, confirmedSats: 200000, opening: opening('SERVER') }));
      await says(words.blind[reason]);
      await says(words.channel.waits.SERVER);
      await expect(button(words.server)).toHaveCount(server === electrum ? 0 : 1);
      await expect(dialog.getByText(words.otherServer, { exact: true })).toHaveCount(server === electrum ? 1 : 0);
      await soundThere('server-' + name);
    }

    // Coins that the wallet holds for something: until when, and what can be sent meanwhile.
    for (const by of ['END', 'OPENING', 'VAIN', 'FEES'] as const) for (const freeSats of [0, 120000]) {
      show(main(), coins({ ...fits, freeSats, held: { sats: 150000 - freeSats, by } }));
      await says(`${freeSats ? words.sending.some(30000) : words.sending.all} ${words.sending.held[by]}`);
      await expect(button(words.sending.see)).toHaveCount(freeSats ? 1 : 0);
      await soundThere(`coins-${by.toLowerCase()}${freeSats ? '-some' : ''}`);
    }

    // Why there is no offer, with the figures that help, and an offer whose fee is much.
    for (const [name, over] of [
      ['below', { code: 'SWITCH_BELOW_LIMIT', shortSats: 1700, facts: { ...limits, givesSats: 98300 } }],
      ['above', { code: 'SWITCH_ABOVE_LIMIT', facts: { ...limits, givesSats: 1012000 } }],
      ['not-named', { code: 'WALLET_NOT_NAMED' }],
      ['full', { code: 'PRIMARY_FULL' }],
      ['fee-high', { code: 'SWITCH_FEE_HIGH', retryMs: 110000, facts: { feeSats: 22500, satPerVbyte: 30.5 } }],
    ] as const) {
      const its = { ...ready, switching: { ...none, retryMs: null, ...over } };
      show(main(), its);
      const { says: text, choices, notes, names } = switchFace(its)!;
      await says(text);
      for (const note of notes) await says(note);
      for (const { label } of choices) await expect(button(label)).toBeVisible();
      await expect(id).toHaveCount(names ? 1 : 0);
      await soundThere('switch-' + name);
    }
    await button(turns.withFee).press('Enter');
    await says(turns.offer);
    assert.deepEqual(host.bodies.findLast(({ route }: any) => route === 'POST switch'),
      { route: 'POST switch', body: { to: offer.assetId, satPerVbyte: 30.5 } });

    // What an end waits for beside its blocks, one that went further than this disk, and the way out through them.
    const HOURS = 3 * 3600000;
    const endsNow = (reason: string, over = {}) => channel('forced', { owedSats: 170709, waits: { code: reason, sinceMs: 0 }, ...over });
    const unsaidOf = (step: 'trouble' | 'forced', lost: 'asset' | 'bitcoin', over = {}) =>
      channel(step, { oursSats: null, theirsSats: null, lost, ...(step === 'forced' && { owedSats: null, units: false }), ...over });
    for (const [name, its] of [
      ['end-coin', beside({ channel: endsNow('EXIT_COIN_SHORT', { waits: { code: 'EXIT_COIN_SHORT', sinceMs: HOURS, helpSats: 5000 } }) })],
      ['end-coin-leaving', beside({ channel: endsNow('EXIT_COIN_SHORT', { waits: { code: 'EXIT_COIN_SHORT', sinceMs: 0, helpSats: 5000 } }), leaving: agreed('FORCED') })],
      ['end-coin-comes', beside({ arrivingSats: 5000, channel: endsNow('EXIT_COIN_SHORT', { waits: { code: 'EXIT_COIN_SHORT', sinceMs: HOURS, helpSats: 5000, comes: true } }) })],
      ['end-asset', beside({ channel: inAsset('forced', { ...ended, units: true }) })],
      ['end-fees', beside({ channel: endsNow('EXIT_FEES_HIGH', { waits: { code: 'EXIT_FEES_HIGH', sinceMs: 60 * 3600000 } }) })],
      ['end-server', beside({ channel: endsNow('CHAIN_NO_ANSWER') })],
      ['end-raised', beside({ channel: channel('forced', { owedSats: 170709 }), leaving: agreed('FORCED') })],
      ['close-away', beside({ channel: channel('closing', { waits: { code: 'PEER_UNREACHABLE', sinceMs: HOURS } }) })],
      ['close-short', beside({ channel: channel('closing', { waits: { code: 'CLOSE_FEE_SHORT', sinceMs: 0 } }) })],
      ['close-not-offered', beside({ channel: channel('closing', { waits: { code: 'CLOSE_NOT_OFFERED', sinceMs: 0 } }) })],
      ['close-unreadable', beside({ channel: channel('closing', { waits: { code: 'RECORDS_UNREADABLE', sinceMs: 0 } }) })],
      ['switching-silent', beside({ channel: channel('switching'), switching: turning({ waits: { code: 'CHAIN_SILENT', sinceMs: HOURS } }) })],
      ['lost', beside({ freeSats: 25000, channel: unsaidOf('trouble', 'bitcoin') })],
      ['lost-asset', beside({ freeSats: 25000, channel: unsaidOf('trouble', 'asset') })],
      ['lost-leaving', beside({ freeSats: 25000, channel: unsaidOf('trouble', 'asset'), leaving: agreed('TROUBLE') })],
      ['lost-over', beside({ channel: unsaidOf('forced', 'bitcoin') })],
      ['lost-untold', beside({ channel: unsaidOf('forced', 'asset', { untold: true }), leaving: agreed('UNSURE') })],
      ['lost-ended', coins({ confirmedSats: 25000, freeSats: 25000, opening: opening('ENDED', { untold: true }) })],
      ['leaving-busy', beside({ leaving: agreed('BUSY') })],
      ['leaving-alone', beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', { force: { aboutSats: 189020, leastSats: 168340, why: 'HOLDS', units: false } }) })],
      ['leaving-alone-asset', beside({ channel: inAsset('waiting'), leaving: agreed('PRIMARY', { force: { ...few, why: 'HOLDS', units: true } }) })],
      ['leaving-high-fee', beside({ channel: inAsset('open'),
        leaving: review({ heldSats: 122680, assetSats: 89880, switchSats: 22500, highFee: true, unpaid: 0, aboutSats: 121940, leastSats: 97140 }) })],
      ['leaving-first-high-fee', beside({ channel: inAsset('open'),
        leaving: { ...agreed('LESS', { why: 'FIRST', now: { aboutSats: 121940, leastSats: 97140 }, highFee: true }), leastSats: null } as Coins['leaving'] })],
      ['leaving-kept', coins({ confirmedSats: 200000, freeSats: 170000, held: { sats: 30000, by: 'END' },
        leaving: agreed('KEPT', { keptSats: 30000, by: 'END', now: { aboutSats: 169780, leastSats: 169560 } }) })],
    ] as [string, Coins][]) {
      show(main(), { ...its, ...fits });
      const leaves = leavingFace(its, limits);
      const parts = [channelFace(its, limits), leaves, switchFace(its)].flatMap(part => (part ? [part.says, ...part.notes] : []));
      for (const text of [...parts, ...(leaves?.force?.notes ?? [])]) if (text) await says(text);
      // An address stands beside the end that lacks a coin, until one is on its way, and where there is neither a channel nor a way out.
      const waits = its.channel?.waits;
      const wants = waits?.code === 'EXIT_COIN_SHORT' && !waits.comes;
      await expect(code).toHaveCount(wants || (!its.channel && !its.leaving) ? 1 : 0);
      if (wants) await says(words.deposit.help(5000));
      if (waits?.comes) await says(words.deposit.comes);
      await soundThere(name);
    }
    show(main(), beside({ ...fits, freeSats: 25000, channel: unsaidOf('trouble', 'bitcoin') }));
    await button(words.remove.title).press('Enter');
    await says(words.remove.trouble);
    await expect(button(words.remove.remove)).toHaveCount(0);
    await soundThere('lost-removal');
    await button(words.remove.title).press('Enter');
    show(failing('UPDATE_NEEDED', { network: 'mainnet' }));
    await says(words.reasons.UPDATE_NEEDED);
    await soundThere('older-version');

    assert.deepEqual(errors, []);
    assert.ok(!logged.join('\n').includes(WORD), 'the words are in the log of the browser');
  } finally { await context.close(); }
}
