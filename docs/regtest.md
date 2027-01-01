# Funded regtest verification

The payment harness uses the real `UmbrelWalletClient`, this repository's
manager, Bitcoin Core 31 and Electrs. It creates independent regtest wallets
and uses mined test coins. Run the following steps in the same shell, from a
dedicated checkout.

## Start the isolated chain

```sh
run_dir=$(mktemp -d)
export COMPOSE_PROJECT_NAME="chicory-regtest-$(node -p 'crypto.randomUUID()')"
REGTEST_BITCOIN_PORT=0 REGTEST_ELECTRUM_PORT=0 docker compose -f scripts/regtest/compose.yml up -d
export REGTEST_BITCOIN_CONTAINER=$(docker compose -f scripts/regtest/compose.yml ps -q bitcoin)
export REGTEST_ELECTRUM_PORT=$(docker compose -f scripts/regtest/compose.yml port electrs 60401 | cut -d: -f2)
docker exec "$REGTEST_BITCOIN_CONTAINER" bitcoin-cli -datadir=/data -regtest createwallet chicory-test
docker exec "$REGTEST_BITCOIN_CONTAINER" bitcoin-cli -datadir=/data -regtest -rpcwallet=chicory-test -generate 101
```

The unique Compose project creates its own network and volumes. Docker assigns
both published services free loopback ports.

## Prepare the host engine

The production image installs the Beignet engine that
`engine/package-lock.json` pins and applies the project-owned host patch
during its engine stage. For local development, install the same engine in a
separate directory rather than patching a source checkout:

```sh
mkdir "$run_dir/engine"
cp engine/package.json engine/package-lock.json "$run_dir/engine/"
npm --prefix "$run_dir/engine" ci --omit=dev
node scripts/apply-engine-patches.mjs "$run_dir/engine/node_modules/beignet"
```

The patch checks the exact package version and compiled method shapes before
writing, is idempotent, and refuses a directory containing `.git`. It preserves
the ordinary `/address/new` route. The bridge explicitly requests `fresh:true`
and requires a matching acknowledgement. The patched method advances the
durable receive index and registers its exact Electrum subscription before
acknowledging the address. It respects the wallet's unused-address gap limit.
The same patch checks the Lightning invoice outcome before a direct-funding
send and provides a read-only view of signed funding records. The host keeps
the reviewed payment ID and the request ID inside its envelope so Activity
can recover the signed transaction after a lost reply or failed journal write.

The host also applies Chicory Desktop's reserve policy. A wallet advertises
support for a zero reserve and can accept a waiver when its primary opens a
new private channel for a Lightning receipt. A provider keeps the primary
role. Existing channels keep the terms negotiated when they opened. A wallet
started with asset conversion keeps the engine's own setting: its channel can
change between bitcoin and an asset only with both sides at their reserve.

## Start the test manager

```sh
npm ci
npm --prefix server ci
lsof -nP -iTCP:31644-31658 -iTCP:37644-37658 -sTCP:LISTEN
```

Choose unused ranges for this run. If the port check prints a listener, select
a different child range and check it and its corresponding Lightning range
(child port plus 6000). Then start the manager with that allocation.

```sh
DATA_DIR="$run_dir/wallets" \
BEIGNET_BIN="$run_dir/engine/node_modules/beignet/dist/cli/cli.js" \
BIND_HOST=127.0.0.1 PORT=0 DEFAULT_NETWORK=regtest \
DEFAULT_ELECTRUM_HOST=127.0.0.1 DEFAULT_ELECTRUM_PORT="$REGTEST_ELECTRUM_PORT" \
DEFAULT_ELECTRUM_TLS=false CHILD_PORT_BASE=31644 CHILD_PORT_MAX=31658 \
node server/index.js >"$run_dir/manager.log" 2>&1 &
manager_pid=$!
```

## Measure wallet startup

Build the app with `npm run build`. Use a dedicated regtest manager with one
Lightning-first wallet named `Startup test wallet`, connected to an
unfunded primary on loopback. Mine at least one regtest block and wait for
Electrs to index it before timing cold starts. Supply the public wallet ID. The test opens a
new browser context, reloads in the same tab, then stops the test wallet and
opens it again with the primary still running.

