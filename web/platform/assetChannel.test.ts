import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { channelFace, leavingFace } from './assetChannel.ts';
import type { Channel, ChannelFace, Leaving, Opening } from './assetChannel.ts';
import { words } from './assetWallet.ts';
import { agreed, beside, channel, coins, opening, plan, review, sending, TO } from './assetWallet.fixture.ts';

const { channel: text, leaving: out } = words;
const BLOCK = 'A block comes about every ten minutes.';
const STEPS = Object.keys(text.steps) as Channel['step'][];

test('before there is a channel the page says what will happen, and with which amounts', () => {
  const none = channelFace(coins({ confirmedSats: 0 }))!;
  assert.deepEqual(none, {
    about: text.what,
    says: 'When 100,000 sats or more are confirmed here and the primary node is ready, the wallet opens a channel by itself. ' +
      'Everything goes in but the fee and 25,000 sats. Then the wallet pays about a hundredth of it to the primary node.',
    wrong: false, figures: [], notes: [text.part], press: null,
  });
  for (const [waits, over, says] of [
    ['BLOCK', {}, `The wallet opens a channel by itself once enough of these coins are confirmed. ${BLOCK} With all of them:`],
    ['ARRIVING', { blocks: 4 }, 'Some coins are still on their way. The wallet waits for them, but for no more than 4 more blocks. ' +
      `Then it opens a channel with what is confirmed. ${BLOCK} With all of them:`],
    ['ARRIVING', { blocks: 1 }, 'Some coins are still on their way. The wallet waits for them, but for no more than one more block. ' +
      `Then it opens a channel with what is confirmed. ${BLOCK} With all of them:`],
    ['AGAIN', {}, text.waits.AGAIN],
    ['NOW', {}, text.waits.NOW],
  ] as [Opening['waits'], Partial<Opening>, string][]) {
    assert.deepEqual(channelFace(coins({ opening: opening(waits, { ...plan, ...over }) })), {
      about: text.what, says, wrong: false, press: null, notes: [text.part, text.stays],
      figures: [['Into the channel', '274,650 sats'], ['Fee of the opening now', '350 sats'], ['Beside the channel', '25,000 sats'], ['Then to the primary node', '2,797 sats']],
    }, waits);
  }
  assert.match(text.part, /you do not get it back/);
  assert.match(text.stays, /later stay there too, and the amount they add can be sent back/);
});

test('what stands in the way of a channel, and only a press where the wallet waits for one', () => {
  for (const [waits, press, wrong] of [
    ['ENDED', 'Open another channel', false], ['FAILED', 'Try again', true], ['PRIMARY_CANNOT', null, true],
    ...['SENDING', 'REVIEW', 'PRIMARY_AWAY', 'PRIMARY_SILENT', 'NO_OFFERS', 'NO_FEE', 'AGAIN'].map(name => [name, null, false]),
  ] as [Opening['waits'], string | null, boolean][])
    assert.deepEqual(channelFace(coins({ opening: opening(waits) })), { about: null, says: text.waits[waits], wrong, figures: [], notes: [], press }, waits);
  assert.equal(channelFace(coins({ opening: opening('FEE_HIGH', { feeSats: 12000, mostSats: 7500 }) }))!.says,
    'Opening a channel costs 12,000 sats now, which is much for these coins. The wallet waits until it costs 7,500 sats or less.');
});

test('a channel is what the wallet and the chain say of it', () => {
  const both = [['Yours', '271,853 sats'], ['The primary node’s', '2,797 sats']];
  const reserve = (status: NonNullable<Channel['reserve']>['status']) => channel('open', { reserve: { sats: 2797, status } });
  for (const [one, says, figures, notes, press = null, wrong = false] of [
    [channel('opening'), text.steps.opening, [['Size', '274,650 sats']], []],
    [channel('confirming', { blocks: 0 }), `The channel opens when its transaction has 3 blocks. It has 0. ${BLOCK}`, both, [text.slow]],
    [channel('confirming', { blocks: 2 }), `The channel opens when its transaction has 3 blocks. It has 2. ${BLOCK}`, both, []],
    [channel('open'), text.steps.open, both, []],
    [channel('open', { payments: 1 }), text.steps.open, both, [text.payment]],
    [reserve('due'), text.steps.open, both, ['Next the wallet pays 2,797 sats to its primary node.', text.part]],
    [reserve('paying'), text.steps.open, both, ['The wallet is paying 2,797 sats to its primary node.', text.part]],
    [reserve('failed'), text.steps.open, both, ['The payment of 2,797 sats to the primary node did not work. The wallet tries again by itself.', text.part]],
    [reserve('asks'), text.steps.open, both,
      ['The payment of 2,797 sats to the primary node did not work after five tries. The wallet tries again when you ask for it.', text.part], 'Try again', true],
    [channel('waiting'), text.steps.waiting, both, []],
    [channel('closing'), text.steps.closing, both, []],
    [channel('trouble'), text.steps.trouble, [['Size', '274,650 sats']], [], null, true],
    [channel('asset'), text.steps.asset, both, []],
    [channel('closed', { owedSats: 271493 }), text.steps.closed, [['Coming back', '271,493 sats']], [text.slow]],
    [channel('forced', { owedSats: 270709 }), text.steps.forced, [['Coming back', '270,709 sats']], [text.slow]],
    [channel('closed', { owedSats: null }), text.unknown, [], []],
    [channel('forced', { owedSats: null }), text.unknown, [], []],
  ] as [Channel, string, ChannelFace['figures'], string[], string?, boolean?][])
    assert.deepEqual(channelFace(beside({ channel: one })), { about: null, says, wrong, figures, notes, press }, JSON.stringify(one));
  assert.equal(channelFace(coins({ leaving: agreed('SENDING') })), null, 'the way out tells the rest');
});

