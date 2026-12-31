import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { channelFace, leavingFace } from './assetChannel.ts';
import type { Channel, ChannelFace, Leaving, Opening } from './assetChannel.ts';
import { words } from './assetWallet.ts';
import { unitsText } from './assetAmounts.ts';
import { waitOf } from '../../server/asset-rules.js';
import { agreed, beside, channel, coins, dollars, limits, noDollars, opening, plan, review, sending, TO } from './assetWallet.fixture.ts';

const { channel: text, leaving: out } = words;
const BLOCK = 'A block comes about every ten minutes.';
const STEPS = Object.keys(text.steps) as Channel['step'][];
const DOLLARS = unitsText('25695', dollars);
const FORCED = 'The channel was ended by one side alone. What is yours in it comes back to this wallet. That can take a day or longer, and Chicory has to run all that time.';
/** What is said of a channel that has gone further than this disk, where the engine says no more of it. */
const TROUBLE = 'The data of this wallet is older than its channel, so the primary node ends the channel. ' +
  'This version of Chicory cannot bring back what is yours in it yet. Keep this wallet.';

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
    ...['SENDING', 'REVIEW', 'PRIMARY_AWAY', 'PRIMARY_SILENT', 'NO_OFFERS', 'SERVER', 'NO_FEE', 'AGAIN'].map(name => [name, null, false]),
  ] as [Opening['waits'], string | null, boolean][])
    assert.deepEqual(channelFace(coins({ opening: opening(waits) })), { about: null, says: text.waits[waits], wrong, figures: [], notes: [], press }, waits);
  assert.equal(channelFace(coins({ opening: opening('FEE_HIGH', { feeSats: 12000, mostSats: 7500 }) }))!.says,
    'Opening a channel costs 12,000 sats now, which is much for these coins. The wallet waits until it costs 7,500 sats or less.');
});

test('a channel is what the wallet and the chain say of it', () => {
  const both = [['Yours', '271,853 sats'], ['The primary node’s', '2,797 sats']];
  const size = [['Size', '274,650 sats']];
  const inAsset = (step: Channel['step'], over = {}) => channel(step, { oursSats: 7800, asset: dollars, ...over });
  const mine = [['Yours', DOLLARS], ['Asset', '\u{2068}Regtest dollars\u{2069} ' + dollars.shortId]];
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
    [channel('trouble'), TROUBLE, [['Size', '274,650 sats']], [], null, true],
    [inAsset('open'), text.steps.open, [...mine, ['You can be paid now, about', unitsText('12847', dollars)], ['Bitcoin in the channel', '7,800 sats']], []],
    [inAsset('waiting'), text.steps.waiting, [...mine, ['Bitcoin in the channel', '7,800 sats']], []],
    [inAsset('switching'), text.steps.switching, size, []],
    [inAsset('held'), text.steps.held, size, [], null, true],
    [inAsset('unread'), text.steps.unread, size, []],
    [channel('closed', { owedSats: 271493 }), text.steps.closed, [['Coming back', '271,493 sats']], [text.slow]],
    [channel('forced', { owedSats: 270709 }), FORCED, [['Coming back', '270,709 sats']], [text.slow]],
    [channel('closed', { owedSats: 0 }), text.steps.closed, [], [text.slow]],
    [channel('forced', { owedSats: 0 }), FORCED, [], [text.slow]],
    [inAsset('forced', { oursSats: null, owedSats: null, units: true }), FORCED, [['Coming back', DOLLARS]], [text.slow, text.liesWith]],
    [inAsset('forced', { owedSats: 5719, units: false }), FORCED, [['Coming back', '5,719 sats']], [text.slow]],
    [channel('forced', { oursSats: null, owedSats: null, units: true, asset: null }), FORCED, [], [text.slow, text.liesWith]],
    [channel('forced', { oursSats: null, owedSats: null, units: false }), FORCED, [], [text.slow]],
    [channel('closed', { owedSats: null, units: null }), text.unknown, [], []],
    [channel('closed', { owedSats: null, units: null, looks: true }), 'The channel is closed. The wallet is looking for what came back of it.', [], []],
    [channel('forced', { owedSats: null, units: null }), text.unknown, [], []],
  ] as [Channel, string, ChannelFace['figures'], string[], string?, boolean?][])
    assert.deepEqual(channelFace(beside({ channel: one })), { about: null, says, wrong, figures, notes, press }, JSON.stringify(one));
  assert.equal(channelFace(coins({ leaving: agreed('SENDING') })), null, 'the way out tells the rest');
});

