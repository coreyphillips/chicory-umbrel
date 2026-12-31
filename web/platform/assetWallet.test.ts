import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { faceOf, hasPassed, look, nothingSeen, problemText, rowShown, warningOf, words } from './assetWallet.ts';
import type { ActName, AssetWalletState, Coins, Face, Seen, Value } from './assetWallet.ts';
import type { Channel } from './assetChannel.ts';
import {
  agreed, beside, channel, coins, depositAddress, dollars, electrum, failing, fits, Host, limits, node, offer, offered, opening, OWN_ID, PHRASE, PRIMARY,
  review, sending, TO, turning, wallet,
} from './assetWallet.fixture.ts';
import { useAssetWallet, useAssetWalletRow } from './useAssetWallet.ts';
import { waitOf } from '../../server/asset-rules.js';

const seen = (one: AssetWalletState | null, over: Partial<Seen> = {}): Seen => ({
  network: 'regtest', online: true, unreadable: false, overview: { networks: ['regtest'], making: [], wallets: one ? [one] : [] },
  coins: coins(), coinsKnown: true, coinsCode: null, address: 'bcrt1qdeposit', addressFor: 150000, offers: [offer], offersAt: 0, nodeId: null,
  other: { name: 'Spending', electrum, primary: PRIMARY }, ...over,
});
/** Where the network has rules for such a wallet. */
const ruled = (over: Partial<AssetWalletState> = {}) => wallet({ module: { primary: node, limits }, ...over });

/** The parts of the page that a face draws. */
function parts(face: Face) {
  if (face.kind !== 'wallet') return [face.kind];
  return [face.help, 'phrase ' + face.phrase, face.primary && 'primary', face.channel && 'channel',
    face.deposit && (face.deposit.address ? 'address' : 'no address'), face.leaving && 'take out',
    face.sending && 'sending', !face.kept && 'removable'].filter(Boolean);
}

test('every state of the server has one face', () => {
  const all = ['phrase again', 'primary', 'channel', 'address', 'sending', 'removable'];
  const other = { name: 'Spending', electrum: { ...electrum, port: 50002 }, primary: null };
  const warned: [Face, string][] = [];
  for (const [state, status, expected, over] of [
    [wallet(), words.running, all],
    [wallet({ primary: null, module: { primary: null } }), words.running, ['phrase again', 'primary', 'sending', 'removable']],
    [wallet({ phrasePending: true }), words.running, ['phrase first', 'removable']],
    [wallet(), words.running, ['phrase again', 'primary', 'channel', 'no address', 'take out'], { coins: beside() }],
    [wallet(), words.running, ['phrase again', 'primary', 'no address', 'take out'], { coins: coins({ leaving: agreed('SENDING') }) }],
    [wallet(), words.running, ['phrase again', 'primary', 'no address', 'removable'], { coins: null, coinsCode: 'NOT_SYNCED' }],
    [wallet(), words.reasons.ELECTRUM_UNREACHABLE, ['phrase again', 'primary', 'no address', 'removable'], { coins: null, coinsCode: 'SERVER_AWAY' }],
    [wallet(), words.reasons.ELECTRUM_UNREACHABLE, ['server', 'phrase again', 'primary', 'no address', 'removable'],
      { coins: null, coinsCode: 'SERVER_AWAY', other }],
    [failing('STARTING', { phrasePending: true }), words.reasons.STARTING, ['phrase first']],
    [failing('STARTING'), words.reasons.STARTING, ['phrase again']],
    [failing('STOPPED'), words.reasons.STOPPED, ['start', 'phrase again']],
    [failing('ELECTRUM_UNREACHABLE'), words.reasons.ELECTRUM_UNREACHABLE, ['phrase again']],
    [failing('ELECTRUM_UNREACHABLE'), words.reasons.ELECTRUM_UNREACHABLE, ['server', 'phrase again'], { other }],
    [failing('START_FAILED'), words.reasons.START_FAILED, ['phrase again']],
    [failing('MODULE_FAILED'), words.reasons.MODULE_FAILED, ['phrase again']],
    [failing('MODULE_FAILED', { running: true, module: { primary: node } }), words.reasons.MODULE_FAILED, ['phrase again']],
    [failing('UPDATE_NEEDED'), words.reasons.UPDATE_NEEDED, ['phrase again']],
    [failing('NOT_ANSWERING'), words.reasons.NOT_ANSWERING, ['phrase again']],
    [failing('CANNOT_START_HERE'), words.reasons.CANNOT_START_HERE, ['phrase again', 'removable']],
    [failing('CANNOT_START_HERE', { phrasePending: true }), words.reasons.CANNOT_START_HERE, ['phrase first', 'removable']],
    [failing('SOMETHING_NEW'), words.notReady, ['phrase again']],
    [null, '', ['before']],
  ] as [AssetWalletState | null, string, string[], Partial<Seen>?][]) {
    const face = faceOf(seen(state, over));
    const label = state?.reason?.code ?? (state ? 'ready' : 'none');
    assert.deepEqual([face.status, parts(face)], [status, expected], label);
    assert.doesNotMatch(JSON.stringify(face), /The server says/, label);
    warned.push([face, label]);
  }
  assert.deepEqual(faceOf(seen(null, { overview: { networks: ['regtest'], making: ['regtest'], wallets: [] } })).kind, 'making');
  assert.deepEqual(faceOf(seen(null, { overview: null })), { kind: 'reading', status: words.reading });
  assert.deepEqual(faceOf(seen(null, { overview: null, online: false })), { kind: 'reading', status: words.away });
  assert.equal(faceOf(seen(wallet(), { online: false })).status, words.awayNow, 'what was read last stays, and is said to be that');
  assert.equal(faceOf(seen(wallet({ network: 'mainnet' }))).kind, 'before', 'a wallet of another network is not this one');

  // What can be lost is said in each of them, and with real money more of it.
  warned.push(
    [faceOf(seen(null, { overview: { networks: [], making: ['regtest'], wallets: [] } })), 'making'],
    [faceOf(seen(null, { overview: null })), 'reading'],
    [faceOf(seen(null, { overview: null, online: false })), 'nobody answers'],
    [faceOf(seen(wallet(), { online: false })), 'nobody answers any more'],
  );
  const real = 'This kind of wallet is new, and has hardly been used with real money. The money in its channel lives on this Umbrel\u{2019}s disk alone. ' +
    'If the disk is lost, or you uninstall Chicory, restore Umbrel from a backup or move it, that money is lost: the words bring back only bitcoin on the chain. ' +
    'Keep small amounts here, and take the money out first. Never start a copy of this disk beside the original. ' +
    'Never leave Chicory off for more than a few hours while there is a channel, and never while a payment is on its way: the primary node could then take what is yours in it. ' +
    'An older version of Chicory cannot run this wallet, and nobody watches its channel then, so take the money out before you go back to one.';
  for (const [face, label] of warned) assert.deepEqual([warningOf(face, 'regtest'), warningOf(face, 'mainnet')], [words.warning, real], label);
  const none = faceOf(seen(null, { overview: { networks: [], making: [], wallets: [] } }));
  assert.deepEqual([none.kind, warningOf(none, 'mainnet')], ['before', null], 'nothing can be lost where none can be made');
});