test('the money can be taken out of every channel that can be closed', () => {
  assert.equal(leavingFace(coins()), null, 'without a channel its coins are sent back');
  for (const step of STEPS) {
    const cannot = step === 'asset' || step === 'trouble';
    const face = leavingFace(beside({ channel: channel(step) }))!;
    const over = step === 'closing' || step === 'closed' || step === 'forced';
    assert.deepEqual([face.form, face.says], cannot ? [false, out.cannot] : [true, over ? out.rest : out.how], step);
    assert.deepEqual([face.agree, face.stop, face.force], [null, null, null]);
  }
});

test('the review names each step with its fee, and its sum holds', () => {
  const close = 'The wallet and its primary node close the channel, for a fee of about 360 sats.';
  const send = 'The wallet sends everything to this address, for a fee of about 380 sats.';
  const late = 'That can take a day or longer, and Chicory has to run all that time.';
  const back = 'What is yours in the channel comes back to this wallet';
  for (const [step, first, fee = 0] of [
    ['open', [close], 360], ['closing', [close], 360],
    ['confirming', [out.steps.wait, close], 360], ['waiting', [out.steps.wait, close], 360],
    ['closed', [back + '.']], ['forced', [`${back}, for a fee of about 1,300 sats. ${late}`], 1300], ['forced', [`${back}. ${late}`]], [null, []],
  ] as [Channel['step'] | null, string[], number?][]) {
    const face = leavingFace(beside({ channel: step && channel(step), leaving: review({ closeSats: fee, aboutSats: 296473 - fee }) }))!;
    assert.deepEqual(face.steps, [...first, send], String(step));
    assert.deepEqual(face.figures, [['Here now', '296,853 sats']]);
  }
  const face = leavingFace(beside({ channel: channel('opening'), leaving: review({ heldSats: 300000, openSats: 350, aboutSats: 298910 }) }))!;
  assert.deepEqual(face, {
    form: false, wrong: false, address: TO, txid: null, force: null,
    says: 'About 298,910 sats arrive at this address. If it would be less than 295,373 sats, nothing is sent there, and this page asks you again.',
    steps: [out.steps.wait, close, send], figures: [['Here now', '300,000 sats'], ['Fee of the opening', '350 sats']], notes: [out.time],
    agree: { label: 'Take everything out', value: { requestId: 'l1', leastSats: 295373 } },
    stop: { says: null, label: 'Not now', requestId: 'l1' },
  });
  assert.equal(300000 - 350 - 360 - 380, 298910);
});

