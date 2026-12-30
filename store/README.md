# Publishing the Chicory community app store

Umbrel reads `umbrel-app-store.yml` at the root of the store repository and the manifests in `chicory-wallet/`. The app ID starts with the store ID, `chicory`. The source templates live in this directory. [Umbrel community app store format](https://github.com/getumbrel/umbrel-community-app-store)

## Prepare a release

Publish the matching release tag from the reviewed source revision with the repository's multi-architecture image workflow. The image package must allow anonymous pulls. Use the app's released version in the following commands.

```sh
release_version=0.1.16
release_image="ghcr.io/coreyphillips/chicory-umbrel:$release_version"
release_digest=$(node store/verify-image.mjs --version "$release_version")
release_dir=$(mktemp -d)
node store/prepare.mjs --version "$release_version" --image "$release_image" \
  --digest "$release_digest" --store-repo coreyphillips/chicory-umbrel --out "$release_dir"
```

The verifier fetches the public tag anonymously, checks the registry's digest against the returned bytes and requires both Linux arm64 and amd64 descriptors. The package pins that index so Umbrel selects the correct image for the machine.

Copy `umbrel-app-store.yml` and `chicory-wallet/` from the output to the repository root and commit them together on `main`. For a separate metadata-only store, pass that public repository as `--store-repo owner/name` and commit those same two entries at its root. If the store uses another default branch, pass `--store-branch master` or its branch name. All listing links and asset URLs are derived from the store destination. The included icon is Chicory mobile's official store icon. Both gallery images are of the sample wallet.

Before you publish an older image again, read [Going back to Beignet 0.46.2](../docs/regtest.md#going-back-to-beignet-0462).

## Install on Umbrel

In Umbrel's App Store, open the menu, select Community App Stores and add `https://github.com/coreyphillips/chicory-umbrel`. Open the Chicory store and install Chicory. Open Chicory from the Umbrel dashboard to use its authenticated gateway.

Umbrel routes the browser through `app_proxy` to `chicory-wallet_manager_1:3000`. The manager port stays inside Docker. Persistent wallet seeds, channel databases and pairing grants live in `${APP_DATA_DIR}/data`. The bundled Tor service stores its state in the separate `${TOR_DATA_DIR}/app-chicory-wallet-tor` directory. Tor control uses the per-app password that Umbrel derives for this installation. Port 3016 serves the dashboard, and host Lightning ports 20101 through 20130 can coexist with Beignet's 19101 through 19130 range. An identity/settings archive excludes current channel state. See [wallet recovery and verification](../docs/verification.md).

Run the offline renderer and index validation tests with `node --test store/prepare.test.mjs`.

## Package verification

The v0.1.0 candidate ran behind the [umbrelOS 1.5 app proxy](https://github.com/getumbrel/umbrel/blob/1.5.0/packages/umbreld/source/modules/apps/legacy-compat/docker-compose.app_proxy.yml) and the pinned Tor image on an isolated Docker network. The wallet root redirected anonymous requests to Umbrel login. A health route allowlisted only in the test fixture returned the running manager's response. The manager authenticated to Tor after initial startup and after restarting Tor. An incorrect control password was rejected. Replacing the manager container preserved the disposable regtest wallet's registry entry, seed contents and owner-only seed permissions. Physical umbrelOS installation and a completed Umbrel SSO login remain separate release checks.
