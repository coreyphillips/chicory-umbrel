import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chainFace, refusalText, switchFace, switchWords as text } from './assetSwitch.ts';
import { agreed, beside, channel, coins, dollars, noDollars, offer, offered, review, turning } from './assetWallet.fixture.ts';
import type { Coins } from './assetWallet.ts';

const NAME = '\u{2068}Regtest dollars\u{2069}';
const DOLLARS = '256.95 \u{2068}TUSD\u{2069}';
const euros = { ...offer, assetId: 'e0'.repeat(32), shortId: 'e0e0e0\u{2026}e0e0e0', name: null, ticker: 'TEUR' };
const face = (over: Partial<Coins> = {}) => switchFace(beside({ offers: [offer], ...over }));
/** The channel once it holds the asset. */
const inAsset = channel('open', { oursSats: 7800, asset: dollars });

test('a switch can be asked for only where the wallet could begin one', () => {
  const asks = face()!;
  assert.deepEqual([asks.says, asks.choices, asks.agree, asks.forget, asks.asset],
    [text.to, [{ asks: { to: offer.assetId }, label: `See what you get in ${NAME}` }], null, null, null]);
  // One whose name is not known is told by its ticker, and one without either by its ID.
  assert.deepEqual(face({ offers: [euros, { ...euros, ticker: null }] })!.choices.map(({ label }) => label),
    ['See what you get in \u{2068}TEUR\u{2069}', 'See what you get in \u{2068}e0e0e0\u{2026}e0e0e0\u{2069}']);
  // From an asset it goes to bitcoin, whatever else is on offer.
  const back = face({ channel: inAsset, offers: [offer, euros] })!;
  assert.deepEqual([back.says, back.choices], [`The wallet can switch all its ${NAME} back to bitcoin. You see first what you get.`,
    [{ asks: { to: 'bitcoin' }, label: 'See what you get in bitcoin' }]]);

  for (const [why, over] of [
    ['there is no channel', { channel: null }], ['nothing is on offer', { offers: [] }],
    ['the way out is looked at', { leaving: review() }], ['the money is on its way out', { leaving: agreed('PRIMARY') }],
    ...(['opening', 'confirming', 'waiting', 'closing', 'closed', 'forced', 'trouble', 'unread'] as const).map(step => [step, { channel: channel(step) }]),
  ] as [string, Partial<Coins>][])
    assert.equal(face(over), null, why);
});

test('an offer says what is given, what comes, and whose ID has to be compared, before the press', () => {
  const to = face({ switching: offered({ unpaid: 2 }) })!;
  assert.deepEqual(to.figures, [['You give', '264,053 sats'], ['You get about', DOLLARS], ['Fee, already taken off', '4,500 sats'],
    ['Bitcoin that stays in the channel', '7,800 sats'], ['You can be paid after it, about', '128.47 \u{2068}TUSD\u{2069}']]);
  assert.equal(to.asset?.assetId, offer.assetId, 'all of it');
  assert.deepEqual([to.says, to.wrong, to.agree, to.forget, to.choices], [text.offer, false, 'q1', { id: 'q1', label: 'Not now' }, []]);
  assert.deepEqual(to.notes, [text.price, text.stays, '2 requests of this wallet are not paid yet. Nobody can pay them after the switch.', text.time,
    'This offer lasts 115 seconds more.']);
  assert.match(text.time, /three blocks.*carries no payment/);

  const back = face({ channel: inAsset, switching: offered({ to: 'bitcoin', gives: { assetId: offer.assetId, units: '25695' }, gets: { sats: 249727 },
    keepsSats: 7800, receiveUnits: null, unpaid: 1, leftMs: 1000 }) })!;
  assert.deepEqual(back.figures, [['You give', DOLLARS], ['You get about', '249,727 sats'], ['Fee, already taken off', '4,500 sats']]);
  assert.equal(back.asset, null, 'nobody has to know bitcoin by its ID');
  assert.deepEqual(back.notes, [text.price, 'One request of this wallet is not paid yet. Nobody can pay it after the switch.', text.time,
    'This offer lasts one second more.']);
});