const HOUR = 3600000;
const SERVER = 'This waits for the Bitcoin server, as this page says at the top.';
const LACKS = 'What brings the money of the channel back to this wallet needs a confirmed coin that pays its fee, and there is none.';
const COIN = LACKS + ' Send some bitcoin to this wallet, as this page says under Deposit.';
const COSTS = 'Blocks cost much now. This goes on by itself once they cost less.';
const RAISED = 'If the fee turns out too low, the wallet raises it by itself with the bitcoin beside the channel.';

test('what a channel waits for beside its blocks is one sentence, and after ten minutes a second one for how long', () => {
  const notes = (step: Channel['step'], code: string, sinceMs = 0, over = {}) =>
    channelFace(beside({ channel: channel(step, { waits: { code, sinceMs }, ...over }) }))!.notes;
  for (const [code, says] of [
    ['EXIT_COIN_SHORT', COIN], ['EXIT_FEES_HIGH', COSTS], ['CHAIN_NO_ANSWER', SERVER], ['CHAIN_SILENT', SERVER],
    ['PEER_UNREACHABLE', 'This waits for the primary node, which does not answer.'],
    ['CLOSE_FEE_SHORT', 'What the channel holds in bitcoin does not pay for closing it together with the primary node now.'],
    ['CLOSE_NOT_OFFERED', 'The primary node cannot close this channel together with the wallet.'],
    ['RECORDS_UNREADABLE', 'The wallet cannot read what it knows of this channel.'],
  ]) {
    assert.deepEqual(notes('closing', code), [says], code);
    assert.deepEqual(notes('closing', code, 3 * HOUR), [says, 'It has been so for about 3 hours.'], code);
  }
  for (const [sinceMs, lasts] of [
    [10 * 60000 - 1, null], [10 * 60000, '10 minutes'], [59 * 60000, '59 minutes'], [59.6 * 60000, 'an hour'], [1.4 * HOUR, 'an hour'], [1.6 * HOUR, '2 hours'],
    [47 * HOUR, '47 hours'], [48 * HOUR, '2 days'], [70 * HOUR, '3 days'],
  ] as [number, string | null][])
    assert.deepEqual(notes('closing', 'EXIT_FEES_HIGH', sinceMs), [COSTS, ...(lasts ? [`It has been so for about ${lasts}.`] : [])], String(sinceMs));
  // A payment is said once, also where the wallet and the channel both name it. What has no words here is not said at all.
  assert.deepEqual(notes('closing', 'PAYMENTS_UNDER_WAY', 0, { payments: 1 }), [text.payment]);
  assert.deepEqual(notes('closing', 'A_NEW_ONE', 3 * HOUR), []);
  // Only for the coin can somebody do something.
  const wrong = (code: string) => channelFace(beside({ channel: channel('forced', { waits: { code, sinceMs: 0 } }) }))!.wrong;
  assert.deepEqual(['EXIT_COIN_SHORT', 'EXIT_FEES_HIGH', 'CHAIN_NO_ANSWER'].map(wrong), [true, false, false]);
});

test('what claims the money of an end can lack a coin too, once that end is in a block', () => {
  const lacks = waitOf({ channelId: 'c1', closeStatus: { over: false, outputs: [{ kind: 'balance', waitsFor: 'coin' }] } }, null, () => 0);
  const { says, wrong, notes } = channelFace(beside({ channel: channel('forced', { owedSats: 150000, waits: { ...lacks!, helpSats: 5000 } }) }), limits)!;
  // Neither is it the transaction that ended the channel that waits, nor does the money come without somebody.
  assert.deepEqual([says, wrong, notes], [FORCED, true, [COIN]]);
});

