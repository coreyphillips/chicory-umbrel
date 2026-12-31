// An asset wallet of the packaged app by mainnet's rules: blocks that are proved, fees that count, and a least and a most
// for each switch. An engine on regtest holds to them when its own file says so, and this check writes it there, for the
// wallet and for its primary. The app has no setting for it, and finds the rules out as it does on mainnet. The deposits
// are the least that fits, more than fits, and the most. The primary has to name the wallet first, the Bitcoin server
// gives no headers in the middle of a switch, fees are high on the way back, and an end by one side lacks a coin and has
// to wait for lower fees.
import assert from 'node:assert/strict';
import {
  container, docker, mine, ofPayer, ofPrimary, ofWallet, pass, primary, result, rpc, SERVER, serverSays, settings, startPayer, startPrimary, startServer, stopNodes, until,
  withRules,
} from './asset-nodes.ts';

assert.ok(settings.some(line => /^REGTEST_FORCE_MS=[1-9]/.test(line)), 'Start the app with REGTEST_FORCE_MS, or this waits an hour for a primary that is gone.');
await until('the manager on regtest', () => result('GET', '/api/config'), ({ defaultNetwork }) => defaultNetwork === 'regtest', 30000);
assert.deepEqual(await result('GET', '/api/wallets'), [], 'Use a manager without wallets.');

const LEAST = 153000;
const MOST = 1025000;
const DEAR = 20;
/** The engine asks for the fees once a minute at most. */
async function feesAre(rate: number) {
  serverSays({ rate });
  await new Promise(resolve => setTimeout(resolve, 61000));
}

