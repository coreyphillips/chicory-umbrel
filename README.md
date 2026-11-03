# Chicory for Umbrel

A private development project bringing Chicory's React Native wallet interface
to a browser, backed by a Beignet wallet running on Umbrel.

![Chicory browser demo](docs/screenshots/browser-home.jpg)

## Current milestone

- Chicory's production screens, glyphs, gestures, payment reviews and shared
  wallet logic render through React Native Web.
- An explicit demo mode provides sample funds, Send, Receive, Activity and
  Settings without opening a real wallet or contacting a wallet host.
- The live client uses the same-origin manager API and Umbrel login session.
  Daemon bearer credentials stay on the server.
- The manager supervises wallet daemons, stores durable wallet data, and serves
  the browser build. Tor and multi-architecture container build support are
  included.
- Community-store release templates are prepared separately from installable
  packages. No release image or installable store has been published.

This is a working development foundation. Real funded payment flows, complete
recovery, container installation on Umbrel and exact motion parity still need
end-to-end verification before a release.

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

Build the Beignet engine separately, then start the manager against a new,
dedicated data directory:

```sh
npm --prefix server ci
DATA_DIR=/tmp/chicory-development-data \
BEIGNET_BIN=/absolute/path/to/beignet/dist/cli/cli.js \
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
BEIGNET_BIN=/absolute/path/to/beignet/dist/cli/cli.js \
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

Same-seed imports on the same network are rejected before a second wallet can
be provisioned. Separate networks can use the same seed, but automatic phrase
sharing between networks from the phone app is not implemented here.

QR scanning decodes frames locally and stops the camera when hidden. Camera
and clipboard APIs depend on browser permissions and a secure origin. A LAN
HTTP URL may require an HTTPS access path for those features.

## Visual parity

The initial browser layout preserves Chicory's narrow wallet canvas on large
screens. Its colors, glyphs, sheets, amount entry, fee review and hold-to-send
flow come from the native source.

Some custom Reanimated entering and exiting animations are unsupported by the
web renderer and currently produce warnings. These transitions, browser font
metrics, keyboard interaction, pointer gestures and reduced-motion behavior
need a dedicated parity pass. Device haptics, OS payment links and native
biometric prompts have platform-specific behavior.

## Verification

```sh
npm run check
npm --prefix server test
```

The browser tests cover transport authentication, import routing, recovery
access, uncertain payment outcomes, public-storage boundaries and session
lifecycle races. Server tests cover the reused manager and duplicate import
protection. See [docs/verification.md](docs/verification.md) for exercised flows
and remaining work.

## Source layout

- `web/chicory/`: an attributed snapshot of Chicory's production UI, with narrow
  browser adaptations and platform-service wrappers.
- `web/platform/`: same-origin wallet transport, host session and browser APIs.
- `server/`: the Beignet Umbrel manager and its tests.
- `docker/`: local container stack and image build.
- `store/`: non-installable release templates and package renderer.

Pinned source revisions are recorded in [sources.json](sources.json). This
repository does not modify either source checkout. Future upstream UI updates
should preserve the platform boundary rather than introducing a separate
browser design.