test('nobody is asked for a coin for the end while one that is enough is on its way', () => {
  const comes = (sinceMs: number) => channelFace(beside({ arrivingSats: 5000,
    channel: channel('forced', { waits: { code: 'EXIT_COIN_SHORT', sinceMs, helpSats: 5000, comes: true } }) }), limits)!;
  assert.deepEqual([comes(0).notes, comes(0).wrong], [[LACKS], false]);
  assert.deepEqual(comes(3 * HOUR).notes, [LACKS, 'It has been so for about 3 hours.']);
});

test('where the network has rules for this wallet, a fee that turns out too low is raised, and only at an end by one side', () => {
  const notes = (step: Channel['step'], code?: string) =>
    channelFace(beside({ channel: channel(step, { blocks: 0, ...(code && { waits: { code, sinceMs: 0 } }) }) }), limits)!.notes;
  assert.deepEqual(notes('forced'), [RAISED]);
  assert.deepEqual([notes('closed'), notes('confirming')], [[text.slow], [text.slow]]);
  // It does not raise it just now, and says why.
  assert.deepEqual([notes('forced', 'EXIT_COIN_SHORT'), notes('forced', 'EXIT_FEES_HIGH')], [[COIN], [COSTS]]);
  assert.deepEqual(notes('forced', 'CHAIN_NO_ANSWER'), [SERVER, RAISED]);

  const face = (step: Channel['step'], waits: Extract<Leaving, { status: 'agreed' }>['waits'], over = {}) =>
    leavingFace(beside({ channel: channel(step), leaving: agreed(waits, over) }), limits)!;
  assert.deepEqual([face('forced', 'FORCED').notes[0], face('closed', 'CLOSED').notes[0]], [RAISED, text.slow]);
  const force = { aboutSats: 294029, leastSats: 292349, why: 'HOLDS', units: false };
  assert.deepEqual(face('waiting', 'PRIMARY', { force }).force!.notes.slice(-2), [RAISED, out.alone.restored]);
});

test('where one side alone ends a channel with an asset, the page says that the bitcoin in it lies on the chain too', () => {
  const holds = { oursSats: 13354, asset: dollars };
  const before = (units: boolean | null) => leavingFace(beside({ channel: channel('waiting', holds),
    leaving: agreed('OFFER', { force: { units, why: 'OFFERS', aboutSats: 24000, leastSats: 20000 } }) }))!.force!.notes[1];
  assert.equal(before(true), 'That cannot be undone. The asset comes back to this wallet and then lies on the chain, and the bitcoin of yours in the channel ' +
    'lies there with it. This version of Chicory can send neither from there, and you cannot remove the wallet while it holds the asset.');
  assert.equal(before(null), 'That cannot be undone. The chain decides whether bitcoin comes back or the asset. If it is the asset, it then lies on the chain ' +
    'with the bitcoin of yours in the channel, and this version of Chicory can send neither from there.');
  // Then the server names no bitcoin any more, since none of it comes back.
  const after = (step: Channel['step']) =>
    channelFace(beside({ channel: channel(step, { ...holds, oursSats: null, owedSats: null, units: true }) }))!.notes.at(-1);
  assert.equal(after('forced'), 'Then the asset lies on the chain, with the bitcoin of yours that was in the channel. ' +
    'Both are still yours, and this version of Chicory can send neither from there.');
  // Both sides have signed this one, and there the bitcoin has an output of its own.
  assert.equal(after('closed'), 'Then the asset lies on the chain. It is still yours, and this version of Chicory cannot send it from there.');
});