try {
  startServer();
  const { assetId, uri } = await startPrimary(true);
  await startPayer(uri.split('@')[0]);
  await result('POST', '/api/wallets', { name: 'Regtest bitcoin wallet', network: 'regtest', onchainOnly: true });
  const { wallet: { id } } = await result('POST', '/api/asset-wallets', { network: 'regtest', name: 'Regtest asset wallet', electrum: SERVER });
  const own = '/api/asset-wallets/' + id;
  const press = (route: string, body?: unknown) => result('POST', own + route, body);
  const ready = () => until('the wallet to be ready', () => result('GET', own), state => state.ready);
  const coins = () => result('GET', own + '/coins');
  const mined = async () => { mine(); return coins(); };
  assert.equal((await ready()).module.limits, null, 'an engine that was not told of the rules has them');
  await press('/recovery-phrase');
  await press('/phrase-saved');
  await press('/stop');
  docker('exec', '-u', '1000:1000', container, 'node', '-e', withRules(`/data/wallets/${id}/engine`));
  await press('/start');
  const { module: { limits: { leastSats, mostSats } } } = await ready();
  await result('PATCH', own, { primary: uri });
  await until('the primary to be connected', () => result('GET', own), state => state.module?.primary?.converts);
  const { minSats, maxSats } = await until('its first look at the chain', coins, page => page.minSats);
  assert.deepEqual([leastSats, mostSats, minSats, maxSats], [100000, 1000000, LEAST, MOST]);
  pass('The wallet finds the rules out by itself, and its deposit goes by them', { leastSats, mostSats, minSats, maxSats });

  const { address } = await press('/deposit-address');
  const isOpen = ({ channel }: any) => channel?.step === 'open' && !channel.reserve && channel.theirsSats > 0;
  /** Sends this to the wallet, whose channel is to be this large. After the first one it opens another only when it is asked. */
  async function deposits(sats: number, sizeSats: number, first = false) {
    rpc('sendtoaddress', address, sats / 1e8);
    if (!first) {
      await until('the deposit', mined, ({ confirmedSats, opening }) => confirmedSats === sats && opening?.waits === 'ENDED');
      await press('/channel');
    }
    const page = await until('its channel', mined, isOpen, 300000);
    assert.equal(page.channel.sizeSats, sizeSats);
    return page;
  }
  const asks = async (to: string, more = {}) => (await press('/switch', { to, ...more })).switching;
  const offered = (to: string, more = {}) => until('an offer', () => asks(to, more), ({ status }) => status === 'offer', 240000);
  const fits = ({ gives }: any) => assert.ok(gives.sats >= leastSats && gives.sats <= mostSats, `a first switch gives ${gives.sats}`);
  const begins = async (offer: any) => {
    await press('/switch/confirm', { id: offer.id });
    await until('the switch', coins, ({ switching }) => switching?.phase === 'confirming');
  };
  const inAsset = (page: any) => isOpen(page) && page.channel.asset;

  // The least that fits. The primary sells to nobody before its operator has named them.
  await deposits(LEAST, 127822, true);
  const stranger = await until('the first answer of the primary', () => asks(assetId), ({ code }) => code === 'WALLET_NOT_NAMED');
  assert.equal(stranger.status, 'refused');
  ofPrimary('POST', '/x/assets/primary/wallets', { wallets: [(await result('GET', `/wallets/${id}/api/info`)).nodeId] });
  const there = await offered(assetId);
  fits(there);
  pass('The least deposit fits a first switch, for which the primary has to name the wallet', { gives: there.gives.sats, fee: there.feeSats });

  // Its Bitcoin server gives no headers any more while the switch waits for its blocks.
  await begins(there);
  serverSays({ rate: 1, headers: false });
  const { switching: { waits } } = await until('the word for the server', mined, ({ switching }) => switching?.waits, 240000);
  assert.equal(waits.code, 'CHAIN_NO_ANSWER');
  const { module: { failing } } = await until('the line at the top', () => result('GET', own), state => state.module?.failing?.length);
  assert.ok(failing.some(({ code }: any) => code === 'CHAIN_NO_ANSWER'), JSON.stringify(failing));
  serverSays({ rate: 1 });
  const { channel: { asset: { units: bought } } } = await until('the asset', mined, inAsset, 300000);
  assert.equal(bought, there.gets.units);
  pass('Without headers the switch waited and said for what, and went on by itself when they came', { waited: waits, units: bought });

  // A payment each way.
  const PAID = 1000;
  const holds = (units: number) => until(`${units} units`, coins, page => isOpen(page) && page.channel.asset?.units === String(units));
  const { quoteId } = ofWallet(id)('POST', '/x/assets/receive/quote', { assetId, amountUnits: String(PAID) });
  ofPayer('POST', '/invoice/pay', { bolt11: ofWallet(id)('POST', '/x/assets/receive', { quoteId, description: 'for a check' }).bolt11 });
  await holds(Number(bought) + PAID);
  const { bolt11 } = ofPayer('POST', '/invoice/create', { amountSats: 5000, description: 'for the asset wallet' });
  const bill = ofWallet(id)('POST', '/x/assets/send/quote', { request: bolt11 });
  ofWallet(id)('POST', '/x/assets/send', { quoteId: bill.quoteId, maxUnits: bill.totalUnits });
  const { totalUnits: left } = await until('a payment', async () => ofWallet(id)('GET', '/x/assets/send?paymentHash=' + bill.paymentHash), ({ phase }) => phase === 'paid');
  const { channel: { asset: { units: held } } } = await holds(Number(bought) + PAID - Number(left));
  pass('It was paid and paid in the asset', { came: PAID, left, holds: held });

  // Back while fees are high. The page has to be asked twice. On the way out the wallet names the rate by itself.
  await feesAre(DEAR);
  const dear = await until('a fee that is too high', () => asks('bitcoin'), ({ code }) => code === 'SWITCH_FEE_HIGH', 240000);
  const named = await offered('bitcoin', { satPerVbyte: dear.facts.satPerVbyte });
  assert.equal(named.feeSats, dear.facts.feeSats);
  const to = rpc('getnewaddress');
  const { leaving: review } = await press('/leaving', { address: to });
  assert.equal(review.highFee, true);
  await press('/leaving/confirm', { requestId: review.requestId, leastSats: review.leastSats });
  const over = ({ leaving, sending }: any) => !leaving && sending?.status === 'confirmed';
  const { sending: sent } = await until('the way out', mined, over, 600000);
  assert.equal(Math.round(rpc('getreceivedbyaddress', to) * 1e8), sent.amountSats);
  assert.ok(sent.amountSats >= review.leastSats, 'less arrived than was agreed to');
  pass('With high fees the switch back had to be asked for by its rate, and everything arrived', { ...dear.facts, expected: review.aboutSats, arrived: sent.amountSats });

  // More than fits goes in as far as the app fills a channel. The rest stays beside it, and comes with the way out.
  await feesAre(1);
  const ABOVE = 1100000;
  const { confirmedSats: beside } = await deposits(ABOVE, 1000000);
  assert.equal(beside, ABOVE - 178 - 1000000);
  const most = await offered(assetId);
  fits(most);
  const home = rpc('getnewaddress');
  const { leaving: all } = await press('/leaving', { address: home });
  await press('/leaving/confirm', { requestId: all.requestId, leastSats: all.leastSats });
  const { sending: whole } = await until('the way out', mined, over, 600000);
  assert.ok(whole.amountSats >= all.leastSats, 'less arrived than was agreed to');
  pass('More than the most goes in as far as a channel is filled, and all of it came back', { deposited: ABOVE, beside, gives: most.gives.sats, arrived: whole.amountSats });

  // The most that fits, which is switched. Then the primary is gone, fees are high, and the coin beside the channel is spent.
  await deposits(MOST, 999822);
  const last = await offered(assetId);
  fits(last);
  await begins(last);
  const { channel: { asset: { units } } } = await until('the asset', mined, inAsset, 300000);
  const [{ fundingTxid, fundingOutputIndex }] = ofWallet(id)('GET', '/channels').filter(({ state }: any) => !['CLOSED', 'FORCE_CLOSED'].includes(state));
  ofWallet(id)('POST', '/send-max', { address: rpc('getnewaddress') });
  await until('a wallet without a coin', mined, ({ confirmedSats, arrivingSats }) => confirmedSats + arrivingSats === 0);
  docker('stop', primary);
  await feesAre(DEAR);
  await until('the primary to be missed', coins, ({ channel }) => channel.step === 'waiting');
  const { leaving: blind } = await press('/leaving', { address: home });
  await press('/leaving/confirm', { requestId: blind.requestId, leastSats: null });
  const { leaving: { force } } = await until('the last way out', coins, ({ leaving }) => leaving.force, 240000);
  assert.deepEqual([force.why, force.units, force.leastSats], ['HOLDS', true, 0]);
  await press('/leaving/force', { requestId: blind.requestId, leastSats: 0 });
  // A miner who wants more than the end pays leaves it. Here the check says so, and lets it go once the wallet has raised it.
  const spends = async () => rpc('gettxspendingprevout', JSON.stringify([{ txid: fundingTxid, vout: fundingOutputIndex }]))[0].spendingtxid;
  const end = await until('the end', spends, Boolean);
  rpc('prioritisetransaction', end, 0, -1000000);
  const { channel: { waits: lacks } } = await until('the word for a coin', mined, ({ channel }) => channel?.waits?.code === 'EXIT_COIN_SHORT', 240000);
  assert.deepEqual([lacks.helpSats, lacks.comes], [14000, undefined]);
  rpc('sendtoaddress', address, lacks.helpSats / 1e8);
  await until('the word that a coin is on its way', coins, ({ channel }) => channel?.waits?.comes);
  await until('the wallet to raise the fee', async () => { mine(); return rpc('getmempoolentry', end); }, ({ descendantcount }) => descendantcount > 1, 240000);
  await until('no word for a coin any more', coins, ({ channel }) => channel?.waits?.code !== 'EXIT_COIN_SHORT');
  rpc('prioritisetransaction', end, 0, 1000000);
  // What the end brings can wait, and does for as long as its fee would take more than a tenth of it.
  await until('the word that blocks cost much', mined, ({ channel }) => channel?.waits?.code === 'EXIT_FEES_HIGH', 600000);
  await feesAre(1);
  const { onChain, sending: rest } = await until('the asset on the chain', mined, page => over(page) && page.onChain.length, 600000);
  assert.deepEqual(onChain.map((unit: any) => [unit.assetId, unit.units]), [[assetId, units]]);
  assert.ok(rest.amountSats < lacks.helpSats, `of the coin ${rest.amountSats} sats were left`);
  pass('An end by one side asked for a coin, went on by itself with it, and waited for lower fees with the asset',
    { gives: last.gives.sats, asked: lacks.helpSats, left: rest.amountSats, units });
} catch (error) {
  process.exitCode = 1;
  throw error;
} finally { stopNodes(); }