test('while the Bitcoin server does not give what the wallet goes by, the page says so at the top and what helps', () => {
  const NO_ANSWER = 'Its Bitcoin server does not do what this wallet needs of it. What waits for the server goes on when it does.';
  const SILENT = 'The newest block that this wallet knows is more than a day old. What waits for a block goes on when its Bitcoin server gives new ones.';
  const CHOOSE = 'If this stays so, choose another Bitcoin server for your other wallet in Settings, under Network & servers. This page then offers to use it here too.';
  const blind = (code: string) => ruled({ module: { primary: node, limits, failing: [{ step: 'offers', code: 'PEER_UNREACHABLE' }, { step: 'blocks', code }] } });
  const top = (state: AssetWalletState, over: Partial<Seen> = {}) => {
    const face = faceOf(seen(state, over));
    return face.kind === 'wallet' && [face.status, face.wrong, face.help, face.advice];
  };
  assert.deepEqual(top(blind('CHAIN_NO_ANSWER')), [NO_ANSWER, true, null, CHOOSE]);
  assert.deepEqual(top(blind('CHAIN_SILENT')), [SILENT, true, null, CHOOSE]);
  // One that the other wallet has already is a press away, and without that wallet nobody knows where to choose.
  const other = { name: 'Spending', electrum: { ...electrum, port: 50002 }, primary: null };
  assert.deepEqual(top(blind('CHAIN_SILENT'), { other }), [SILENT, true, 'server', null]);
  assert.deepEqual(top(blind('CHAIN_SILENT'), { other: null }), [SILENT, true, null, null]);
  // The channel and the switch can know it before the wallet does.
  const waits = { code: 'CHAIN_NO_ANSWER', sinceMs: 0 };
  assert.deepEqual(top(ruled(), { coins: beside({ channel: channel('closing', { waits }) }) }), [NO_ANSWER, true, null, CHOOSE]);
  assert.deepEqual(top(ruled(), { coins: beside({ channel: channel('switching'), switching: turning({ waits }) }) }), [NO_ANSWER, true, null, CHOOSE]);
  // It can give every block, and not take the transaction that ends a channel, or one that claims what is left of it to this wallet.
  const REFUSED_MS = 660000;
  for (const row of [
    { channelId: 'c1', exit: { waitsFor: 'server', since: Date.now() - REFUSED_MS } },
    { channelId: 'c1', closeStatus: { over: false, outputs: [{ kind: 'balance', waitsFor: 'server' }] } },
  ]) {
    const refused = channel('forced', { owedSats: 150000, waits: waitOf(row, null, () => REFUSED_MS)! });
    assert.deepEqual(top(ruled(), { coins: beside({ channel: refused }) }), [NO_ANSWER, true, null, CHOOSE], Object.keys(row).at(-1));
  }
  // Any other word is no fault of the server, and what is worse than it goes first.
  assert.deepEqual(top(blind('PEER_UNREACHABLE')), [words.running, false, null, null]);
  assert.deepEqual(top(ruled(), { coins: beside({ channel: channel('forced', { waits: { code: 'EXIT_FEES_HIGH', sinceMs: 0 } }) }) }), [words.running, false, null, null]);
  assert.deepEqual(top(blind('CHAIN_SILENT'), { coins: null, coinsCode: 'SERVER_AWAY' }), [words.reasons.ELECTRUM_UNREACHABLE, true, null, null]);
  assert.deepEqual(top(blind('CHAIN_SILENT'), { online: false }), [words.awayNow, true, null, null]);
  assert.deepEqual(top(failing('NOT_ANSWERING', { module: blind('CHAIN_SILENT').module })), [words.reasons.NOT_ANSWERING, true, null, null]);
});

test('for an end that lacks a coin there is an address again, with how much it takes', () => {
  const deposit = (over: Partial<Channel> = {}, more: Partial<Seen> = {}) => {
    const short = channel('forced', { waits: { code: 'EXIT_COIN_SHORT', sinceMs: 0, helpSats: 5000 }, ...over });
    const face = faceOf(seen(ruled(), { coins: beside({ ...fits, channel: short }), ...more }));
    return face.kind === 'wallet' ? face.deposit : null;
  };
  const shown = { title: 'Deposit', address: 'bcrt1qdeposit', seeks: false, confirmed: '25,000 sats', arriving: null, note: null,
    says: 'Send about 5,000 sats to this address. The wallet goes on by itself once a block has them. What the fee does not take is still yours.' };
  assert.deepEqual(deposit(), shown);
  assert.deepEqual(deposit({}, { address: null }), { ...shown, says: null, address: null, seeks: true });
  // How much it takes is not known while there is no fee. The address stays all the same, and the channel says what for.
  assert.deepEqual(deposit({ waits: { code: 'EXIT_COIN_SHORT', sinceMs: 0 } }), { ...shown, says: null });
  // Once it is on its way nobody is asked for a second one.
  const sent = { waits: { code: 'EXIT_COIN_SHORT', sinceMs: 0, helpSats: 5000, comes: true } };
  assert.deepEqual(deposit(sent, { coins: beside({ ...fits, arrivingSats: 5000, channel: channel('forced', sent) }) }),
    { ...shown, says: 'What you sent is on its way. The wallet goes on by itself once a block has it.', address: null, arriving: '5,000 sats' });
  assert.equal(deposit({ waits: { code: 'EXIT_FEES_HIGH', sinceMs: 0 } })?.address, null);
});

test('the row is there only where this network has such a wallet, or can', () => {
  const none = { networks: [], making: [], wallets: [] };
  assert.equal(rowShown({ ...none, networks: ['regtest'] }, 'regtest'), true);
  assert.equal(rowShown({ ...none, making: ['regtest'] }, 'regtest'), true);
  assert.equal(rowShown({ ...none, wallets: [failing('UPDATE_NEEDED')] }, 'regtest'), true, 'one that this app cannot run is not hidden');
  assert.equal(rowShown({ ...none, networks: ['regtest'], wallets: [wallet()] }, 'mainnet'), false);
  assert.equal(rowShown(none, 'regtest'), false);
});

test('the address needs written words, a primary, a wallet that runs and one that sees its coins', () => {
  for (const [state, over] of [
    [wallet({ phrasePending: true })], [wallet({ primary: null })], [failing('STARTING')], [wallet(), { coins: null }],
  ] as [AssetWalletState, Partial<Seen>?][]) {
    const face = faceOf(seen(state, over));
    assert.doesNotMatch(JSON.stringify(face), /bcrt1qdeposit/);
  }
});