test('where the asset does not pay the fee of the switch back, the page says what the bitcoin beside it pays', () => {
  const spent = channel('open', { oursSats: 7100, asset: noDollars });
  const asks = face({ channel: spent })!;
  assert.deepEqual([asks.says, asks.choices], [text.spent, [{ asks: { to: 'bitcoin' }, label: 'See what it costs' }]]);
  const all = { to: 'bitcoin', gives: { assetId: offer.assetId, units: '0' }, gets: { sats: 0 }, ownFeeSats: 4500, receiveUnits: null };
  const own = ['Fee, from the bitcoin in the channel', '4,500 sats'], stays = ['Bitcoin that stays in the channel', '2,600 sats'];
  const nothing = face({ channel: spent, switching: offered({ ...all, keepsSats: 2600 }) })!;
  assert.equal(nothing.says, 'All of the asset is spent, so this switch brings nothing. It only costs its fee.');
  assert.deepEqual([nothing.figures, nothing.notes, nothing.agree], [[own, stays], [text.time, 'This offer lasts 115 seconds more.'], 'q1']);
  assert.deepEqual(face({ channel: channel('switching'), switching: turning(all) })!.figures, [own]);
  // What is worth less than the fee pays a part of it.
  const few = { ...all, gives: { assetId: offer.assetId, units: '200' }, ownFeeSats: 2520 };
  const part = [['You give', '2.00 \u{2068}TUSD\u{2069}'], ['You get about', '0 sats'], ['Fee', '4,500 sats'], ['Of that, from the bitcoin in the channel', '2,520 sats']];
  const small = face({ channel: inAsset, switching: offered({ ...few, keepsSats: 2600 }) })!;
  assert.deepEqual([small.says, small.figures, small.notes[0]], [text.offer, [...part, stays], text.price]);
  assert.deepEqual(face({ channel: channel('switching'), switching: turning(few) })!.figures, part);
});

test('an offer that has run out can be agreed to no more', () => {
  const over = face({ switching: offered({ leftMs: 0 }) })!;
  assert.deepEqual([over.says, over.agree, over.figures, over.asset], [text.ranOut, null, [], null]);
  assert.deepEqual(over.choices, [{ asks: { to: offer.assetId }, label: 'Ask for another offer' }]);
  assert.deepEqual(over.forget, { id: 'q1', label: 'Not now' });
});

test('a switch under way tells its step, and what is not known is no failure', () => {
  const at = (over = {}, step = 'switching' as 'switching' | 'held') => face({ channel: channel(step), switching: turning(over) })!;
  const one = at();
  assert.deepEqual([one.says, one.wrong, one.notes, one.choices, one.agree, one.forget],
    ['The switch is done when its transaction has 3 blocks. It has 1. A block comes about every ten minutes.', false, [text.goesOn], [], null, null]);
  assert.deepEqual(one.figures, [['You give', '264,053 sats'], ['You get about', DOLLARS], ['Fee, already taken off', '4,500 sats']]);
  for (const [phase, says] of [
    ['starting', text.phases.starting], ['agreeing', text.phases.agreeing], ['confirming', text.phases.confirming], ['cancelling', text.phases.cancelling],
    ['uncertain', text.unknown], ['a new one', text.unknown], [null, text.unknown],
  ] as [string | null, string][]) {
    const now = at({ phase, confirmations: null });
    assert.deepEqual([now.says, now.wrong, now.notes], [says, false, [text.goesOn]], String(phase));
  }
  assert.doesNotMatch(text.unknown, /fail|wrong|error/i);
  const deep = at({ confirmations: 3 });
  assert.deepEqual([deep.says, deep.notes], ['The transaction of the switch has its 3 blocks. The switch is done once the wallet and its primary node have taken it up.', [text.goesOn]]);
  for (const phase of ['done', 'closed']) assert.deepEqual([at({ phase }).says, at({ phase }).notes], [text.phases[phase], []]);
  const stuck = at({ phase: 'stuck', confirmations: null }, 'held');
  assert.deepEqual([stuck.says, stuck.wrong, stuck.notes], [text.phases.stuck, true, []], 'nothing goes on by itself');
  // Of one that another device began only a part is known.
  const other = at({ unit: null, feeSats: null, gets: null });
  assert.deepEqual(other.figures, [['You give', '264,053 sats']]);
  assert.deepEqual(at({ to: null, unit: null, feeSats: null, gives: null, gets: null }).figures, []);
});