test('of a channel of which this disk has only older data the page says what comes back, and no figure', () => {
  const older = 'The data of this wallet is older than its channel, so the wallet cannot close the channel itself. ';
  const keep = ' Keep this wallet, and let Chicory run.';
  for (const [lost, says] of [
    ['bitcoin', older + 'The primary node has to end it. Then the bitcoin of yours in it comes back by itself, but for a payment that was on its way, ' +
      'and unless the channel was switched after this data was written.' + keep],
    ['asset', older + 'Ask the operator of the primary node to end it. If you still hold the asset in it, this version of Chicory can bring back neither the asset nor the bitcoin beside it.' + keep],
  ] as const) {
    const live = channel('trouble', { oursSats: null, theirsSats: null, lost });
    assert.deepEqual(channelFace(beside({ channel: live }))!,
      { about: null, says, wrong: true, figures: [['Size', '274,650 sats'], ['Yours', 'not known now']], notes: [], press: null });
    // On the way out it is the same, in the same words.
    const goes = leavingFace(beside({ channel: live, leaving: agreed('TROUBLE') }))!;
    assert.deepEqual([goes.says, goes.stop!.says], [says, out.stops.nothing]);
    const { form, says: cannot } = leavingFace(beside({ channel: live }))!;
    assert.deepEqual([form, cannot], [false, out.cannot]);
  }
  // Once it is over, what comes back is not known either, until the wallet has it.
  const over = (more: Partial<Channel>) => channel('forced', { oursSats: null, owedSats: null, units: false, ...more });
  for (const lost of ['asset', 'bitcoin'] as const) for (const under of [limits, null]) {
    const found = channelFace(beside({ channel: over({ lost }) }), under)!;
    assert.deepEqual([found.says, found.wrong, found.figures, found.notes], [
      'The channel was ended by one side alone. What is yours in it comes back to this wallet, but for a payment that was on its way. ' +
      'That can take a day or longer, and Chicory has to run all that time.', false, [['Coming back', 'not known now']], []]);
    assert.deepEqual(leavingFace(beside({ channel: over({ lost }), leaving: agreed('FORCED') }), under)!.notes, [out.goesOn]);
    // Where the wallet does not find its part, nothing says that it comes back.
    const stays = 'because its data is older than the channel. This version of Chicory cannot bring that back. Keep this wallet.';
    const untold = over({ lost, untold: true });
    assert.deepEqual(channelFace(beside({ channel: untold }), under), { about: null, wrong: true, figures: [], notes: [], press: null,
      says: 'The channel was ended by one side alone. The wallet cannot find what is yours in it, ' + stays });
    const { form, says } = leavingFace(beside({ channel: untold }), under)!;
    assert.deepEqual([form, says], [false, out.cannot]);
    assert.deepEqual(channelFace(coins({ opening: opening('ENDED', { untold: true }) }), under), { about: null, wrong: true, figures: [], notes: [], press: 'Open another channel',
      says: `The last channel has ended. The wallet could not find what was yours in it, ${stays} It opens another channel only when you ask for it.` });
  }
});