test('what has arrived, and what it is good for', () => {
  const deposit = (over: Partial<Coins> | null) => {
    const face = faceOf(seen(wallet(), { coins: over && coins(over) }));
    assert.ok(face.kind === 'wallet' && face.deposit);
    const { says, confirmed, arriving, note } = face.deposit;
    return [says, confirmed, arriving, note];
  };
  const first = 'Send at least 100,000 sats to this address. More than 1,025,000 sats is of no use here.';
  const more = 'More than 1,025,000 sats in all is of no use here.';
  const small = 'This is less than the smallest deposit, 100,000 sats. Add to it, or send it back.';
  assert.deepEqual(deposit({ confirmedSats: 0 }), [first, '0 sats', null, null]);
  assert.deepEqual(deposit({ confirmedSats: 0, arrivingSats: 40000 }), [more, '0 sats', '40,000 sats', small]);
  assert.deepEqual(deposit({ confirmedSats: 60000, arrivingSats: 40000 }), [more, '60,000 sats', '40,000 sats', null]);
  assert.deepEqual(deposit({ confirmedSats: 99999 }), [more, '99,999 sats', null, small]);
  assert.deepEqual(deposit(null), [null, null, null, words.deposit.unknown]);
});

test('where a switch has limits, the deposit says which one fits', () => {
  const says = (state: AssetWalletState, over: Partial<Coins>) => {
    const face = faceOf(seen(state, { coins: coins({ ...fits, ...over }) }));
    return face.kind === 'wallet' && face.deposit!.says;
  };
  const first = 'Send at least 153,000 sats to this address. More than 1,025,000 sats is of no use here.';
  assert.equal(says(ruled(), { confirmedSats: 0 }), first + ' That fits a first switch of 100,000 to 1,000,000 sats, the least and the most that one takes for now.');
  assert.equal(says(ruled(), { confirmedSats: 60000 }), 'More than 1,025,000 sats in all is of no use here.');
  for (const none of [undefined, null]) assert.equal(says(wallet({ module: { primary: node, limits: none } }), { confirmedSats: 0 }), first);
});

test('the operator of the primary node has to name this wallet, and the page says its ID before a deposit', () => {
  const shown = (state: AssetWalletState, over: Partial<Seen> = {}) => {
    const face = faceOf(seen(state, { nodeId: OWN_ID, ...over }));
    return face.kind === 'wallet' && [face.primary?.names, face.nodeId];
  };
  assert.deepEqual(shown(ruled()), [true, OWN_ID]);
  assert.deepEqual(shown(ruled({ module: { primary: { ...node, connected: false }, limits } })), [true, OWN_ID], 'also while that node is away');
  assert.deepEqual(shown(ruled(), { nodeId: null }), [true, null], 'and what is not known yet is not said');
  assert.deepEqual(shown(ruled(), { coins: beside() }), [false, OWN_ID], 'with a channel it is too late for that');
  assert.deepEqual(shown(ruled({ primary: null })), [false, OWN_ID]);
  assert.deepEqual(shown(ruled({ phrasePending: true })), [undefined, null]);
  assert.deepEqual(shown(wallet()), [false, OWN_ID]);
  assert.equal(words.primary.names, 'This node sells an asset only to wallets that its operator has named. Give the operator the ID of this wallet before you deposit.');
  assert.deepEqual(words.id, { label: 'ID of this wallet', copy: 'Copy the ID', copied: 'ID copied.', manual: 'Select the ID and copy it.' });
});

test('the primary is what the wallet says of it, and never what it is called', () => {
  const primary = (over: Partial<typeof node> | null, more: Partial<Seen> = {}) => {
    const face = faceOf(seen(wallet({ module: { primary: over && { ...node, ...over } } }), more));
    assert.ok(face.kind === 'wallet' && face.primary);
    return [face.primary.says, face.primary.offers];
  };
  assert.deepEqual(primary({}), [words.primary.converts, [offer]]);
  assert.deepEqual(primary({}, { offers: [] }), [words.primary.converts, []]);
  assert.deepEqual(primary({}, { offers: null }), [words.primary.converts, null]);
  assert.deepEqual(primary({ converts: false }), ['Connected, but it cannot switch between bitcoin and assets. Choose another node.', null],
    'what a node offers that cannot switch is of no use');
  assert.deepEqual(primary({ converts: false }, { coins: beside() }), [words.primary.cannot, null], 'and nobody can choose another one now');
  assert.deepEqual(primary({ connected: false }), [words.primary.away, null]);
  assert.deepEqual(primary({ connected: true, converts: null }), [words.primary.connected, null]);
});

test('beside a channel there is no address, and only what it does not need is sent back', () => {
  const face = (over: Partial<Coins>) => {
    const { deposit, sending, primary, kept } = faceOf(seen(wallet(), { coins: beside(over) })) as Extract<Face, { kind: 'wallet' }>;
    return { deposit, sending, free: primary!.free, kept };
  };
  assert.deepEqual(face({}), {
    deposit: { title: 'Coins on the chain', says: null, address: null, seeks: false, confirmed: '25,000 sats', arriving: null, note: words.deposit.enough },
    sending: null, free: false, kept: words.remove.channel,
  });
  assert.equal(face({ arrivingSats: 70000 }).deposit!.arriving, '70,000 sats');
  const later = { confirmedSats: 95000, freeSats: 70000 };
  assert.deepEqual(face(later).sending, { form: true, how: words.sending.beside, says: words.sending.beside, last: null, note: null });
  assert.equal(face({ ...later, sending: sending('confirmed') }).sending!.how, words.sending.beside);
  assert.equal(face({ ...later, leaving: review() }).sending, null);
  for (const step of ['opening', 'closed', 'forced', 'asset'] as const) {
    const { sending: none, deposit } = face({ ...later, channel: channel(step) });
    assert.deepEqual([none, deposit!.note], [null, null], step);
  }
  // One in trouble needs no coin any more.
  const trouble = face({ freeSats: 25000, channel: channel('trouble') });
  assert.deepEqual([trouble.deposit!.note, trouble.sending!.says, trouble.kept], [null, words.sending.how, words.remove.trouble]);
  const { deposit, free, kept, sending: last } = face({ channel: null, leaving: agreed('SENT'), sending: sending('sent') });
  assert.deepEqual([deposit!.title, free, kept, last], ['Coins on the chain', true, words.remove.channel, null]);
  assert.equal(faceOf(seen(wallet(), { address: null, addressFor: null })).kind === 'wallet'
    && (faceOf(seen(wallet(), { address: null })) as any).deposit.seeks, true);
});