```sh
REGTEST_MANAGER_URL="http://127.0.0.1:${manager_port}" \
REGTEST_STARTUP_WALLET_ID="${wallet_id}" REGTEST_EXPECT_NO_CAPTION=1 \
node scripts/regtest/startup.ts
```

Each output row records milliseconds from navigation until the balance control
appears, a live snapshot is available, and the browser displays the primary
as connected. The default is three rounds per case. Set `REGTEST_THROTTLE=1`
to test a Chromium network profile with 40 ms latency, 10 Mbps download and
5 Mbps upload. Use the same wallet, machine, viewport and network profile
when comparing builds.

For an iroh primary, set `REGTEST_IROH_RELAY_URL` to its private loopback
HTTP relay, including the port. Configure the wallet with that exact relay
and no onion fallback. The benchmark compares the authenticated Lightning
public key and iroh endpoint ID with the wallet configuration after each open.

## Verify first-open wallet creation

Start a separate manager as above with an empty data directory, and run
`npm run build` in that checkout. Use a primary on a second local regtest
node so the manager under test starts empty. Start the test manager with
`CHICORY_CONTROL_LOCAL_ONLY=1` to keep its phone pairing listener on loopback.
Set `primary_pubkey` and `primary_port` to that node's public key and Lightning listen port.

```sh
manager_port=$(sed -n 's/^chicory manager listening on :\([0-9]*\) .*/\1/p' "$run_dir/manager.log")
REGTEST_MANAGER_URL="http://127.0.0.1:${manager_port}" \
REGTEST_PRIMARY_URI="${primary_pubkey}@127.0.0.1:${primary_port}" \
node scripts/regtest/first-open.ts
```

The check supplies the local primary in the two initial browsers' public
network settings. It opens both together and verifies they share a single
unfunded wallet and recovery reminder. It reopens that wallet in a clean
browser and checks the Settings controls, dialogs and receipt preference at
desktop and phone widths. It decodes the displayed pairing QR, checks that
tapping it copies the issued invitation, and exercises the clipboard fallback
and invitation expiry. The recovery check uses a public test phrase to
verify that leaving the page conceals the words. To save Settings screenshots,
set `REGTEST_SCREENSHOT_DIR`.
Set `CHICORY_TEST_CHROMIUM` to use an installed Chromium executable.

## Run the flows

```sh
manager_port=$(sed -n 's/^chicory manager listening on :\([0-9]*\) .*/\1/p' "$run_dir/manager.log")
REGTEST_MANAGER_URL="http://127.0.0.1:${manager_port:?Wait for the manager to listen}" \
REGTEST_STATE_FILE="$run_dir/evidence.json" node scripts/regtest/payments.ts
```

Before any wallet is created, the harness verifies the exact regtest genesis
through Bitcoin RPC and Electrum and checks the manager's network. It refuses
a manager that contains any other network. Environment overrides are
`REGTEST_MANAGER_URL`, `REGTEST_BITCOIN_CONTAINER`, `REGTEST_ELECTRUM_PORT` and
`REGTEST_STATE_FILE`. The manager URL must be loopback.

The harness covers:

- Real wallet creation and selection through the shared browser client.
- Unconfirmed on-chain funding, confirmation and automatic channel funding.
- Two unused unified requests with different Bitcoin addresses, then paying
  both after a wallet restart to prove both remain watched.
- Exact Bitcoin request outputs before and after confirmation.
- Lightning receive quote, invoice creation, payment review and a real
  submission whose HTTP success response is discarded. A fresh client
  reconstructs the settled amount and fee, with one debit and one receipt.
- Refusal of an already consumed review, insufficient funds and expired review.
- On-chain send review, actual mempool output and fee, confirmation and Activity.
- Restored Lightning payment amount and fee after stopping and reopening a
  wallet.

The final state file contains public test wallet IDs, their primary URI and
verification results. It contains no recovery phrases or daemon credentials.

### Repeat against the packaged app

With this run's disposable chain still running, the same checks can exercise
the Linux image. The packaged manager gets its own empty temporary data volume
and reaches Electrs by service name. Only its web port is published on loopback.