test('the money can be taken out of every channel that can be closed', () => {
  assert.equal(leavingFace(coins()), null, 'without a channel its coins are sent back');
  for (const step of STEPS) {
    const cannot = step === 'unread' || step === 'trouble';
    const face = leavingFace(beside({ channel: channel(step) }))!;
    const over = step === 'closing' || step === 'closed' || step === 'forced';
    const how = step === 'switching' || step === 'held' ? out.how[step] : over ? out.how.rest : out.how.bitcoin;
    assert.deepEqual([face.form, face.says], cannot ? [false, out.cannot] : [true, how], step);
    assert.deepEqual([face.agree, face.stop, face.force], [null, null, null]);
  }
  // An asset is switched back first. One that comes back by the end of the channel stays, and only bitcoin goes out.
  const says = (step: Channel['step'], over: object) => leavingFace(beside({ channel: channel(step, over) }))!.says;
  for (const step of ['open', 'waiting'] as const) assert.equal(says(step, { asset: dollars }), out.how.asset, step);
  assert.equal(says('closing', { asset: dollars }), out.how.rest);
  for (const units of [true, null]) assert.equal(says('forced', { units, oursSats: null, owedSats: null }), out.how.units, String(units));
  assert.equal(says('forced', { units: false }), out.how.rest);
  const { asset, ...others } = out.how;
  assert.match(asset, /switches the channel back to bitcoin.*sends everything/);
  for (const [name, text] of Object.entries(others)) assert.equal(/everything/.test(text), name !== 'held' && name !== 'units', name);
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
    assert.deepEqual(face.figures, [['Bitcoin here now', '296,853 sats']]);
  }
  const face = leavingFace(beside({ channel: channel('opening'), leaving: review({ heldSats: 300000, openSats: 350, aboutSats: 298910 }) }))!;
  assert.deepEqual(face, {
    form: false, wrong: false, address: TO, txid: null, force: null,
    says: 'About 298,910 sats arrive at this address. If it would be less than 295,373 sats, nothing is sent there, and this page asks you again.',
    steps: [out.steps.wait, close, send], figures: [['Bitcoin here now', '300,000 sats'], ['Fee of the opening', '350 sats']], notes: [out.time],
    agree: { label: 'Take everything out', value: { requestId: 'l1', leastSats: 295373 } },
    stop: { says: null, label: 'Not now', requestId: 'l1' },
  });
  assert.equal(300000 - 350 - 360 - 380, 298910);

  // Of one whose asset is on its way back only the bitcoin goes out. What nobody knows yet of its end is not in the sum.
  const open = 'What comes back of the channel is not in this sum, because it is not known yet. If it is bitcoin, it goes to this address too.';
  for (const [units, what, label, notes] of [
    [true, 'the bitcoin', 'Take the bitcoin out', [out.time]], [null, 'the bitcoin', 'Take the bitcoin out', [open, out.time]],
    [false, 'everything', 'Take everything out', [open, out.time]],
  ] as [boolean | null, string, string, string[]][]) {
    const ended = leavingFace(beside({ channel: channel('forced', { units, oursSats: null, owedSats: null }),
      leaving: review({ heldSats: 25000, closeSats: 0, aboutSats: 24620, leastSats: 24240 }) }))!;
    assert.equal(ended.says, 'About 24,620 sats arrive at this address. If it would be less than 24,240 sats, nothing is sent there, and this page asks you again.');
    assert.deepEqual([ended.steps, ended.agree!.label, ended.notes], [[`${back}. ${late}`, `The wallet sends ${what} to this address, for a fee of about 380 sats.`],
      label, notes]);
  }

  // The offer for the asset brings the most of it here.
  const turned = leavingFace(beside({ channel: channel('open', { oursSats: 7800, asset: dollars }),
    leaving: review({ heldSats: 282680, assetSats: 249880, switchSats: 4500, unpaid: 2, aboutSats: 281940, leastSats: 266702 }) }))!;
  assert.deepEqual(turned.steps, ['The wallet switches the asset back to bitcoin. That gives 249,880 sats now, after a fee of 4,500 sats. ' +
    'The primary node sets the price, which can change until then.', close, send]);
  assert.deepEqual(turned.notes, ['2 requests of this wallet are not paid yet. Nobody can pay them after the switch.', out.longer]);
  // Where the fee of the switch is much for the amount, that is said beside what arrives.
  const dear = leavingFace(beside({ channel: channel('open', { oursSats: 7800, asset: dollars }),
    leaving: review({ heldSats: 122680, assetSats: 89880, switchSats: 22500, highFee: true, unpaid: 0 }) }))!;
  assert.deepEqual(dear.notes, ['The fee of the switch is more than a tenth of what it moves now. If you wait until fees are lower, more arrives.', out.longer]);
  // What the asset brings stands in its own line, so it is not in the first one too.
  assert.deepEqual(turned.figures, [['Bitcoin here now', '32,800 sats']]);
  assert.equal(32800 + 249880 - 360 - 380, 281940);
  // One that is worth less than the fee brings nothing.
  for (const [assetSats, pays] of [[-4500, 'pays it.'], [-2520, 'pays 2,520 sats of it, and the asset the rest.']] as const) {
    const short = leavingFace(beside({ channel: channel('open', { oursSats: 7800, asset: noDollars }),
      leaving: review({ heldSats: 32800 + assetSats, assetSats, switchSats: 4500, unpaid: 0 }) }))!;
    assert.deepEqual([short.figures, short.steps, short.notes], [[['Bitcoin here now', '32,800 sats']],
      ['The wallet switches the channel back to bitcoin, for a fee of 4,500 sats. The bitcoin in the channel ' + pays, close, send], [out.longer]]);
  }
});

