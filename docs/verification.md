# Development verification

Compared against [Chicory mobile at 4794f6a](https://github.com/coreyphillips/chicory/tree/4794f6af17999d0629c61f60072b978b513841a5) and [Chicory desktop at a463e95](https://github.com/coreyphillips/chicory-desktop/tree/a463e957bed7652a44a599365600c770e71a2b13) on December 4, 2026.

## Hosted wallet coverage

| Flow | Verified behavior |
| --- | --- |
| Lightning primary | The mainnet profile uses the shared relay-only iroh link. The ranked-primary regtest connected two real Beignet peers over iroh, changed the transport of a running TCP wallet and verified both peer identities after restart. Those custom local peers allowed direct paths. In a separate packaged Linux test, the default policy advertised zero direct addresses and kept an authenticated connection relayed while the peer advertised a direct address. |
| Primary settings | Chromium imported an actual primary QR image, saved a same-key onion fallback, changed rank and receive thresholds, selected Porch and removed a peer. Diagnostics show the transport reported by the daemon. Live changes to a public primary or a Tor outage were outside this run. |
| Payment entry | Camera, paste, local QR images, hosted payment links and pubky payment lists feed the existing payment flow. The browser test imported an actual PNG and checked that Send waited for review. A fixture exercised the Paykit browser worker and destination selection. |
| Funds and Activity | The real-client and browser regtests exercised Lightning, on-chain receiving and payouts, a lost payment reply, signed direct funding and a completed drain. Private notes are scoped to a host wallet and network, survive a manager restart, and can be searched in Activity. Tests cover ambiguous matches, damaged notes and cross-origin denial. |
| Channel on hold | A deposit that a channel had taken in before it confirmed can be cancelled by a transaction that spends the same coins. The browser test draws such a wallet from fixtures at five window sizes: what is held has its own part of the balance, a tile and a whispered reason, and Settings has the reason, the price and the force close, or why there is none. A close is started by a hold only, once, for the channel that was held, and a lost answer is settled by the channel itself. A request that nobody could pay meanwhile is not given out. |
| Asset wallet | Settings has its row only where the manager says that this network has such a wallet or can have one; with an engine that makes none on mainnet the browser test finds Settings there drawn as before at four window sizes. The page is drawn from a stand-in for the manager that can lose a request or an answer, in every state that the manager can report, at three widths and with text of twice the size, and worked with the keyboard. The recovery phrase comes before an address is asked for, in every window, and is found in no address, storage or log of the browser. All coins are sent back with the fee shown first, and a lost answer is not known until the manager says what became of it. The channel opens by itself and is emptied on one press: server tests stop the app and the engine at every write, call and question to the chain on the way, lose, repeat and delay each of them, and let the other side close at any moment. There is never a second channel, a second payment to the node or a second last transaction, and never less arrives than was agreed to. The same tests stop a switch at every step, both ways: the offer that was agreed to is started once and no other is, and what became of it is told by the module or not known. A channel that ends in the middle of a switch is judged by the chain. |
| Asset wallet on mainnet | Exercised with stand-ins for the engine and the manager. No wallet on mainnet was made for a test. Nothing is made before the owner says that they know what can be lost, and that warning is in sight in every state of the page. Server tests open a channel from the least and the most that fits, at every fee at which one opens, and find its first switch between the two limits, also when fees have doubled by then. A switch whose fee is much begins only once its rate is named. An end by one side that lacks a coin, a Bitcoin server that gives no headers, and data that is older than its channel each say what waits and what helps. |
| Returning to a wallet | A browser reload can show the prior aggregate balances and their original timestamp while the daemon starts. Rates, quotes and spending wait for a successful live read. The cache stays in manager memory for up to 30 minutes and is scoped to a tab, wallet and network. Locking discards the tab handle. |
| Browser privacy and input | Browser tests cover a hidden balance through reload, keyboard navigation and a payment review remaining open when resizing between wide and compact layouts. Imported pictures are decoded on the browser device. |
| Additional networks | Switching networks opens a wallet with the selected wallet's recovery phrase. The manager matches older wallets by their stored phrase, preserves independent wallets and serializes creation for concurrent switches. Tests cover both 12-word and 24-word phrases. |
| Recovery | An encrypted identity/settings archive was exported from stopped test wallets, inspected and restored on an empty manager. The restored wallets stayed stopped. Repeated inspection recognized existing identities. |
| Phone control | A phone pairs with a separate wallet-control QR and confirms the matching code in the Umbrel interface. Its spending grant and native receipt delivery are independent of how the host connects to a Lightning primary. What a phone may ask of an asset wallet is one list, and the server tests ask for every route of the engine and the module that is not on it. They stop the app, the engine and the answer at every question of a payment and a switch from the phone: it is paid once, or switched once. The requests of a released phone, which knows no units, are held against it. See [remote receipts](remote-receipts.md). |

Run `npm run build && npm run test:browser-parity` with Playwright Chromium installed. Set `CHICORY_TEST_CHROMIUM` to an installed Chromium executable to use it instead. The test serves the build on loopback and uses disposable demo data. The funded checks and the three-node iroh fixture are documented in [the regtest report](regtest.md).

## Platform differences

- Umbrel login and the host data volume protect wallet access. Phone biometrics, Android NFC terminal/tag support, Electron keychain integration and OS-level payment link registration belong to their native clients. A browser can import a QR file over a LAN connection. Camera and clipboard permissions generally require a secure browser origin.
- Activity notes are encrypted with a per-wallet key stored on the host. A full volume backup contains the key and encrypted notes. The identity/settings archive omits notes, current channel state and in-flight payment journals.
- Desktop full backups use individually keyed SQLCipher databases. The current Umbrel engine uses a different on-disk format and maintains a separate host payment journal. Recovery of live channels from a desktop full backup or a seed is unverified. Keeping a single running copy of each wallet is essential for channel safety.
- Phone-local erase applies to that device. On Umbrel the wallet data and phone grants belong to the host. Clearing browser storage removes browser preferences, and closing the tab lets the host continue receiving.


## Browser layout and motion

- Wide desktop workspace with navigation, wallet selection and persistent
  Activity. Compact layouts checked at 820 and 390 pixels wide.
- Open payment detail switched to another payment, then resized to compact
  layout and returned with Escape.
- Balance, glyph and pane transitions use the native animation calculations.
  Custom animations no longer fall through to unsupported web warnings.
- Tests compare native timing, spring rest, interrupted velocity, delayed and
  sequenced callbacks, cancellation, reduced motion and exit retention.
- Physical digits and backspace change only the focused amount controls.
  Request and recovery text fields keep their normal editing behavior.
- Short Enter and pointer presses leave the payment review unsubmitted. A
  deliberate full keyboard or pointer hold submits once. Blur, hidden tabs,
  pointer cancellation and stale timers cancel unfinished holds.
- Inactive panes and departing DOM are inert. Scene focus uses browser DOM
  focus without taking the caret out of a live text field.

## Funded regtest

The isolated Bitcoin and Electrum genesis and manager network were checked
before creating test wallets. Existing Docker stacks and production wallets
were not used. The real shared browser client exercised:

- Wallet creation and selection.
- On-chain receipt pending, confirmation and spendability.
- Two unused requests with distinct Bitcoin addresses, both watched after a
  wallet restart, with exact output attribution.
- Lightning review, send, receipt and Activity settlement.
- Duplicate-review, insufficient-funds and expired-review refusal.
- An on-chain 10,000-sat payout with a verified 362-sat mempool fee equal to
  its reviewed fee, followed by confirmation.
- A fresh client after restart restoring original payment IDs, recipient
  amounts and known fees.

The actual desktop UI sent a 1,000-sat Lightning payment with a displayed
2-sat fee, then created a unified 1,000-sat request and animated its paid
receipt. See [the funded report](regtest.md) for setup, evidence and screenshots.

Funded testing exposed missing host request/activity routes, reused receive
addresses and outgoing debit semantics. The project now supplies durable host
metadata, guarded fresh-address allocation and an explicit amount projection.
Unknown payment outcomes retain their dispatch identity and block a new
submission on that channel until reconciled. Tests cover historic receipt
misattribution, uncertain retries and transaction evidence reuse.

## Before an Umbrel release

- Clean container installation on supported Umbrel architectures and gateway
  versions.
- Complete disaster recovery, backup and update policy for current channel
  state.
- Physical camera, clipboard permissions and assistive technology checks on
  supported browser and operating-system combinations.

The local funded verification uses regtest coins. It does not establish a
production deployment or a completed disaster-recovery workflow.
