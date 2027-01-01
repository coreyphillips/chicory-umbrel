# Chicory for Umbrel

Chicory runs a Bitcoin and Lightning wallet on your Umbrel. Open the wallet
in your browser through Umbrel or pair a supported Chicory phone build over iroh.

![Chicory desktop browser](docs/screenshots/browser-desktop.jpg)

## Install on Umbrel

1. Open **App Store** on your Umbrel and select **Community App Stores**.
2. Add the repository URL `https://github.com/coreyphillips/chicory-umbrel`.
3. Open the **Chicory** community store, select **Chicory**, and choose **Install**.

Open Chicory from your Umbrel home screen. On a fresh installation it
creates your first wallet and opens its overview. Use the backup reminder
to record its 12-word recovery phrase. Chicory can run alongside Beignet and keeps
its own wallets. To pair a phone, open **Settings > Paired phones** on
Umbrel, generate a QR code, then select **Scan Umbrel pairing code** in a
Chicory mobile build that includes pairing.

## Wallet features

- A third symbol under a receive QR means Beignet can fund the Lightning
  channel directly. Share the full Bitcoin URI with its `bgnq` field, keep
  the receiving wallet online and choose **Pay as direct funding** in
  Beignet. An Iroh primary works without a Tor fallback.
- Wide browsers use Chicory desktop’s navigation rail and persistent Activity
  column. Compact browsers use the native panes. Hosts with multiple wallets
  can switch between them in **Settings > Switch wallet**.
- Chicory's custom motion executes the native Reanimated animation objects,
  including springs, delays, sequences, cancellation and reduced motion.
- Physical amount entry, keyboard controls, Escape navigation and deliberate
  pointer or keyboard hold confirmation use the same payment safeguards.
- An explicit demo mode provides sample funds, Send, Receive, Activity and
  Settings without opening a real wallet or contacting a wallet host.
- The live client uses the same-origin manager API and Umbrel login session.
  Daemon bearer credentials stay on the server.
- In Settings, open Network & servers to scan or paste a Lightning primary
  link, manage ranked nodes and choose the receive target. Mainnet uses the
  same relay-only iroh primary default as Chicory mobile and desktop. This
  connection runs from the Umbrel wallet to its Lightning peer.
- The browser reads payment, primary and Electrum QR images locally. A
  payment from an image or clipboard opens Send for review. Public Paykit
  lists can supply payment destinations for a pubky. Looking one up shares
  the pubky and your IP address with the lookup services.
- Reopening a tab can show the last confirmed aggregate balances, labeled
  with their original timestamp. Spending waits for a live wallet read.
- An asset wallet beside your own wallets, in **Settings > Asset wallet**. Its
  Lightning channel holds bitcoin or one Taproot asset, and pays any Lightning
  invoice from either. It is new, and its channel lives on this Umbrel's disk
  alone: read what the page says before you put money in.
- Activity supports searchable private notes stored with the selected Umbrel
  wallet. Balance visibility persists per browser. The wallet backup dialog
  can export, inspect and restore a passphrase-encrypted identity/settings
  archive. Current channel databases require a separate recovery procedure.
- Pair Chicory mobile in Settings using the wallet's iroh QR and the matching
  six-digit code. The phone can view and receive, with a separate spending grant.
  To receive payment notifications while Chicory is closed on Android, enable
  a push server in **Settings > Paired phones** on Umbrel, then enable alerts
  on the paired phone. iOS supports APNs. The browser has a foreground receipt alert.
  [Receipt alerts and native phone delivery](docs/remote-receipts.md)
- The manager supervises wallet daemons, stores durable wallet data, and serves
  the browser build. Tor and multi-architecture container build support are
  included.
- The community store pins the wallet image by digest for both Linux arm64
  and amd64.

Funded Lightning and on-chain flows have been verified on an isolated regtest
chain, through the real shared client and browser UI. Complete disaster
recovery, physical camera tests and installation on Umbrel remain release
checks. See [the regtest report](docs/regtest.md) for evidence and reproduction.

## Run the interface

Use Node 24.22.1 or a supported newer release from `package.json`.

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5173/?demo> for the isolated sample wallet. The banner
identifies sample funds. Demo mode never silently replaces a failed live
connection. Changes to a demo wallet reset when the page reloads.

Open <http://127.0.0.1:5173/> to connect to the manager on port 3000. A failed
connection offers retry rather than showing invented balances.

## Run the manager locally

Install the pinned engine in its own directory and apply the reviewed host
engine patches. The installer refuses source checkouts and other versions.
The container image does both the same way during its build.

