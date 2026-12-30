# Receipt alerts

## Connected wallet

In the Umbrel browser, open **Settings > This browser** and turn on **Receipt alerts**. A newly settled incoming Lightning payment or confirmed incoming Bitcoin transaction shows a dismissible receipt notice and announces it to a screen reader. Activity holds the details. This preference belongs to that wallet, network and browser. It starts off and never asks for system notification permission. Wallet selection, network changes, starting a restore and closing a tab all leave the previous wallet running on Umbrel. **Stop Umbrel wallet** stops the selected wallet for every client. The observer uses the wallet session's existing reads. A hidden tab queues observed receipts and shows one notice when the user returns, even before the next refresh. Closing the tab, locking or changing wallets starts a fresh baseline when the wallet next opens.

`web/platform/receiptAlerts.ts` consumes authenticated wallet snapshots and emits local receipt identities. A confirmed Bitcoin transaction keeps its txid identity even when Activity later attaches it to a unified receive request. Pending receipts, internal transfers, known self-payments and demo wallets are excluded. For direct funding, wallet-core matches a saved payment request to the engine's incoming paid receipt and checks that the channel has locked its funding transaction. A channel open or splice by itself does not trigger an alert. The funding transaction ID keeps a receipt stable if Activity later displays it alongside a separate Lightning payment on the same invoice. Receipt identifiers stay in memory. The browser stores only the opt-in preference.

## Pair a phone

1. Open the wallet in Chicory on Umbrel. In **Settings**, choose **Paired phones**, then **Pair a phone**.
2. On the phone, open **Settings > Scan Umbrel pairing code** and scan the QR on Umbrel.
3. Compare the six digits on both screens, choose whether the phone may send payments, and approve on Umbrel. The QR expires after five minutes. Choose **Create a new code** if it expires before the scan. View and receive is the default permission.
4. The phone opens the host's balance, Activity, Send and Receive screens. The next launch reconnects to the same host. Recovery, channel administration and wallet shutdown stay on Umbrel. To remove a phone, open **Paired phones**, choose **Revoke access** beside its name, and confirm with **Revoke phone**.

The iroh connection uses the host identity from the QR and a separate phone identity held in device secure storage. A sleep, disconnect or phone restart leaves the node running on Umbrel. An existing phone wallet keeps its own seed, channels and funds. In the paired phone’s Settings, select **Use wallet on this phone** to return to it. To move value deliberately, create a receive request on the destination wallet, switch back to the source and review the payment and fees. Pairing itself moves zero sats.

### An asset wallet

An asset wallet has phones of its own. Write down its recovery phrase first, then choose **Paired phones** in **Settings > Asset wallet**. Only a version of Chicory on the phone that knows amounts in units reads this code. An older one says that it is no pairing code, and is refused if it asks for the wallet all the same.

The phone shows what the wallet holds and is paid in that. With its spending right, which here covers payments and switches alike, it pays and switches between bitcoin and the assets that the primary node offers. A switch that begins on the phone is the one that Umbrel shows, and the other way round. The deposit, the primary node, the way out of the channel, the recovery phrase and the removal stay on Umbrel. While the money is being taken out there, the phone can neither pay nor be paid nor switch, and says why.

## Receive a native notification

In the paired phone's Settings, choose **Enable incoming payment notifications** and grant the system permission. The Umbrel host needs an enabled provider for that platform. A confirmed incoming Bitcoin transaction, settled incoming Lightning payment, or incoming direct-funding payment whose channel has locked can trigger a receipt notification while the app is closed. Direct funding requires the engine's incoming receipt, a known positive amount and the locked funding transaction ID. Older engine records missing this evidence stay silent. The default alert says **Payment received**. Tap it to open Activity through the usual app lock and paired connection.

The host keeps the enrollment checkpoint and pending alerts under `/data/receipt-delivery`. It wakes on daemon events and checks the current wallet history every 30 seconds, even with all clients disconnected. It rechecks settlement before retrying, batches outstanding receipts, backs off on provider errors, and expires pending deliveries after a day. Revocation invalidates that enrollment and clears its deliveries. Providers, connectivity and device notification settings can delay or suppress alerts. Activity on Umbrel is the authoritative record.