```sh
docker build -f docker/Dockerfile -t "$COMPOSE_PROJECT_NAME:app" .
app_container=$(docker run -d --init --network "${COMPOSE_PROJECT_NAME}_default" \
  -p 127.0.0.1::3000 --tmpfs /data:rw,size=384m --env DEFAULT_NETWORK=regtest \
  --env DEFAULT_ELECTRUM_HOST=electrs --env DEFAULT_ELECTRUM_PORT=60401 \
  --env DEFAULT_ELECTRUM_TLS=false "$COMPOSE_PROJECT_NAME:app")
REGTEST_MANAGER_URL="http://$(docker port "$app_container" 3000)" \
REGTEST_STATE_FILE="$run_dir/packaged-evidence.json" node scripts/regtest/payments.ts
docker stop "$app_container"
docker rm "$app_container"
```

### Asset wallets

An asset wallet is a second kind of wallet, whose one channel can hold an
asset. The manager makes one beside a bitcoin wallet: on regtest, and on mainnet
once the engine in the image names `mainnetFinalWallets:v1` among its surfaces.
Its page is **Settings > Asset wallet**, which is there only on a network where
the manager has such a wallet or can make one. The page makes the wallet, shows
its recovery phrase, names the node it works with, takes a deposit, switches the
channel between bitcoin and an asset, takes the money out again and removes the
wallet. Its coins lie where BIP 84 puts them, in account 0: deposits at
`m/84'/1'/0'/0/n` and change at `m/84'/1'/0'/1/n`, with coin type 0 in place of
1 on mainnet.

Once 100,000 sats are confirmed and the node can switch, the wallet opens its
first channel by itself. All goes in but the fee and 25,000 sats, which stay
for later fees. Then it pays the node a hundredth of the channel, without which
the channel could not hold an asset.

**Switch** asks the node for an offer and shows its figures, with the whole ID
of the asset. One press agrees to it, and the switch is done three blocks later.
The module of the engine makes it and brings it to its end. The manager writes
down which offer the owner agreed to, starts that one until the module knows it
or the offer has ended, and shows what the module says of it
(`server/asset-switch.js`).

**Take the money out** switches the channel back to bitcoin, closes it and
sends everything to one address, over hours and restarts. Where the asset is
worth less than the fee of that switch, or all of it is spent, the bitcoin in
the channel pays the rest. The owner agrees to the least that arrives; with
less nothing is switched, closed or sent before the owner agrees again. The
page offers to end the channel alone once the node has stood in the way for an
hour. While there is an asset in the channel, it does so too once there has
been no offer for two days that the owner agreed to. An asset that comes back
by such an end lies on the chain, and the owner's bitcoin in the channel lies
there with it. This version can send neither from there, and removes no wallet
that holds one.

#### Mainnet's rules

On mainnet the server makes such a wallet only for a request with
`understood: true`, which the page sends once the box under its warning is
ticked. The warning stands there for as long as the wallet does. An older version
of the app cannot run the wallet, and nobody watches its channel then, so its
money is taken out before anybody goes back to one.

All else that differs goes by what the module says, and not by the name of the
network. Where its `/info` has `limits`, the least and the most of one switch,
the numbers of `server/asset-rules.js` hold:

- **The deposit** is one whose first switch fits between the two at any fee: 153,000
  to 1,025,000 sats for switches of 100,000 to 1,000,000. This app puts no more than
  1,000,000 into a channel on any network. What is above the most stays beside the
  channel. It can be sent back before the channel ends only where it is a coin of
  its own.
- **The ID of the wallet** stands beside its primary node, whose operator has to
  name it there before the node sells it an asset.
- **A fee above a tenth** of what a switch moves is refused until somebody names
  its rate. The page asks for that. On the way out the server names it by itself,
  as long as what the owner agreed to arrives.
- **An end by one side** can cost more than its fee was fixed at. The wallet raises
  it with the coins beside the channel, which are held until the end has six
  blocks. If it has none, the page asks for one, with an address and an amount,
  until enough is on its way. What the end brings is fetched once that costs no
  more than a tenth of it, or 10 sat/vB. Until then the page says that blocks cost
  much.