test('a sending is shown as the server knows it, and the form only when another one can start', () => {
  const shown = (over: Partial<Coins>) => {
    const face = faceOf(seen(wallet(), { coins: coins(over) }));
    return face.kind === 'wallet' && face.sending && [face.sending.form, face.sending.says, face.sending.last?.status];
  };
  assert.equal(shown({ confirmedSats: 0 }), null, 'nothing to send');
  assert.equal(shown({ confirmedSats: 0, arrivingSats: 5000 }), null, 'nothing confirmed to send');
  assert.deepEqual(shown({}), [true, words.sending.how, undefined]);
  assert.deepEqual(shown({ sending: sending('review') }), [false, '149,780 sats arrive there. The fee is 220 sats.', 'review']);
  assert.deepEqual(shown({ confirmedSats: 0, sending: sending('waiting') }), [false, words.sending.waiting, 'waiting']);
  assert.deepEqual(shown({ confirmedSats: 70000, sending: sending('sent') }), [false, words.sending.sent, 'sent']);
  assert.deepEqual(shown({ confirmedSats: 0, sending: sending('confirmed') }), [false, words.sending.confirmed, 'confirmed']);
  assert.deepEqual(shown({ confirmedSats: 70000, sending: sending('confirmed') }), [true, words.sending.confirmed, 'confirmed']);
});

test('coins that the wallet holds are not left out, and the page says until when', () => {
  const shown = (over: Partial<Coins>) => {
    const face = faceOf(seen(wallet(), { coins: coins(over) }));
    return face.kind === 'wallet' && face.sending && [face.sending.form, face.sending.says, face.sending.note];
  };
  const [until, more] = ['held for the end of the channel, in case it needs a higher fee.', 'They are free once that has six blocks, about an hour after its first.'];
  assert.deepEqual(shown({ freeSats: 0, held: { sats: 150000, by: 'END' } }), [false, `The coins here are ${until} ${more}`, null]);
  assert.deepEqual(shown({ freeSats: 120000, held: { sats: 30000, by: 'END' } }),
    [true, words.sending.how, `30,000 sats of the coins here are ${until} ${more}`]);
  for (const [by, says] of [
    ['OPENING', 'The coins here are held for the opening of the channel. What the channel does not need is free once that is in a block.'],
    ['VAIN', 'The coins here are still held for a channel that did not open. They are free again in about ten minutes.'],
    ['FEES', 'The coins here are held for a fee that the wallet may have to pay. They are free in some minutes, after one of the next blocks.'],
  ] as const) assert.deepEqual(shown({ freeSats: 0, held: { sats: 150000, by } }), [false, says, null]);
  // Where nothing could be sent anyway it says nothing of it, except of an opening, which it is for.
  const held = { sats: 150000, by: 'FEES' } as const;
  for (const step of ['closed', 'forced', 'switching', 'held', 'unread'] as const) assert.equal(shown({ freeSats: 0, held, channel: channel(step) }), null, step);
  for (const step of ['opening', 'confirming', 'open', 'closing', 'trouble'] as const) assert.ok(shown({ freeSats: 0, held, channel: channel(step) }), step);
  assert.deepEqual(shown({ freeSats: 0, held, sending: sending('confirmed') }), [false, words.sending.confirmed, `The coins here are ${words.sending.held.FEES}`]);
});

test('every refusal of the server has a sentence, and none of them is written for an engineer', () => {
  const codes: Record<ActName, string> = {
    make: 'ASSETS_UNAVAILABLE ORDINARY_WALLET_FIRST REGISTRY_UNREADABLE NO_ELECTRUM BAD_ELECTRUM ELECTRUM_UNREACHABLE ' +
      'ELECTRUM_WRONG_CHAIN NO_PORT DISK_UNSUPPORTED MAKING_BUSY MAKING_FAILED NOT_UNDERSTOOD',
    saved: 'NOT_FOUND', start: 'NOT_FOUND', server: 'ELECTRUM_UNREACHABLE ELECTRUM_WRONG_CHAIN BAD_ELECTRUM NOT_FOUND',
    primary: 'BAD_PRIMARY IROH_UNSUPPORTED PORCH_UNSUPPORTED CHANNELS_UNKNOWN WALLET_HAS_CHANNELS CHANNEL_CLOSING PAYMENT_LATE NOT_FOUND',
    review: 'BAD_ADDRESS NO_COINS COINS_HELD NO_FEE SEND_REFUSED ALREADY_SENDING ALREADY_LEAVING CHANNELS_UNKNOWN CHANNEL_OPENING CHANNEL_CLOSING ' +
      'WALLET_HAS_CHANNELS NOT_READY NOT_SYNCED SERVER_AWAY',
    send: 'REVIEW_OLD REVIEW_GONE SEND_REFUSED NOT_READY NOT_SYNCED SERVER_AWAY',
    cancel: 'REVIEW_GONE ALREADY_SENDING NOT_READY NOT_SYNCED SERVER_AWAY',
    channel: 'NOT_READY SERVER_AWAY',
    quote: 'ALREADY_LEAVING SWITCHING CHANNEL_HELD NOT_OPEN PAYMENT_FIRST RESERVE_FIRST NOT_OFFERED NOT_READY NOT_SYNCED SERVER_AWAY',
    switch: 'ALREADY_LEAVING OFFER_OVER REVIEW_GONE NOT_READY', putAway: 'SWITCHING REVIEW_GONE NOT_READY',
    leave: 'BAD_ADDRESS ALREADY_LEAVING NO_CHANNEL CHANNEL_UNREAD CHANNEL_TROUBLE CHANNELS_UNKNOWN NO_FEE NOT_WORTH NOT_READY NOT_SYNCED SERVER_AWAY',
    agree: 'REVIEW_OLD REVIEW_GONE ALREADY_SENDING NOT_READY', stay: 'REVIEW_GONE ALREADY_SENDING NOT_READY',
    force: 'REVIEW_GONE FORCE_NOT_NOW FEE_CHANGED FORCE_REFUSED NOT_READY NOT_SYNCED SERVER_AWAY',
    remove: 'NAME_MISMATCH CHANNELS_UNKNOWN WALLET_HAS_CHANNELS CHANNEL_CLOSING PAYMENT_LATE COINS_UNKNOWN WALLET_HAS_COINS STILL_SENDING NOT_FOUND ' +
      'WALLET_HAS_ASSETS END_UNDECIDED',
  };
  const texts: string[] = [];
  for (const [name, list] of Object.entries(codes)) {
    for (const code of list.split(' ')) {
      const text = problemText(name as ActName, code, 'regtest');
      assert.notEqual(text, words.problems.OTHER, `${name}: ${code}`);
      texts.push(text);
    }
    texts.push(problemText(name as ActName, 'LOST', 'regtest'), words.unknown(name as ActName));
  }
  assert.equal(problemText('make', 'SOMETHING_NEW', 'regtest'), words.problems.OTHER);
  // What this page never asks for.
  const unasked = 'BAD_AMOUNT WORDS_FIRST PRIMARY_FIRST NO_ANSWER'.split(' ');
  for (const file of ['asset-channel', 'asset-coins', 'asset-switch']) {
    const source = readFileSync(new URL(`../../server/${file}.js`, import.meta.url), 'utf8');
    const named = [...source.matchAll(/httpError\(\d+, '([A-Z_]+)',/g)].map(([, code]) => code);
    assert.ok(named.length > 8, file);
    for (const code of named) assert.ok(unasked.includes(code) || Object.values(codes).some(list => list.split(' ').includes(code)), code);
  }
  assert.notEqual(problemText('send', 'SEND_REFUSED', 'regtest'), problemText('review', 'SEND_REFUSED', 'regtest'));
  // The server says these also of a wallet that runs, and does not answer or runs without its module.
  for (const text of [words.remove.notNow, problemText('review', 'NOT_READY', 'regtest'), problemText('primary', 'CHANNELS_UNKNOWN', 'regtest')])
    assert.doesNotMatch(text, /not run/);
  assert.notEqual(problemText('primary', 'WALLET_HAS_CHANNELS', 'regtest'), problemText('remove', 'WALLET_HAS_CHANNELS', 'regtest'));
  assert.notEqual(problemText('review', 'CHANNEL_CLOSING', 'regtest'), problemText('remove', 'CHANNEL_CLOSING', 'regtest'));
  const collect = (value: unknown): string[] => typeof value === 'string' ? [value]
    : typeof value === 'object' && value ? Object.values(value).flatMap(collect) : [];
  texts.push(...collect(words));
  for (const text of texts)
    assert.doesNotMatch(text, /\u{2014}|\b(final|generation|extension|signer|RFQ|daemon|module|undefined|null|Electrum)\b/iu, text);
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const realFetch = globalThis.fetch;
let host = new Host();
const roots = new Set<ReactTestRenderer>();
beforeEach(() => {
  host = new Host();
  globalThis.fetch = host.fetch as typeof fetch;
});
afterEach(async () => {
  await act(async () => { for (const root of roots) root.unmount(); });
  roots.clear();
  globalThis.fetch = realFetch;
});

const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
async function until(done: () => unknown, what: string) {
  const end = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > end) assert.fail('Waited in vain for ' + what);
    await wait(2);
  }
}
/** The page over this host, reading every `every` ms. */
async function open(every = 5, network = 'regtest') {
  const page = {} as ReturnType<typeof useAssetWallet>;
  function Probe() {
    Object.assign(page, useAssetWallet({ id: 'other', network }, every));
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(React.createElement(Probe)); });
  roots.add(root);
  return {
    page,
    status: () => page.face.status,
    parts: () => parts(page.face),
    last: () => page.face.kind === 'wallet' ? page.face.sending?.last?.status : undefined,
    address: () => page.face.kind === 'wallet' ? page.face.deposit?.address : undefined,
    press: async (name: ActName, value?: Value) => { await act(async () => { void page.run(name, value); }); },
    settled: () => until(() => !page.pending, 'the page to settle'),
    close: async () => { await act(async () => root.unmount()); roots.delete(root); },
  };
}
const ready = () => { host.overview.wallets = [wallet()]; host.coins = coins(); };