```sh
npm --prefix server ci
npm --prefix engine ci --omit=dev
node scripts/apply-engine-patches.mjs engine/node_modules/beignet
DATA_DIR=/tmp/chicory-development-data \
BEIGNET_BIN="$PWD/engine/node_modules/beignet/dist/cli/cli.js" \
npm --prefix server start
```

The local manager binds to `127.0.0.1`. The Vite server proxies `/api` and
`/wallets` to it. Use a regtest Electrum server and primary node when testing
funded flows. Network settings are explicit; no private development server
address is bundled.

For a production browser build served directly by the manager:

```sh
npm run build
DATA_DIR=/tmp/chicory-development-data \
BEIGNET_BIN="$PWD/engine/node_modules/beignet/dist/cli/cli.js" \
npm start
```

See [docker/compose.yml](docker/compose.yml) for the local container stack and
[store/README.md](store/README.md) for release package preparation. The container
image build has not yet been validated by installing it on an Umbrel.

## Ownership and browser behavior

The wallet's keys, signing and current channel database live on Umbrel. Closing
a tab does not stop the daemon. The explicit wallet stop control stops the
selected daemon after confirmation from the server. Browser storage contains
public preferences and backup acknowledgement metadata; no seed, daemon token
or database encryption key is accepted by the preferences adapter.

The reused manager stores its seed files with restrictive filesystem permissions.
It does not reproduce the phone's SQLCipher and Keychain encryption model.
Umbrel login protects access to the application; the browser does not pretend
to offer a native biometric lock.

Switch networks in **Settings > Network & servers**. Chicory opens the current
wallet on that network with the same recovery phrase. The first visit to a
network may ask for an Electrum server and a primary node. Paste a complete
Electrum address such as `electrum.local:60401:t` for TCP or
`electrum.example:50002:s` for TLS. Umbrel resolves LAN names through its host
resolver. Each network has its own balance, history and Lightning channels.

If you previously created an independent regtest wallet, it is still available
under **Settings > Switch wallet**. To open regtest using your original
mainnet phrase, select the original mainnet wallet there and then switch its
network to regtest. The host reuses the phrase locally.

QR scanning decodes frames locally and stops the camera when hidden. Camera
and clipboard APIs depend on browser permissions and a secure origin. A LAN
HTTP URL may require an HTTPS access path for those features.

## Visual parity

Browsers at least 900 pixels wide use a navigation rail and persistent Activity
column. Payment forms stay within a readable workspace. Smaller windows use
the native pane arrangement. Resizing keeps the selected scene and updates
the coordinates used by detail and scanner transitions.

The pinned Reanimated web integration runs Chicory's custom entrance, exit and
layout callbacks through the native animation objects. Tests compare real
timing, springs, interrupted velocity, delay and sequence behavior against the
native algorithms. Exiting DOM remains inert until its animation ends.
Reduced-motion crossfades, focus handoff and keyboard confirmation are covered.
With a wallet open, a link to the Umbrel app with a
`#pay=<percent-encoded bitcoin: or lightning: URI>` fragment opens Send for
review. The page clears the fragment immediately. Browser camera access,
native NFC and system-level link handling depend on the platform.

## Verification

```sh
npm run check
npm --prefix server test
```

The browser tests cover transport authentication, import routing, recovery
access, uncertain payment outcomes, public-storage boundaries and session
lifecycle races. Server tests cover the reused manager and duplicate import
protection, durable browser payment metadata and the guarded engine patch.
See [docs/verification.md](docs/verification.md) for exercised flows and remaining
work. Funded tests are explicit and require the isolated stack described in
[docs/regtest.md](docs/regtest.md).

## Source layout

- `web/chicory/`: an attributed snapshot of Chicory's production UI, with narrow
  browser adaptations and platform-service wrappers.
- `web/platform/`: same-origin wallet transport, host session and browser APIs.
- `server/`: the Beignet Umbrel manager and its tests.
- `engine/`: the Beignet engine that runs each wallet and the module that runs
  [asset wallets](docs/regtest.md#asset-wallets), pinned by their lock file, and
  the loader of that module.
- `docker/`: local container stack and image build.
- `umbrel-app-store.yml` and `chicory-wallet/`: the installable community store.
- `store/`: release templates, registry verification and package renderer.

Pinned source revisions are recorded in [sources.json](sources.json). This
repository does not modify either source checkout. Future upstream UI updates
should preserve the platform boundary rather than introducing a separate
browser design.