test('where the fees can take all of it, the page says so before any press', () => {
  const dear = ' If the fees rise, they could take all of it. It is better to wait until they are lower.';
  const none = { aboutSats: 32253, leastSats: 0 };
  const first = leavingFace(beside({ leaving: { ...review(), ...none } as Leaving }))!;
  assert.deepEqual([first.says, first.wrong], ['About 32,253 sats would arrive at this address now.' + dear, true]);
  assert.deepEqual(first.agree!.value, { requestId: 'l1', leastSats: 0 });
  const less = leavingFace(coins({ leaving: agreed('LESS', { why: 'FEE', now: none }) }))!;
  assert.equal(less.says, 'The fees are higher than they were. About 32,253 sats would arrive, and you agreed to 295,373 sats or more. ' +
    'Nothing is sent before you agree again.' + dear);
  assert.deepEqual(less.agree, { label: 'Go on with what the fees leave', value: { requestId: 'l1', leastSats: 0 } });
  const { force, figures } = leavingFace(beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', { leastSats: 0, force: none }) }))!;
  assert.equal(force!.notes[1], 'That costs more and cannot be undone. About 32,253 sats would arrive now.' + dear);
  assert.deepEqual(figures, [], 'nobody agreed to a figure');
});

test('once it is agreed to, the page says what the wallet waits for and what stays true for one who stops', () => {
  const { channel: goes, closing, coins: stay, nothing } = out.stops;
  for (const [waits, step, stops, slow = false] of [
    ['OPENING', 'opening', goes], ['BLOCKS', 'confirming', goes], ['PAYMENT', 'open', goes], ['PRIMARY', 'waiting', goes], ['NO_FEE', 'open', goes],
    ['ASSET', 'asset', nothing], ['TROUBLE', 'trouble', nothing],
    ['CLOSING', 'open', closing], ['CLOSING', 'closing', closing], ['NO_FEE', 'closing', closing],
    ['CLOSED', 'closed', stay, true], ['FORCED', 'forced', stay, true], ['UNKNOWN', 'closed', stay],
    ['HELD', null, stay], ['SENDING', null, stay], ['NO_FEE', null, stay], ['EARLIER', null, stay, true], ['NOT_WORTH', null, stay],
  ] as [Extract<Leaving, { status: 'agreed' }>['waits'], Channel['step'] | null, string, boolean?][]) {
    assert.deepEqual(leavingFace(beside({ channel: step && channel(step), leaving: agreed(waits, waits === 'BLOCKS' ? { blocks: 1 } : {}) })), {
      form: false, says: out.waits[waits], wrong: false, steps: [],
      figures: waits === 'NOT_WORTH' ? [] : [['You agreed to at least', '295,373 sats']],
      notes: [...(slow ? [text.slow] : []), out.goesOn], address: TO, txid: null, agree: null, force: null,
      stop: { says: stops, label: 'Stop here', requestId: 'l1' },
    }, `${waits}, ${step}`);
  }
  assert.ok(leavingFace(beside({ channel: channel('confirming'), leaving: agreed('BLOCKS', { blocks: 0 }) }))!.notes.includes(text.slow));
  const { says, wrong, notes, stop } = leavingFace(coins({ leaving: agreed('REFUSED') }))!;
  assert.deepEqual([says, wrong, notes, stop!.says], [out.waits.REFUSED, true, [], stay], 'nothing goes on by itself');
});

test('what has left cannot be stopped any more', () => {
  const face = (one: ReturnType<typeof sending> | null) => leavingFace(coins({ confirmedSats: 0, leaving: agreed('SENT'), sending: one }))!;
  for (const status of ['waiting', 'sent', 'confirmed'] as const) {
    const { stop, agree, form, says, txid, figures, notes } = face(sending(status));
    assert.deepEqual([stop, agree, form, says, txid], [null, null, false, status === 'waiting' ? out.offered : out.waits.SENT, 'ab'.repeat(32)]);
    assert.deepEqual([figures, notes], [[['Arrives there', '149,780 sats'], ['Fee', '220 sats']], [text.slow]]);
  }
  assert.deepEqual([face(null).txid, face(null).figures], [null, []]);
});

test('when less would arrive the page says how much and why, and asks', () => {
  const now = { aboutSats: 290000, leastSats: 283150 };
  const sum = ' About 290,000 sats would arrive, and you agreed to 295,373 sats or more. Nothing is sent before you agree again.';
  for (const [why, because] of [
    ['FEE', 'The fees are higher than they were.'], ['SPENT', 'Some of the money was spent in the meantime.'],
    ['FORCED', 'The channel was ended by one side alone. That costs more.'],
  ]) {
    const face = leavingFace(coins({ leaving: agreed('LESS', { why, now }) }))!;
    assert.deepEqual([face.says, face.wrong, face.notes], [because + sum, true, []]);
    assert.deepEqual(face.agree, { label: 'Go on with 283,150 sats or more', value: { requestId: 'l1', leastSats: 283150 } });
    assert.equal(face.stop!.says, out.stops.coins);
  }
});

test('to end the channel alone is offered only when the server offers it, with what it costs', () => {
  const at = (over = {}) => leavingFace(beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', over) }))!;
  assert.equal(at().force, null);
  const face = at({ force: { aboutSats: 294029, leastSats: 292349 } });
  assert.deepEqual(face.force, {
    value: { requestId: 'l1', leastSats: 292349 },
    notes: [out.alone.why, 'That costs more and cannot be undone. About 294,029 sats would arrive, and at least 292,349 sats.', out.alone.late, text.slow],
  });
  assert.deepEqual([face.says, face.stop!.says, face.wrong], [out.waits.PRIMARY, out.stops.channel, true]);
  assert.match(out.alone.late, /away for about a day/);
});

test('the page has a sentence for each state that the server names', () => {
  const server = readFileSync(new URL('../../server/asset-channel.js', import.meta.url), 'utf8');
  const named = (pattern: RegExp) => [...new Set([...server.matchAll(pattern)].map(([, name]) => name))].sort();
  assert.deepEqual(named(/waits\('([A-Z_]+)'/g), Object.keys(text.waits).sort());
  const waits = named(/waits: (?:[^,}]*\? )?'([A-Z_]+)'/g);
  assert.ok(waits.length > 10);
  for (const name of [...waits, ...named(/waits: [^,}]*: '([A-Z_]+)'/g)]) assert.ok(name in out.waits, name);
  // An older page beside a newer server says nothing rather than something wrong.
  assert.equal(channelFace(beside({ channel: channel('new' as Channel['step']) }))!.says, '');
});