### iPhone

Chicory uses visible APNs alerts. Its signing profile must enable Push Notifications for the `com.chicory` App ID. The mobile build supplies its APNs environment alongside its device token. Every customer installation should use a publisher-operated relay so the Apple signing key stays with the app publisher. The provider learns delivery timing and an opaque device routing token. [Apple remote notification delivery](https://developer.apple.com/documentation/usernotifications/setting-up-a-remote-notification-server)

For a publisher relay:

1. On the publisher's server, install the pinned server dependencies with `npm ci --prefix server`. Set `CHICORY_APNS_TEAM_ID`, `CHICORY_APNS_KEY_ID`, and `CHICORY_APNS_KEY_FILE` to a topic-specific Apple key for Chicory. Keep the private file readable only by the service account.
2. Issue each Umbrel a separate random 32-byte token encoded as base64url without padding, for example with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`. Configure `CHICORY_APNS_CLIENT_DIGESTS_FILE` as the path to a JSON array of lowercase SHA-256 hex digests of the tokens, hashing their exact text without a newline. Exchange the tokens privately. Removing an installation's digest and restarting the relay revokes that installation.
3. Run `node server/apns-relay.js` behind an HTTPS reverse proxy. It listens on loopback port 3132 by default and accepts `POST /v1/receipts`. Keep request bodies and authorization headers out of proxy logs.
4. On the Umbrel host, set `CHICORY_APNS_RELAY_URL` to the relay's exact HTTPS receipt endpoint and put the installation token in `/data/receipt-delivery/apns-relay.token` inside the manager data volume. Restrict the directory to the manager account and the token file to mode 0600. Recreate the manager with the new environment.

For a private development installation with your own Chicory signing identity, the manager also supports direct APNs. Set the same Apple team and key ID variables on that installation and mount its matching private key at `/data/receipt-delivery/apns.p8`. The distributed image contains no key or installation token.

### Android

1. In Chicory on Umbrel, open **Settings > Paired phones**. Under **Android payment notifications**, choose **Enable with ntfy.sh** to use the public service. For a self-hosted distributor, choose **Use a custom server** and enter its HTTPS origin, for example `https://push.example.org`.
2. On the phone, install and open ntfy. It uses the public server by default and works without an account. For a custom server, select the same server in the distributor’s settings. [ntfy setup on Android](https://unifiedpush.org/users/distributors/ntfy/)
3. In the paired Chicory mobile app, open **Settings > Enable incoming payment notifications**, allow notifications and select your distributor. Keep Chicory open until it shows **Umbrel confirmed notifications for this phone**. You can then close Chicory.

For an amount and payment type in Android alerts, turn on **Show payment details in notifications** in the paired phone’s Settings. The amount uses the format selected by tapping the balance on the Umbrel Overview. For 1,000 sats, the three forms are **₿1,000**, **1,000 sats** and **0.00001 BTC**. The phone also shows whether the payment arrived through Lightning, Bitcoin or direct funding. Open your usual Umbrel wallet browser once after updating to import its previously saved display format. Payments delivered together show a count and a total when every amount is known. A payment of an asset has its amount in units and never in bitcoin, and only where the asset has a name and its decimals are known. The phone formats the preview after decrypting it. Android uses your lock-screen notification settings to decide whether to show private content.

The Umbrel setting applies to all wallets on this host. Each paired phone opts in separately. The distributor receives the encrypted notice and can see its delivery time. The Android receiver decrypts it and posts the notification while the wallet app is closed. After manually force-stopping Chicory in Android Settings, reopen Chicory to resume delivery. [Android notification permission](https://developer.android.com/develop/ui/compose/notifications/notification-permission)

Umbrel keeps the provider preference and the private Web Push signing key in its persistent data volume. You can change servers in Chicory without restarting the manager. Existing installations can still supply the defaults through `CHICORY_UNIFIEDPUSH_ORIGINS` and `CHICORY_WEBPUSH_SUBJECT`. The saved Android setting takes precedence.