test('a switch says that it waits for the Bitcoin server, and nothing of what its own steps say already', () => {
  const notes = (code: string, sinceMs = 0) => face({ channel: channel('switching'), switching: turning({ waits: { code, sinceMs } }) })!.notes;
  const server = 'This waits for the Bitcoin server, as this page says at the top.';
  for (const code of ['CHAIN_NO_ANSWER', 'CHAIN_SILENT']) assert.deepEqual(notes(code), [server, text.goesOn], code);
  assert.deepEqual(notes('CHAIN_SILENT', 26 * 3600000), [server, 'It has been so for about 26 hours.', text.goesOn]);
  for (const code of ['PEER_UNREACHABLE', 'EXIT_FEES_HIGH', 'A_NEW_ONE']) assert.deepEqual(notes(code), [text.goesOn], code);
});

test('where nothing was switched the page says why, and when it can be asked again', () => {
  const none = { status: 'refused', id: null, to: offer.assetId, unit: offer, code: 'PRIMARY_DAILY_LIMIT', shortSats: null, retryMs: 7000000 } as const;
  const refused = face({ switching: none })!;
  assert.deepEqual([refused.says, refused.notes, refused.wrong, refused.forget],
    ['There was no offer. The primary node had no more offers for this day.', ['You can ask again in 2 hours.'], false, null]);
  assert.equal(refused.choices.length, 1, 'it can be asked at any time');
  assert.deepEqual(face({ switching: { ...none, retryMs: 0 } })!.notes, ['You can ask again now.']);
  assert.deepEqual(face({ switching: { ...none, retryMs: null } })!.notes, []);
  assert.equal(face({ switching: { ...none, code: 'SWITCH_FEE_SHORT', shortSats: 1200 } })!.says,
    'There was no offer. What is in the channel does not pay the fee of a switch. It lacks at least 1,200 sats.');
  const over = face({ switching: { ...none, status: 'over', id: 'q1', code: 'SWITCH_FAILED', retryMs: null } })!;
  assert.deepEqual([over.says, over.forget], ['Nothing was switched. One of its steps did not work.', { id: 'q1', label: 'All right' }]);
  // When it cannot be asked for any more there is only the reason.
  const later = face({ channel: channel('waiting'), switching: none })!;
  assert.deepEqual([later.choices, later.notes], [[], []]);
});

const refused = { status: 'refused', id: null, to: offer.assetId, unit: offer, shortSats: null, retryMs: null } as const;

test('a bound that the switch would pass is named, with what this one would give and what helps', () => {
  const facts = { leastSats: 100000, mostSats: 200000 };
  for (const [code, shortSats, more, says] of [
    ['SWITCH_BELOW_LIMIT', 1700, { ...facts, givesSats: 98300 },
      'A switch to an asset takes at least 100,000 sats, and this one would give about 98,300 sats. A payment to this wallet can change that.'],
    ['SWITCH_ABOVE_LIMIT', null, { ...facts, givesSats: 212000 },
      'A switch to an asset takes at most 200,000 sats, and this one would give about 212,000 sats. Pay some of it out first.'],
    // The offer itself was a little less than the wallet had said.
    ['SWITCH_BELOW_LIMIT', null, { ...facts, givesSats: 100004 }, 'A switch to an asset takes at least 100,000 sats. A payment to this wallet can change that.'],
    ['SWITCH_BELOW_LIMIT', 1700, undefined, 'This wallet has too little for a switch to an asset. A payment to it can change that.'],
    ['SWITCH_ABOVE_LIMIT', null, undefined, 'This wallet has too much for one switch to an asset. Pay some of it out first.'],
  ] as const) {
    const { says: said, choices, notes, names } = face({ switching: { ...refused, code, shortSats, facts: more } })!;
    assert.deepEqual([said, choices.length, notes, names], ['There was no offer. ' + says, 1, [], false]);
  }
});