- **A Bitcoin server** has to give the headers by which the engine proves blocks.
  While it does not, a switch waits, and no channel is opened.

Where the engine says that a channel went further than the data on this disk
(`localDataLoss`), its figures are 0 because nobody knows them, and are not shown.
Only the primary can end such a channel. What it held in bitcoin then comes back,
but for a payment that was on its way. Of a channel with an asset in it nothing
does in this version.

`server/asset-channel.js` does one step at a time. It writes down what the owner
agreed to and the name of the next call. Everything else it reads from the
engine and the chain before each step, so the app can stop anywhere. The engine
does not say when the end of such a channel is settled. The manager asks the
wallet's Bitcoin server for the transaction that ended it
(`server/asset-close.js`), and removes no wallet before that has six blocks.

The wallet runs with a module of two packages, `doberge` and
`@doberge/beignet`, which `engine/package-lock.json` pins beside the engine. The
build starts the packaged engine with the module once and fails if it does not
run. It fails too if the engine makes such wallets on mainnet and the module is
from before that. To try other versions, put their tarballs into `vendor/` before
the build: one of the engine, the two of the module, as `npm run pack:release` of
[doberge](https://github.com/coreyphillips/doberge) makes them from one commit, or
all three.

```sh
docker build -f docker/Dockerfile -t "$COMPOSE_PROJECT_NAME:assets" .
docker volume create "$COMPOSE_PROJECT_NAME-assets"
export REGTEST_MANAGER_CONTAINER=$(docker run -d --init --network "${COMPOSE_PROJECT_NAME}_default" \
  -p 127.0.0.1::3000 -v "$COMPOSE_PROJECT_NAME-assets:/data" --env DEFAULT_NETWORK=regtest \
  --env DEFAULT_ELECTRUM_HOST=electrs --env DEFAULT_ELECTRUM_PORT=60401 \
  --env DEFAULT_ELECTRUM_TLS=false --env REGTEST_FORCE_MS=20000 "$COMPOSE_PROJECT_NAME:assets")
REGTEST_MANAGER_URL="http://$(docker port "$REGTEST_MANAGER_CONTAINER" 3000)" \
npm run test:regtest:asset-wallet
docker stop "$REGTEST_MANAGER_CONTAINER"
docker rm "$REGTEST_MANAGER_CONTAINER"
docker volume rm "$COMPOSE_PROJECT_NAME-assets"
```

The engine binds such a wallet to the place, the inode and the birth time of
its files. It never starts again from a copy, a backup or another folder, so
the app leaves it out of both backup files, which name it instead, and refuses
to make one on a disk where files do not keep these. Give `/data` a named
volume.

The check makes a wallet, reads what the owner's page may read, stops it,
starts it and restarts the container. From the same image it starts the node
that the wallet works with, which issues an asset and offers it at a fixed
price, and another one that pays the wallet and is paid. It removes both at the
end. Then it makes deposits on the chain of `REGTEST_BITCOIN_CONTAINER`, and
kills the app while it opens the channel, pays the node, begins a switch, is in
the middle of the switch back, closes and sends. The node ends a second channel
alone. A third one goes back to bitcoin after all of its asset was spent. The
chain accounts for every sat, and the node for every unit, before the wallet is
removed. The last wallet holds the asset when its node goes away, and ends the
channel without it. All of it takes about ten minutes.

A second check pairs a phone with such a wallet. Start another app from the same
image, with a volume of its own and `--env CHICORY_CONTROL_LOCAL_ONLY=1`, and
run `npm run test:regtest:asset-phone` with the same three settings. The phone
is an iroh endpoint in the app's container, which sends what the phone's app
sends. It is let in by its six digits, sees the wallet, switches it to the asset,
is paid and pays in units, and switches back. The app is killed right after it
answered to that, and makes one switch of it. The phone then pays in bitcoin, and
is refused while the money is taken out and once it is off the list. The code and
the requests of the released app are held against the same wallet, which refuses
both, and against the bitcoin wallet beside it, which takes them. This takes about
two minutes.

A third check runs such a wallet by mainnet's rules. The engine holds to them on
regtest when its own file says `mainnetRulesOnRegtest`, and the check writes that
there, for the wallet and for the node that it works with. The app has no setting
for it. Start another app from the same image, with a volume of its own and
`--env REGTEST_FORCE_MS=20000`, and run `npm run test:regtest:asset-rules` with the
same three settings. The check starts a Bitcoin server of its own before `electrs`,
which says what a block costs and can keep back the headers. It deposits the least
that fits, more than fits and the most. The node refuses the wallet until its
operator has named it. The headers stay away in the middle of a switch, the switch
back is asked for by its rate while fees are high, and an end without the node
waits for a coin until it gets one, and then for lower fees.

`REGTEST_FORCE_MS` is how long the node has to stand in the way before the page
offers to end the channel alone. The manager reads it for wallets on regtest
only.

Without the module, or while
the module does not run, the wallet's channels are not watched. The manager
says so in `GET /api/asset-wallets` and does not start the wallet without it on
Beignet 0.47.11.

### Stop the test services

Wallets remain running for browser verification. In the shell that started
them, shut down this manager and its dedicated chain when finished.

```sh
kill -TERM "$manager_pid"
wait "$manager_pid"
docker compose -f scripts/regtest/compose.yml down
```

The named volumes and manager data remain available for another inspection.

## Host compatibility found by funded testing

The stock host daemon lacks the portable runtime's request registry and browser
payment journal. The manager now keeps those beside each wallet's data, using
durable writes before acknowledging requests or dispatching splice payments.
Uncertain outcomes keep their original request identity. A different request
cannot reuse a channel with an unresolved submission. Completion requires a
verified transaction spending the previous channel funding and paying the
exact recipient output.

New Bitcoin requests cannot claim an address with earlier chain history. The
request's amount is checked against its owned invoice and URI. Receipt lookup
sums only the exact address outputs of transactions whose IDs match their raw
bytes.

Beignet 0.46.2 and 0.47.11 report completed outgoing payment amounts as total
debit with fees included. The manager names the versions this was checked on.
The browser adapter projects a recipient amount only for those explicitly
marked completed records with known fees, preserving the original debit and
fee. Incoming, pending, failed, unmarked and pay-all records are unchanged.

## Hosted client results on December 4, 2026

The 13 checks ran against Beignet 0.46.2, the Chicory manager, the mobile
wallet-core patch, Bitcoin Core 31 and Electrs 0.10.10. For a 12,000-sat
Lightning invoice the harness discarded the host response after one payment
POST. The sender immediately showed an uncertain result. A fresh client
found one completed debit and the recipient found one completed receipt.
The 2-sat fee was within the 12-sat review limit. The original review and a
new review both refused a repeat. Restarting the sender's daemon preserved the
payment ID, amount, fee, and completed status. The payment hash was
`db7d172b6474845a9ae2d19ba4ed8c289e279a5cab5e94e6b4d09845157155b9`.

Two distinct receive addresses stayed watched across a receiver restart.
A separate 10,000-sat on-chain payout confirmed with the reviewed 362-sat
fee and transaction ID
`9ebd6a2b99ffbc409a085b36bba2bf8eb6bdd338cffd9e1f9965bdf509ec12d3`.

The same 13 checks passed on a fresh four-wallet instance of the final
`linux/arm64` Chicory image, ID
`sha256:29e0912ac4f97132f0b2b84bc5f29ece49fa16cecaa862dde5dc1dad54185ead`,
using the digest-pinned Beignet Umbrel 0.44.2 engine layer. Its interrupted
12,000-sat payment settled exactly once with
a 2-sat fee, hash
`e40b840ac33eb253e74033ed57420df8f1373682645e1f9f9bc9548fe7e365b7`.
Its 10,000-sat payout confirmed at the reviewed 362-sat fee, transaction
`758eee5a2dff80894db549045096ed3db3c59b30f7329018db29cfb89f8cbbbc`.

## Engine update results on December 27, 2026

The 13 checks passed against Beignet 0.47.11, installed with `npm ci` from the
lock file in `engine/`, on the host and in a `linux/arm64` image built from
this repository. That image also passed the browser payment, the paired phones
with receipt push and Send Max, and the hosted Iroh primary. The engine stage
built for `linux/amd64` as well, and both of its native modules loaded there,
also under QEMU.

One data volume went from the published 0.1.13 image, which runs Beignet
0.46.2, to this image and back to 0.1.13. Its four wallets kept their
channels, balances, payments and Activity, and one of them paid another on
each engine.

A second run opened one data folder with 0.46.2, with 0.47.11 and with 0.46.2
again. It held eight wallets at the update and thirteen at the way back, five
of them made on 0.47.11. A second manager beside it stayed on 0.46.2
throughout. It ran the primary of some of these wallets, a wallet that paid
and was paid, and a wallet whose primary was in the updated folder. All of
this was under way at the update, and only the force close had confirmed:

| Under way at the update | On 0.47.11 |
| --- | --- |
| Two Lightning payments held by their receivers, one of them through a primary in the updated folder | Each completed once |
| A deposit just moved into a channel | The channel kept it and went on paying |
| A deposit still on its way | It confirmed and moved into the channel |
| A channel just opened by a first receipt | It stayed open and paid an invoice |
| An address payment | It confirmed, with one row in Activity |
| A wallet being emptied to an address | Its closing confirmed, the address received the amount that Activity shows, and the wallet showed zero |
| A force closed channel, with the wallet's own output locked for 144 blocks | The wallet swept the output once, to an address that it watches |

Channels, balances, payments, transactions, invoices and Activity read the
same before and after each change of engine. Requests made on one engine were
paid on the other. On each engine the wallets then paid and were paid, took a
deposit into a channel and paid an address out of one. The way back was made
with two payments under way and every transaction confirmed.

## Channel on hold results on December 27, 2026

Four deposits went into a channel before they confirmed, and the coins of each
were then spent by another transaction that was mined instead. The wallets ran
on Beignet 0.47.11 behind one manager, and their primary, a shop and a payer
behind a second one. The wallet page was open in a browser along the way, at
390 by 844 and at 1360 by 900.

| The cancelled deposit | What followed |
| --- | --- |
| 60,000 sats that another wallet paid to a request of this app, into a channel with 100,000 | Up to the fifth confirmation of the other spend the total stayed, and the page said that the deposit was being checked. At the sixth, 100,000 sats were on hold, and the total had fallen by the deposit alone. A restart of the manager changed nothing. A force close, started once on the page, spent the channel's earlier funding. After 144 blocks 99,637 sats came back, for the 363 sats in fees that the page had estimated. They moved into a new channel, which paid an invoice. |
| 50,000 sats that the wallet had moved in from an address, and then used for a Lightning payment and an address payment | The channel was on hold with no way out. The page said why and offered no close. The address payment became cancelled. A later deposit stayed on chain, and the page said so. |
| 60,000 sats taken in on 0.46.2, and cancelled while the manager was down for the update | The whole channel was on hold after the start on 0.47.11, and the page said that the amount still included the deposit. With the signature that the primary exported (`POST /channel/export-earlier-signature`) and the wallet imported (`POST /channel/import-earlier-signature`), 100,000 sats were on hold and could be force closed. |
| 50,000 sats, where the block with the other spend was then replaced by one with the deposit | The hold ended. The balance and the transfer in Activity were back within seconds, and the channel paid an invoice. |

During a hold a payment, a request and emptying the wallet were refused with
the hold as the reason. The engine has made its invoice by the time a request
is refused, so Activity shows it as waiting until it expires.

The 13 checks passed on the same manager afterwards, and no new wallet refused
its starting channel.

## Going back to Beignet 0.46.2

Beignet 0.46.2 opens the wallets of 0.47.11 again. It opens them in the states
below too, without a warning, but there it can count money that cannot be spent,
and drops a record that a later update does not bring back.

Each deposit into a channel and each address payment out of one gives the
channel a new funding transaction. With a trusted primary the channel uses it
before it confirms, and 0.47.11 keeps a record of the earlier funding in case
the new one never does.

- Wait until every deposit and address payment has confirmed, also those of
  phones and other wallets whose primary runs on this Umbrel. Both sides of a
  channel keep the record. The run above waited for six blocks.
- Do not go back while a row of a wallet's `GET /channels` has
  `fundingConflict`. That channel is on hold because its new funding can no
  longer confirm.
- After a force close of such a channel, wait until the close is resolved.

## Historical browser evidence from the prototype

The desktop browser also selected a funded regtest wallet and sent a real
1000-sat Lightning invoice. Review showed a maximum 12-sat fee and an expected
2-sat fee. A 150 ms press and release did not submit the payment. A subsequent
1100 ms hold completed it once, showing 1000 sats sent and a 2-sat fee. The
engine's exact route fee was 1001 msat. Individual fees round up to sats, while
aggregate balances carry fractional remainders, so successive balance changes
can differ from the displayed rounded fee by 1 sat.

The same browser created a new unified 1000-sat request, showing both Lightning
and Bitcoin payment support. A second real wallet paid it through the shared
client. The open receive screen changed to completed for payment hash
`ed617fac61281ba4d34e2096c50a3e929f3216df65955eabaa8916bf271f633e`.
Screenshots: [sent](screenshots/browser-regtest-send.jpg),
[unified QR](screenshots/browser-regtest-receive.jpg) and
[received](screenshots/browser-regtest-received.jpg).

After restarting the sender, a newly constructed client with an empty local
activity ledger restored both the 12000-sat harness payment and the 1000-sat
browser payment with their original IDs, completed status and known 2-sat
fees. This verifies the displayed recipient amounts come from durable daemon
records after a reload.

## Hosted browser payment and receipt alert

After the funded suite creates its regtest wallets and writes its state file,
keep that manager running and serve the built app from it. The browser test
reads the manager URL and wallet IDs from the same file. It checks the manager
network and the test wallet records before creating an invoice.

```sh
REGTEST_STATE_FILE=/path/to/the/funded-suite-state.json npm run test:regtest:browser
```

Install the Playwright Chromium binary with `npx playwright install chromium`
if needed, or set `CHICORY_TEST_CHROMIUM` to an installed Chromium executable.
Set `CHICORY_RECEIPT_SCREENSHOT` to save the receiver's screen at the moment
the new payment is announced.

The December 4 test passed against both the isolated host and the packaged
Beignet 0.46.2 image. The final image ran against newly provisioned regtest
wallets and produced the screenshot below. The test used separate browser
sessions for the 1360-pixel sender
and 390-pixel receiver. The receiver enabled receipt alerts in Settings and
returned to Home. A short press left the review open. A deliberate hold sent
1,000 regtest sats. The test discarded the host's successful HTTP response
before delivery to the sender. Send showed “Result unknown.” The receiver
showed “Payment received.” The host recorded one outgoing payment and one
settled receipt for the invoice. After a full reload, Activity displayed the
same payment hash, 1,000 sats and the actual 2-sat fee. Entering the invoice
again and asking for a review showed “Already paid.” The browser recorded one
payment POST across the whole test.

[Compact receipt alert captured on regtest](screenshots/browser-regtest-receipt-alert.png)

## Phone pairing and incoming payment push

The phone test uses two funded regtest wallets from the payment harness. It
opens Settings in Chromium, decodes both displayed QR images, compares the
codes returned over iroh, and approves each phone in the browser. The payer
has spending permission. The receiver can only view and receive. Each request
starts a fresh native iroh endpoint, using the same temporary phone identity.

To include encrypted Web Push, run a test recipient on the isolated Compose
network before starting the packaged manager. From this checkout, use the
unique Compose project and temporary directory from the initial setup.

```sh
image="${COMPOSE_PROJECT_NAME}:phones"
distributor="${COMPOSE_PROJECT_NAME}-distributor"
manager_container="${COMPOSE_PROJECT_NAME}-manager"
docker build -f docker/Dockerfile -t "$image" .
mkdir -m 700 "$run_dir/tls"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=distributor \
  -addext subjectAltName=DNS:distributor \
  -keyout "$run_dir/tls/key.pem" -out "$run_dir/tls/cert.pem"
docker run -d --name "$distributor" --network "${COMPOSE_PROJECT_NAME}_default" \
  --network-alias distributor -v "$run_dir/tls:/tls:ro" \
  -v "$PWD/scripts/regtest/phone-distributor.cjs:/test/phone-distributor.cjs:ro" \
  --entrypoint node "$image" /test/phone-distributor.cjs
docker run -d --name "$manager_container" --network "${COMPOSE_PROJECT_NAME}_default" \
  -p 127.0.0.1::3000 --tmpfs /data:rw,size=384m \
  -v "$run_dir/tls/cert.pem:/test-ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/test-ca.pem \
  -e DEFAULT_NETWORK=regtest -e DEFAULT_ELECTRUM_HOST=electrs \
  -e DEFAULT_ELECTRUM_PORT=60401 -e DEFAULT_ELECTRUM_TLS=false \
  -e CHICORY_CONTROL_LOCAL_ONLY=1 "$image"
export REGTEST_MANAGER_URL="http://$(docker port "$manager_container" 3000)"
export REGTEST_STATE_FILE="$run_dir/phone-wallets.json"
node scripts/regtest/payments.ts
REGTEST_MANAGER_CONTAINER="$manager_container" REGTEST_DISTRIBUTOR_CONTAINER="$distributor" \
  node scripts/regtest/phone-payments.cjs
```

The test starts with Android notifications off. It enables ntfy.sh in desktop
Settings and verifies that the local recipient cannot enroll with that choice.
At phone width it changes the server to the isolated distributor, turns
notifications off and reopens Settings to enable them with the saved server.
The paired receiver then opts in to receipt details using the original VAPID
public key. No message is sent to ntfy.sh.

The sender pays a 1,000-sat Lightning invoice over iroh and a second submission
of the consumed review is rejected. While the receiver endpoint and browser
are closed, the HTTPS recipient checks VAPID authorization, decrypts the
AES-128-GCM Web Push payload and verifies a single Lightning receipt for
exactly 1,000 sats with the BTC display format selected in the browser. The test then reconnects the receiver, checks that the payment
appears once in Activity and revokes both grants. Set `CHICORY_TEST_CHROMIUM`
to a Chromium executable if the browser installed for Playwright is unavailable.

The Send Max check pairs the browser-created wallet with spending permission.
The first 50,000 sat Lightning receipt opens a 70,000 sat channel with the
primary. The test checks the negotiated waiver, requests an amountless
invoice from the primary and sends the full balance over the phone link.
It checks the recipient's payment record and verifies that both the phone
balance and the open channel's local balance reach zero.

After the run, remove the two test containers and then bring down the dedicated
Compose project as described above.

```sh
docker rm -f "$manager_container" "$distributor"
```

## Hosted wallet parity checks

The arm64 image passed all 13 funded checks and the browser payment flow on a
fresh regtest chain. In a separate direct-funding payment, the payer signed
200,000 sats. Its Activity row went from pending to completed when the
transaction confirmed. Submitting the original review after restarting the
payer returned the same transaction. The engine had one sender record.
The transaction ID was
`6efe683a2a78a9abd9f92aa2047a276994bf71ec5f5592d1734bda1858e40a1d`.

A hosted wallet then reviewed and submitted a cooperative drain. Bitcoin Core
credited the destination 375,888 sats, matching the completed Activity row for
`060da6a7a541c7d9ab14a4868227aca12603537a7a1450b75394cf062b50ef47`.

## Hosted Iroh primary

Start a fresh loopback regtest manager on the isolated chain described above.
For a private rendezvous relay, install the official relay with
`cargo install --locked --version 1.2.0 --features server iroh-relay`. Create
a temporary configuration file specifying `http_bind_addr = "127.0.0.1:38572"`
and `enable_metrics = false`, then run `iroh-relay --dev --config-path` with
that file. Use a free loopback port for this run.

With the empty manager and relay running, execute:

```sh
REGTEST_MANAGER_URL="http://127.0.0.1:${manager_port}" \
REGTEST_IROH_RELAY_URL="http://127.0.0.1:38572" node scripts/regtest/iroh-primary.ts
```

The test creates two Lightning primaries and a spending wallet through the
shared wallet client. It adds an Iroh peer to a running TCP wallet, changes
the first primary to Iroh, reorders both nodes and sets a receive threshold.
After restarting the wallet it checks each authenticated peer's transport and
endpoint ID, the order, the onion fallback and the threshold. A peer may
report either a direct or relayed Iroh path.