test('making it: one request, and the server says what came of it', async () => {
  const one = await open();
  await until(() => one.page.face.kind === 'before', 'the first answer');
  await act(async () => { void one.page.run('make'); void one.page.run('make'); });
  await until(() => one.page.face.kind === 'wallet', 'the wallet');
  await one.settled();
  assert.deepEqual(one.parts(), ['phrase first', 'removable']);
  assert.equal(host.of('POST list').length, 1, 'two presses are one request');
  assert.deepEqual(host.bodies.find(({ route }: any) => route === 'POST list'), { route: 'POST list', body: { network: 'regtest', electrum } });
  assert.equal(host.of('POST deposit-address').length, 0);
});

test('making it on mainnet: the request says that it is understood what can be lost', async () => {
  host.overview.networks = ['regtest', 'mainnet'];
  const one = await open(5, 'mainnet');
  await until(() => one.page.face.kind === 'before', 'the first answer');
  host.next.set('POST list', { code: 'NOT_UNDERSTOOD' });
  await one.press('make');
  await one.settled();
  assert.equal(problemText('make', one.page.problem!.code, 'mainnet'), 'Read the warning and tick the box under it first.');
  await one.press('make', 'understood');
  await one.settled();
  assert.deepEqual(host.bodies.filter(({ route }: any) => route === 'POST list').map(({ body }: any) => body),
    [{ network: 'mainnet', electrum }, { network: 'mainnet', electrum, understood: true }]);
});

test('its own ID is asked for once, and only where somebody has to be given it', async () => {
  const INFO = 'GET /wallets/w1/api/info';
  const id = ({ page: { face } }: Awaited<ReturnType<typeof open>>) => face.kind === 'wallet' ? face.nodeId : undefined;
  ready();
  const plain = await open();
  await until(() => plain.address(), 'the address');
  await wait(30);
  assert.deepEqual([id(plain), host.of(INFO).length], [null, 0]);
  host.coins = beside({ switching: { status: 'refused', id: null, to: offer.assetId, unit: offer, code: 'WALLET_NOT_NAMED', shortSats: null, retryMs: null } });
  await until(() => id(plain), 'the ID');
  await plain.close();

  host.asked = [];
  host.overview.wallets = [wallet({ module: { primary: node, limits } })];
  host.coins = coins();
  host.next.set(INFO, 'lost answer');
  const ruled = await open();
  await until(() => id(ruled), 'the ID');
  await wait(30);
  assert.deepEqual([id(ruled), host.of(INFO).length], [OWN_ID, 2], 'again only where no answer came');
});

test('making it, and the answer is lost: another window and a reload show the same wallet', async () => {
  let made!: () => void;
  host.next.set('POST list', new Promise<void>(resolve => { made = resolve; }));
  const one = await open();
  await until(() => one.page.face.kind === 'before', 'the first answer');
  await one.press('make');
  host.overview.making = ['regtest'];
  await until(() => one.page.face.kind === 'making', 'the server to say that it is being made');
  await one.close();
  const other = await open();
  await until(() => other.page.face.kind === 'making', 'the same in a new window');
  await act(async () => { host.overview.making = []; made(); });
  await until(() => other.page.face.kind === 'wallet', 'the wallet');
  assert.equal(host.of('POST list').length, 1);
});