test('without an offer nobody can say what arrives, and somebody can begin all the same', () => {
  for (const [step, code, says] of [
    ['open', 'PRIMARY_SHORT', 'What arrives is not known now, because there is no offer for the switch back to bitcoin. The primary node has too little for this switch.'],
    ['waiting', null, 'What arrives is not known now, because there is no offer for the switch back to bitcoin. The primary node has to make one.'],
    ['switching', null, out.unsaid.switching], ['held', null, out.unsaid.held],
  ] as [Channel['step'], string | null, string][]) {
    const face = leavingFace(beside({ channel: channel(step, { asset: dollars }),
      leaving: { requestId: 'l1', address: TO, status: 'review', heldSats: null, leastSats: null, code } }))!;
    assert.deepEqual([face.says, face.steps, face.figures, face.notes], [says, [], [], [out.unsaid.begin]]);
    assert.deepEqual(face.agree, { label: 'Begin without an amount', value: { requestId: 'l1', leastSats: null } });
  }
  const none = { aboutSats: 270000, leastSats: 255000 };
  const asks = (over = {}) => leavingFace(beside({ leaving: agreed('LESS', { leastSats: null, why: 'FIRST', now: none, ...over }) }))!;
  assert.deepEqual([asks().says, asks().figures, asks().notes], ['About 270,000 sats would arrive now. The wallet goes on when you agree to it.', [], []]);
  // Whoever began that way has seen no fee, so here is the first place to say that waiting would bring more.
  assert.deepEqual(asks({ highFee: true }).notes, ['The fee of the switch is more than a tenth of what it moves now. If you wait until fees are lower, more arrives.']);
});

test('where the fees can take all of it, the page says so before any press', () => {
  const dear = ' If the fees rise, they could take all of it. It is better to wait until they are lower.';
  const none = { aboutSats: 32253, leastSats: 0 };
  const holds = { ...none, units: false, why: 'HOLDS' };
  const first = leavingFace(beside({ leaving: { ...review(), ...none } as Leaving }))!;
  assert.deepEqual([first.says, first.wrong], ['About 32,253 sats would arrive at this address now.' + dear, true]);
  assert.deepEqual(first.agree!.value, { requestId: 'l1', leastSats: 0 });
  const less = leavingFace(coins({ leaving: agreed('LESS', { why: 'FEE', now: none }) }))!;
  assert.equal(less.says, 'The fees are higher than they were. About 32,253 sats would arrive, and you agreed to 295,373 sats or more. ' +
    'Nothing is sent before you agree again.' + dear);
  assert.deepEqual(less.agree, { label: 'Go on with what the fees leave', value: { requestId: 'l1', leastSats: 0 } });
  const { force, figures } = leavingFace(beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', { leastSats: 0, force: holds }) }))!;
  assert.equal(force!.notes[1], 'That costs more and cannot be undone. About 32,253 sats would arrive now.' + dear);
  assert.deepEqual(figures, [], 'nobody agreed to a figure');
});

test('once it is agreed to, the page says what the wallet waits for and what stays true for one who stops', () => {
  const { channel: goes, closing, coins: stay, nothing, switching } = out.stops;
  for (const [waits, step, stops, slow = false] of [
    ['OPENING', 'opening', goes], ['BLOCKS', 'confirming', goes], ['PAYMENT', 'open', goes], ['PRIMARY', 'waiting', goes], ['NO_FEE', 'open', goes],
    ['SWITCHING', 'switching', switching], ['STUCK', 'held', nothing], ['UNREAD', 'unread', nothing], ['TROUBLE', 'trouble', nothing],
    ['CLOSING', 'open', closing], ['CLOSING', 'closing', closing], ['BUSY', 'open', goes], ['NO_FEE', 'closing', closing],
    ['CLOSED', 'closed', stay, true], ['FORCED', 'forced', stay, true], ['UNKNOWN', 'closed', stay], ['LOOKING', 'closed', stay],
    ['HELD', null, stay], ['SENDING', null, stay], ['NO_FEE', null, stay], ['EARLIER', null, stay, true], ['NOT_WORTH', null, stay],
  ] as [Extract<Leaving, { status: 'agreed' }>['waits'], Channel['step'] | null, string, boolean?][]) {
    assert.deepEqual(leavingFace(beside({ channel: step && channel(step), leaving: agreed(waits, waits === 'BLOCKS' ? { blocks: 1 } : {}) })), {
      form: false, says: waits === 'TROUBLE' ? TROUBLE : out.waits[waits], wrong: false, steps: [],
      figures: waits === 'NOT_WORTH' ? [] : [['You agreed to at least', '295,373 sats']],
      notes: [...(slow ? [text.slow] : []), out.goesOn], address: TO, txid: null, agree: null, force: null,
      stop: { says: stops, label: 'Stop here', requestId: 'l1' },
    }, `${waits}, ${step}`);
  }
  assert.ok(leavingFace(beside({ channel: channel('confirming'), leaving: agreed('BLOCKS', { blocks: 0 }) }))!.notes.includes(text.slow));
  const { says, wrong, notes, stop } = leavingFace(coins({ leaving: agreed('REFUSED') }))!;
  assert.deepEqual([says, wrong, notes, stop!.says], [out.waits.REFUSED, true, [], stay], 'nothing goes on by itself');
  const unsure = leavingFace(coins({ leaving: agreed('UNSURE') }))!;
  assert.deepEqual([unsure.says, unsure.wrong, unsure.notes, unsure.stop!.says], [out.waits.UNSURE, true, [], stay]);
});

test('while there is no offer for the asset the page says why, and when the wallet asks again', () => {
  const says = (over = {}) => leavingFace(beside({ channel: channel('open', { asset: dollars }), leaving: agreed('OFFER', over) }))!.says;
  const none = 'The wallet has no offer yet to switch the channel back to bitcoin. ';
  assert.equal(says({ code: null, nextMs: 0 }), 'The wallet asks its primary node for an offer, to switch the channel back to bitcoin.');
  assert.equal(says({ code: 'PRIMARY_SHORT', nextMs: 230000 }), none + 'The primary node has too little for this switch. It asks again by itself in 4 minutes.');
  assert.equal(says({ code: 'SWITCH_FEE_SHORT', shortSats: 700, nextMs: 0 }),
    none + 'What is in the channel does not pay the fee of a switch. It lacks at least 700 sats. It asks again now.');
  assert.equal(says({ code: 'A_NEW_ONE', nextMs: 7000000 }), none + 'The primary node or this wallet refused it. It asks again by itself in 2 hours.');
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
    ['FORCED', 'The channel was ended by one side alone. That costs more.'], ['PRICE', 'The primary node gives less for the asset than before.'],
    ['CHANGED', 'The price, the fees or what is in this wallet have changed.'], ['UNITS', out.less.UNITS],
  ]) {
    const face = leavingFace(coins({ leaving: agreed('LESS', { why, now }) }))!;
    assert.deepEqual([face.says, face.wrong, face.notes], [because + sum, true, []]);
    assert.deepEqual(face.agree, { label: 'Go on with 283,150 sats or more', value: { requestId: 'l1', leastSats: 283150 } });
    assert.equal(face.stop!.says, out.stops.coins);
  }
});