test('a fee that is much is said, and the offer is asked for once more with its rate', () => {
  const high = { ...refused, code: 'SWITCH_FEE_HIGH', retryMs: 110000, facts: { feeSats: 22500, satPerVbyte: 30.5 } };
  const says = 'There was no offer. The network fee of this switch is 22,500 sats now. That is more than a tenth of what it moves.';
  const to = face({ switching: high })!;
  assert.deepEqual([to.says, to.notes, to.choices], [says, ['You can wait until fees are lower, or ask for the offer with this fee.'],
    [{ asks: { to: offer.assetId }, label: `See what you get in ${NAME}` }, { asks: { to: offer.assetId, satPerVbyte: 30.5 }, label: 'Ask for the offer with this fee' }]]);
  const back = face({ channel: inAsset, switching: { ...high, to: 'bitcoin' } })!;
  assert.deepEqual(back.choices.map(({ asks }) => asks), [{ to: 'bitcoin' }, { to: 'bitcoin', satPerVbyte: 30.5 }]);
  const later = face({ channel: channel('waiting'), switching: high })!;
  assert.deepEqual([later.says, later.notes, later.choices], [says, [], []], 'while none can be asked for it says only why');
});

test('a wallet that is not named says so, with its ID', () => {
  const { says, names } = face({ switching: { ...refused, code: 'WALLET_NOT_NAMED' } })!;
  assert.deepEqual([says, names], ['There was no offer. The primary node sells assets only to wallets that its operator has named, and this one is not among them. ' +
    'Give the operator the ID of this wallet.', true]);
});

test('every reason that the wallet can name has a sentence of its own', () => {
  const codes = ('SWITCH_NOTHING SWITCH_FEE_SHORT SWITCH_BELOW_RESERVE SWITCH_BUSY OFFER_RUNS PRIMARY_DAILY_LIMIT SWITCH_IN_PROGRESS QUOTE_EXPIRED PEER_GAVE_NO_PRICE ' +
    'PEER_UNREACHABLE ASSETS_STARTING SERVICE_DRAINING SWITCH_FEERATE SWITCH_CHANGED SWITCH_NOT_OFFERED SWITCH_UNFIT SWITCH_PROOFS_TOO_BIG PRIMARY_SHORT ' +
    'PRIMARY_DECLINED SWITCH_RECORDS SWITCH_FAILED RECORDS_UNREADABLE WALLET_ERROR SWITCH_BELOW_LIMIT SWITCH_ABOVE_LIMIT SWITCH_FEE_HIGH PRIMARY_FULL WALLET_NOT_NAMED ' +
    'ASSET_NOT_TAKEN ONE_ASSET_ONLY WALLET_UNSUPPORTED CHAIN_NO_ANSWER CHAIN_SILENT').split(' ');
  const other = refusalText('A_NEW_ONE');
  for (const code of codes) assert.notEqual(refusalText(code), other, code);
  assert.equal(refusalText(null), other);
  assert.equal(refusalText('OFFER_RUNS'), 'An earlier offer for this channel had not run out yet.');
  assert.equal(refusalText('SWITCH_BUSY'), 'The channel or its primary node was busy with something else.');
  const collect = (value: unknown): string[] => typeof value === 'string' ? [value]
    : typeof value === 'object' && value ? Object.values(value).flatMap(collect) : [];
  for (const says of [...codes.map(code => refusalText(code)), other, ...collect(text)])
    assert.doesNotMatch(says, /\u{2014}|\b(quote|splice|commitment|final|generation|extension|RFQ|daemon|module|undefined|null)\b/iu, says);
});

test('what came back as an asset is told apart from the coins, with what it means', () => {
  assert.equal(chainFace(coins()), null);
  const unread = chainFace(coins({ onChain: null }))!;
  assert.deepEqual([unread.says, unread.figures, unread.notes], [text.chain.unknown, [], []]);
  const lies = chainFace(coins({ onChain: [dollars, { ...euros, units: null }] }))!;
  assert.deepEqual([lies.says, lies.notes], [text.chain.holds, [text.chain.stays]]);
  assert.deepEqual(lies.figures, [[NAME + ' ' + offer.shortId, DOLLARS], ['\u{2068}TEUR\u{2069} ' + euros.shortId, 'not known now']]);
  assert.match(text.chain.stays, /words do not bring it back.* If one side alone ended the channel, the bitcoin of yours that was in it lies there too\.$/);
  assert.match(text.chain.holds, /cannot send it/);
});