for (const [lost, happened] of [['lost request', false], ['lost answer', true], ['page', false]] as const) {
  test(`a ${lost === 'page' ? 'page of the proxy in place of an answer' : lost} is not known, until the server says what became of it`, async () => {
    ready();
    const one = await open();
    await until(() => one.address(), 'the address');

    host.next.set('POST sending', lost);
    await one.press('review', TO);
    await one.settled();
    assert.equal(one.last(), happened ? 'review' : undefined);
    assert.equal(one.page.problem?.code, happened ? undefined : 'LOST');
    if (!happened) { await one.press('review', TO); await one.settled(); }
    assert.equal(one.page.problem, null);

    // Nobody can say yet: said so, and nothing can be pressed.
    host.coins = Object.assign(host.coins, {});
    const known = host.coins as Coins;
    const answers = host.answer.bind(host);
    host.answer = (route, ...rest) => {
      const result = answers(route, ...rest);
      return route === 'GET coins' ? 'NOT_SYNCED' : result;
    };
    host.next.set('POST sending/confirm', lost);
    await one.press('send', known.sending!.requestId);
    await until(() => one.page.pending?.lost, 'the page to say that it does not know');
    await wait(30);
    assert.deepEqual([one.page.pending?.name, one.page.pending?.lost], ['send', true]);
    await one.press('send', known.sending!.requestId);
    assert.equal(host.of('POST sending/confirm').length, 1, 'and it is not asked again while nobody knows');

    host.answer = answers;
    await one.settled();
    assert.equal(one.last(), happened ? 'sent' : 'review');
    assert.equal(one.page.problem?.code, happened ? undefined : 'LOST');
    assert.equal(host.of('POST sending/confirm').length, 1, 'the page never sends by itself');
    if (!happened) { await one.press('send', known.sending!.requestId); await until(() => one.last() === 'sent', 'the sending'); }
    await one.settled();
    assert.equal(one.page.problem, null);
  });
}

test('"Do not send" gives the coins back, and the two other presses ask for what they say', async () => {
  ready();
  host.coins = coins({ sending: sending('review') });
  const one = await open();
  await until(() => one.last() === 'review', 'the review');
  await one.press('cancel', 'r1');
  await one.settled();
  assert.equal(one.last(), undefined);
  assert.deepEqual([host.of('POST sending/cancel').length, host.of('POST sending/confirm').length], [1, 0]);

  host.overview.wallets = [failing('STOPPED')];
  await until(() => one.parts()[0] === 'start', 'the button');
  await one.press('start');
  assert.equal(host.of('POST start').length, 1);
  await one.settled();
  host.overview.wallets = [failing('ELECTRUM_UNREACHABLE', { electrum: { ...electrum, port: 50009 } })];
  await until(() => one.parts()[0] === 'server', 'the button');
  await one.press('server');
  assert.deepEqual(host.bodies.findLast(({ route }: any) => route === 'PATCH state'), { route: 'PATCH state', body: { electrum } });
});

const force = { aboutSats: 294029, leastSats: 292349 };
/** Each press about the channel: where it can be made, what it asks for, and how the page sees that it was done. */
const presses: [ActName, Value, Coins, string, object, (coins: Coins) => unknown][] = [
  ['channel', '', coins({ opening: opening('ENDED') }), 'POST channel', {}, ({ opening }) => opening?.waits === 'NOW'],
  ['leave', TO, beside(), 'POST leaving', { address: TO }, ({ leaving }) => leaving?.status === 'review'],
  ['agree', { requestId: 'l1', leastSats: 295373 }, beside({ leaving: review() }), 'POST leaving/confirm', { requestId: 'l1', leastSats: 295373 },
    ({ leaving }) => leaving?.status === 'agreed'],
  ['agree', { requestId: 'l1', leastSats: 280000 }, beside({ leaving: agreed('LESS', { why: 'FEE', now: { aboutSats: 290000, leastSats: 280000 } }) }),
    'POST leaving/confirm', { requestId: 'l1', leastSats: 280000 }, ({ leaving }) => leaving?.leastSats === 280000],
  ['agree', { requestId: 'l1', leastSats: null }, beside({ leaving: { requestId: 'l1', address: TO, status: 'review', heldSats: null, leastSats: null, code: null } }),
    'POST leaving/confirm', { requestId: 'l1', leastSats: null }, ({ leaving }) => leaving?.status === 'agreed'],
  ['quote', { to: offer.assetId }, beside({ offers: [offer] }), 'POST switch', { to: offer.assetId }, ({ switching }) => switching?.status === 'offer'],
  ['quote', { to: 'bitcoin', satPerVbyte: 30 }, beside({ switching: { status: 'refused', id: null, to: 'bitcoin', unit: offer, code: 'SWITCH_FEE_HIGH', shortSats: null, retryMs: 110000 } }),
    'POST switch', { to: 'bitcoin', satPerVbyte: 30 }, ({ switching }) => switching?.status === 'offer'],
  ['switch', 'q1', beside({ switching: offered() }), 'POST switch/confirm', { id: 'q1' }, ({ switching }) => switching?.status === 'agreed'],
  ['putAway', 'q1', beside({ switching: offered() }), 'POST switch/cancel', { id: 'q1' }, ({ switching }) => !switching],
  ['stay', 'l1', beside({ leaving: agreed('BLOCKS', { blocks: 1 }) }), 'POST leaving/cancel', { requestId: 'l1' }, ({ leaving }) => !leaving],
  ['force', { requestId: 'l1', leastSats: 292349 }, beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', { force }) }),
    'POST leaving/force', { requestId: 'l1', leastSats: 292349 }, ({ channel }) => channel?.step === 'forced'],
];
for (const [name, value, before, route, body, done] of presses) {
  test(`"${name}" asks for what it says, and only a read tells what became of it`, async () => {
    for (const lost of [undefined, 'lost request', 'lost answer'] as const) {
      host = new Host();
      globalThis.fetch = host.fetch as typeof fetch;
      host.overview.wallets = [wallet()];
      host.coins = before;
      const one = await open();
      await until(() => one.page.face.kind === 'wallet' && one.page.face.deposit?.confirmed, 'the coins');
      if (lost) host.next.set(route, lost);
      await one.press(name, value);
      await one.settled();
      assert.deepEqual(host.bodies.filter((asked: any) => asked.route === route), [{ route, body }]);
      const arrived = lost !== 'lost request';
      assert.equal(!!done(host.coins as Coins), arrived);
      assert.equal(one.page.problem?.code, arrived ? undefined : 'LOST', lost);
      if (!arrived) { await one.press(name, value); await one.settled(); }
      assert.equal(one.page.problem, null);
      await one.close();
    }
  });
}

test('an answer that was asked for before the last act counts no more', async () => {
  ready();
  host.coins = coins({ sending: sending('review') });
  const one = await open();
  await until(() => one.last() === 'review', 'the review');
  let late!: () => void;
  const old = Response.json({ ok: true, result: host.coins });
  const through = host.fetch;
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    if (!path.endsWith('/coins') || late) return through(path, init);
    await new Promise<void>(resolve => { late = resolve; });
    return old;
  }) as typeof fetch;
  await until(() => late, 'a read that is slow');
  await one.press('send', 'r1');
  await until(() => host.of('POST sending/confirm').length === 1, 'the sending');
  await act(async () => late());
  await one.settled();
  assert.equal(one.last(), 'sent');
});