test('while the wallet keeps a coin for fees the page says how much, and lets its owner go on without it', () => {
  const face = leavingFace(coins({ leaving: agreed('KEPT', { keptSats: 25000, now: { aboutSats: 258687, leastSats: 257851 } }) }))!;
  assert.deepEqual([face.says, face.wrong, face.notes, face.stop!.says], [
    'The wallet still keeps 25,000 sats for fees, and waits until they are free. That takes some minutes, until one of the next blocks. ' +
    'If you go on without them, about 258,687 sats arrive, and they stay in this wallet.', false, [out.goesOn], out.stops.coins]);
  assert.deepEqual(face.agree, { label: 'Go on with 257,851 sats or more', value: { requestId: 'l1', leastSats: 257851 } });
  const alone = leavingFace(coins({ leaving: agreed('KEPT', { keptSats: 25000 }) }))!;
  assert.deepEqual([alone.says, alone.agree], ['The wallet still keeps 25,000 sats for fees, and waits until they are free. That takes some minutes, until one of the next blocks.', null]);
  // What it keeps for the end of a channel is free much later.
  const end = leavingFace(coins({ leaving: agreed('KEPT', { keptSats: 30000, by: 'END', now: { aboutSats: 258687, leastSats: 257851 } }) }))!;
  assert.equal(end.says, 'The wallet still keeps 30,000 sats for the end of the channel, and waits until they are free. That is once the end has six blocks, ' +
    'about an hour after its first. If you go on without them, about 258,687 sats arrive, and they stay in this wallet.');
});