test('coins that are read too slowly stay as they were, and say nothing of a press', async () => {
  ready();
  host.coins = coins({ sending: sending('review') });
  const one = await open();
  await until(() => one.last() === 'review', 'the review');
  let reads = 0;
  const through = host.fetch;
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    if (!path.endsWith('/coins')) return through(path, init);
    reads++;
    throw new DOMException('The operation timed out', 'TimeoutError');
  }) as typeof fetch;
  await until(() => reads > 1, 'reads that nobody answers');
  assert.deepEqual([one.last(), !!one.address()], ['review', true]);
  host.next.set('POST sending/confirm', 'lost answer');
  await one.press('send', 'r1');
  reads = 0;
  await until(() => reads > 2, 'more of them');
  assert.deepEqual([one.page.pending?.name, one.page.pending?.lost, one.page.problem], ['send', true, null]);
  globalThis.fetch = through as typeof fetch;
  await one.settled();
  assert.deepEqual([one.last(), one.page.problem], ['sent', null]);
});

test('what nobody can tell the end of is removed only by a second consent', async () => {
  ready();
  const one = await open();
  await until(() => one.address(), 'the address');
  host.next.set('DELETE /api/wallets/w1', { code: 'END_UNDECIDED' });
  await one.press('remove', 'Asset wallet');
  await one.settled();
  assert.deepEqual([one.page.problem?.code, one.page.face.kind], ['END_UNDECIDED', 'wallet']);
  await one.press('remove', { name: 'Asset wallet', giveUp: true });
  await until(() => one.page.face.kind === 'before', 'the removal');
  assert.deepEqual(host.bodies.filter(({ route }: any) => route.startsWith('DELETE')).map(({ body }: any) => body),
    [{ name: 'Asset wallet' }, { name: 'Asset wallet', giveUp: true }]);
});

test('a refusal says why, and what is there stays there', async () => {
  ready();
  const one = await open();
  await until(() => one.address(), 'the address');
  host.next.set('POST sending', { code: 'BAD_ADDRESS' });
  await one.press('review', 'bc1qmainnet');
  await one.settled();
  assert.deepEqual([one.page.problem?.act, one.page.problem?.code], ['review', 'BAD_ADDRESS']);
  await wait(20);
  assert.equal(one.page.problem?.code, 'BAD_ADDRESS', 'it stays until something else is pressed');
  await act(async () => one.page.forget());
  assert.equal(one.page.problem, null, 'or the owner turns to something else');
  host.next.set('DELETE /api/wallets/w1', { code: 'WALLET_HAS_COINS' });
  await one.press('remove', 'Asset wallet');
  await one.settled();
  assert.deepEqual([one.page.problem?.act, one.page.problem?.code, one.page.face.kind], ['remove', 'WALLET_HAS_COINS', 'wallet']);
  await one.press('remove', 'Asset wallet');
  await until(() => one.page.face.kind === 'before', 'the removal');
  await one.settled();
  assert.equal(one.page.problem, null);
  assert.deepEqual(host.bodies.findLast(({ route }: any) => route.startsWith('DELETE')), { route: 'DELETE /api/wallets/w1', body: { name: 'Asset wallet' } });
});

test('a refusal goes away when its cause does, and can be read first', async () => {
  const at = (over: Partial<Coins>) => seen(wallet(), { coins: coins(over) });
  const unknown = seen(wallet(), { coins: null, coinsKnown: false });
  for (const [act, code, stands, passed] of [
    ['remove', 'WALLET_HAS_CHANNELS', at({ channel: channel('open') }), at({})],
    ['primary', 'WALLET_HAS_CHANNELS', at({ channel: channel('closing') }), at({})],
    ['remove', 'WALLET_HAS_COINS', at({ confirmedSats: 0, arrivingSats: 1 }), at({ confirmedSats: 0 })],
    ['remove', 'STILL_SENDING', at({ sending: sending('waiting') }), at({ sending: sending('confirmed') })],
    ['review', 'ALREADY_SENDING', at({ sending: sending('sent') }), at({})],
    ['review', 'ALREADY_LEAVING', at({ leaving: agreed('CLOSED') }), at({})],
    ['review', 'CHANNEL_OPENING', at({ channel: channel('opening') }), at({ channel: channel('confirming') })],
    ['review', 'CHANNEL_CLOSING', at({ channel: channel('closed') }), at({})],
    ['review', 'NO_COINS', at({ freeSats: 0 }), at({})],
    ['review', 'COINS_HELD', at({ freeSats: 0, held: { sats: 150000, by: 'END' } }), at({})],
    ['leave', 'NO_CHANNEL', at({}), at({ channel: channel('open') })],
    ['leave', 'CHANNEL_UNREAD', at({ channel: channel('unread') }), at({ channel: channel('open') })],
    ['quote', 'SWITCHING', at({ channel: channel('switching') }), at({ channel: channel('open') })],
    ['quote', 'NOT_OPEN', at({ channel: channel('waiting') }), at({ channel: channel('open') })],
    ['quote', 'CHANNEL_HELD', at({ channel: channel('held') }), at({})],
    ['quote', 'PAYMENT_FIRST', at({ channel: channel('open', { payments: 1 }) }), at({ channel: channel('open') })],
    ['quote', 'RESERVE_FIRST', at({ channel: channel('open', { reserve: { sats: 2797, status: 'due' } }) }), at({ channel: channel('open') })],
    ['switch', 'OFFER_OVER', at({ switching: offered({ leftMs: 0 }) }), at({ switching: offered() })],
    ['remove', 'WALLET_HAS_ASSETS', at({ onChain: [dollars] }), at({})],
    ...['NOT_SYNCED', 'SERVER_AWAY', 'CHANNELS_UNKNOWN', 'COINS_UNKNOWN'].map(name => ['leave', name, unknown, at({})]),
    ['leave', 'NOT_READY', seen(failing('STARTING')), at({})],
    ['leave', 'REGISTRY_UNREADABLE', seen(wallet(), { unreadable: true }), at({})],
  ] as [ActName, string, Seen, Seen][])
    assert.deepEqual([stands, passed].map(now => hasPassed({ act, code }, now)), [false, true], `${act}: ${code}`);
  // Nothing that the page reads shows whether these have passed.
  for (const [act, code] of [['leave', 'BAD_ADDRESS'], ['remove', 'CHANNEL_CLOSING'], ['review', 'WALLET_HAS_CHANNELS'], ['agree', 'REVIEW_OLD']] as [ActName, string][])
    assert.equal(hasPassed({ act, code }, at({})), false, code);

  ready();
  const one = await open(20);
  await until(() => one.address(), 'the address');
  host.next.set('POST sending', { code: 'NOT_SYNCED' });
  await one.press('review', TO);
  await one.settled();
  await wait(60);
  assert.equal(one.page.problem?.code, 'NOT_SYNCED', 'long enough to be read');
  await until(() => !one.page.problem, 'the old refusal to go');
});

test('a primary is asked what it offers once a minute, also when it does not answer', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1e12 });
  try {
    const route = 'GET /wallets/w1/api/x/assets/assets';
    host.overview.wallets = [wallet()];
    host.next.set(route, 'lost answer');
    let now = nothingSeen('regtest');
    const read = async () => { now = await look(now, 'other'); };
    await read();
    await read();
    assert.deepEqual([host.of(route).length, now.offers], [1, null]);
    mock.timers.tick(60000);
    await read();
    await read();
    assert.deepEqual([host.of(route).length, now.offers], [2, [offer]]);
    host.overview.wallets = [wallet({ primary: 'another', module: { primary: { ...node, connected: false } } })];
    await read();
    assert.equal(now.offers, null, 'what the last one offered is not what this one does');
  } finally { mock.timers.reset(); }
});

test('the address is asked for once, again after coins came, and belongs to the wallet that is there', async () => {
  host.overview.wallets = [wallet({ phrasePending: true })];
  const one = await open();
  await until(() => one.page.face.kind === 'wallet', 'the wallet');
  await wait(20);
  assert.equal(host.of('POST deposit-address').length, 0, 'the words come first');
  await one.press('saved', 'w1');
  await until(() => one.address() === depositAddress(0), 'the address');
  await wait(30);
  assert.equal(host.of('POST deposit-address').length, 1);
  host.coins = coins({ confirmedSats: 0, arrivingSats: 100000 });
  await until(() => one.address() === depositAddress(1), 'the next address');
  const asked = host.of('POST deposit-address').length;
  host.coins = beside();
  await until(() => one.parts().includes('take out'), 'the channel');
  host.coins = beside({ confirmedSats: 40000 });
  await wait(30);
  assert.equal(host.of('POST deposit-address').length, asked, 'and not beside a channel');
  host.coins = beside({ confirmedSats: 40000, channel: channel('forced', { waits: { code: 'EXIT_COIN_SHORT', sinceMs: 0, helpSats: 5000 } }) });
  await until(() => one.address() === depositAddress(2), 'an address for the coin that the end lacks');
  await wait(30);
  assert.equal(host.of('POST deposit-address').length, asked + 1);
  host.coins = beside({ confirmedSats: 40000, arrivingSats: 5000,
    channel: channel('forced', { waits: { code: 'EXIT_COIN_SHORT', sinceMs: 0, helpSats: 5000, comes: true } }) });
  await until(() => !one.address(), 'the coin on its way');
  await wait(30);
  assert.equal(host.of('POST deposit-address').length, asked + 1, 'which needs no other address');
  host.coins = coins({ confirmedSats: 0, arrivingSats: 100000 });
  host.overview.wallets = [wallet({ id: 'w2', phrasePending: true })];
  await until(() => one.parts()[0] === 'phrase first', 'the other wallet');
  assert.equal(one.address(), undefined);
  host.overview.wallets = [wallet({ id: 'w2' })];
  await until(() => one.address(), 'the address of the other wallet');
  assert.equal(one.address(), depositAddress(3));
});

test('while Chicory is away the last state stays, is said to be old, and settles nothing', async () => {
  ready();
  const one = await open();
  await until(() => one.address(), 'the address');
  host.away = true;
  await until(() => one.status() === words.awayNow, 'the page to say so');
  assert.equal(one.page.face.kind, 'wallet');
  await one.press('review', TO);
  await wait(20);
  assert.equal(one.page.pending?.lost, true);
  assert.equal(one.page.problem, null, 'it does not know that it did not arrive');
  host.away = false;
  await one.settled();
  assert.equal(one.page.problem?.code, 'LOST');
});

test('a list that the server cannot read is not one without this wallet', async () => {
  host.next.set('GET list', { code: 'REGISTRY_UNREADABLE' });
  const before = seen(wallet());
  const now = await look(before, 'other');
  assert.deepEqual([now.online, now.overview], [false, before.overview]);
  const { status, kind } = faceOf(now);
  assert.deepEqual([kind, status], ['wallet', words.unreadableNow]);
  host.next.set('GET list', { code: 'REGISTRY_UNREADABLE' });
  assert.equal(faceOf(await look(nothingSeen('regtest'), 'other')).status, words.problems.REGISTRY_UNREADABLE);
  host.next.set('GET list', 'lost request');
  assert.equal(faceOf(await look(now, 'other')).status, words.awayNow);
});

test('the words come for one request of their owner, and stay nowhere on the way', async () => {
  host.overview.wallets = [wallet({ phrasePending: true })];
  const one = await open();
  await until(() => one.page.face.kind === 'wallet', 'the wallet');
  assert.equal(await one.page.phrase('w1'), PHRASE);
  await wait(20);
  assert.equal(host.of('POST recovery-phrase').length, 1);
  assert.doesNotMatch(JSON.stringify(one.page), /sausage/);
  host.next.set('POST recovery-phrase', { code: 'NO_SEED' });
  await assert.rejects(one.page.phrase('w1'), { message: words.problems.NO_SEED });
  host.next.set('POST recovery-phrase', 'lost answer');
  await assert.rejects(one.page.phrase('w1'), { message: words.problems.PHRASE });
});

test('the row asks once, tries again when nobody answers, and does not ask where it cannot be', async () => {
  let shown = false;
  function Row({ network }: { network: string | null }) {
    shown = useAssetWalletRow(network, 5);
    return null;
  }
  const show = async (network: string | null) => {
    let root!: ReactTestRenderer;
    await act(async () => { root = create(React.createElement(Row, { network })); });
    roots.add(root);
    return root;
  };
  await show(null);
  await wait(20);
  assert.deepEqual([shown, host.asked], [false, []]);
  host.next.set('GET list', 'lost request');
  const row = await show('regtest');
  assert.equal(shown, false);
  await until(() => shown, 'the row');
  await wait(20);
  assert.equal(host.of('GET list').length, 2);
  await act(async () => row.update(React.createElement(Row, { network: 'mainnet' })));
  await wait(20);
  assert.equal(shown, false);
  host.next.set('GET list', { code: 'REGISTRY_UNREADABLE' });
  await act(async () => row.update(React.createElement(Row, { network: 'regtest' })));
  await until(() => shown, 'the row once the list can be read');
  await act(async () => row.update(React.createElement(Row, { network: 'mainnet' })));
  await wait(20);
  host.asked = [];
  host.next.set('GET list', { code: 'NOT_FOUND' });
  await act(async () => row.update(React.createElement(Row, { network: 'regtest' })));
  await wait(20);
  assert.deepEqual([shown, host.of('GET list').length], [false, 1], 'an app that has no such wallets is asked once');
});