test('to end the channel alone is offered only when the server offers it, with what it costs', () => {
  const at = (over = {}) => leavingFace(beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', over) }))!;
  assert.equal(at().force, null);
  const arrives = { aboutSats: 294029, leastSats: 292349 };
  const face = at({ force: { ...arrives, why: 'HOLDS', units: false } });
  assert.deepEqual(face.force, {
    value: { requestId: 'l1', leastSats: 292349 },
    notes: [out.alone.why.HOLDS, 'That costs more and cannot be undone. About 294,029 sats would arrive, and at least 292,349 sats.', out.alone.late, text.slow, out.alone.restored],
  });
  assert.deepEqual([face.says, face.stop!.says, face.wrong], [out.waits.PRIMARY, out.stops.channel, true]);
  assert.match(out.alone.late, /away for about a day/);
  const rest = 'After that the bitcoin beside the channel goes to your address, about 294,029 sats and at least 292,349 sats. ' +
    'Sending the asset later will need some bitcoin for the fee.';
  for (const [why, units, notes] of [
    ['OFFERS', true, [out.alone.why.OFFERS, out.alone.asset, rest]], ['HOLDS', null, [out.alone.why.HOLDS, out.alone.either, rest]],
    ['SHORT', false, ['For two days in all the channel could not be switched back to bitcoin, and now what is in it does not pay the fee of that. You can end the channel ' +
      'without the primary node.', 'That costs more and cannot be undone. About 294,029 sats would arrive, and at least 292,349 sats.']],
  ] as ['HOLDS' | 'OFFERS' | 'SHORT', boolean | null, string[]][])
    assert.deepEqual(at({ force: { ...arrives, why, units } }).force!.notes, [...notes, out.alone.late, text.slow, out.alone.restored]);
  assert.match(at({ force: { aboutSats: 0, leastSats: 0, why: 'OFFERS', units: true } }).force!.notes[2], /not worth the fee/);
  assert.equal(out.alone.why.OFFERS, 'For two days in all the primary node has made no offer that you agreed to. You can end the channel without the primary node.');
  // Where all of the asset is spent it costs less than the way back and the closing together.
  const spent = leavingFace(beside({ channel: channel('open', { asset: noDollars }), leaving: agreed('OFFER', { code: 'SWITCH_FEE_SHORT', force: { ...arrives, why: 'SHORT', units: false } }) }))!;
  assert.equal(spent.force!.notes[1], 'That cannot be undone. About 294,029 sats would arrive, and at least 292,349 sats.');
});

test('right above the button that ends the channel alone it says what that can lose after a backup was restored, on every network', () => {
  const now = beside({ channel: channel('waiting'), leaving: agreed('PRIMARY', { force: { aboutSats: 294029, leastSats: 292349, why: 'HOLDS', units: false } }) });
  for (const its of [null, limits])
    assert.equal(leavingFace(now, its)!.force!.notes.at(-1), 'If this app was restored from a backup and the primary node has not been connected since, do not end the channel ' +
      'alone: you can lose everything in it. Wait until it connects, or ask its operator to end the channel.');
});

test('the page has a sentence for each state that the server names', () => {
  const server = readFileSync(new URL('../../server/asset-channel.js', import.meta.url), 'utf8');
  const named = (pattern: RegExp) => [...new Set([...server.matchAll(pattern)].map(([, name]) => name))].sort();
  assert.deepEqual(named(/waits\('([A-Z_]+)'/g), Object.keys(text.waits).sort());
  const waits = named(/waits: (?:[^,}]*\? )?'([A-Z_]+)'/g);
  assert.ok(waits.length > 10);
  // The channel in trouble says that by itself.
  for (const name of [...waits, ...named(/waits: [^,}]*: '([A-Z_]+)'/g)]) assert.ok(name in out.waits || name === 'TROUBLE', name);
  // An older page beside a newer server says nothing rather than something wrong.
  assert.equal(channelFace(beside({ channel: channel('new' as Channel['step']) }))!.says, '');
});
