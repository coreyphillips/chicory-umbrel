# Development verification

## Exercised locally

- Production web build.
- Native Home canvas rendered in the browser with sample balances and activity.
- Send entry, amount keypad and fee review.
- Hold-to-send with the explicit demo wallet, producing an Activity entry and
  updated sample balance without a real payment.
- Receive amount entry, fee review and local QR creation with the demo wallet.
- Settings navigation and live setup against an empty manager using a dedicated
  temporary data directory.
- Shared-client transport tests, including same-origin cookies, import,
  recovery phrase access and uncertain payment handling.
- Browser storage and unavailable-biometric behavior.
- Backend test suite, including static UI serving and duplicate seed imports.

## Before a release

- Funded regtest Send, Receive, channel lifecycle and recovery scenarios against
  the actual manager and daemon, including restart during payment.
- Clean container builds and installation on supported Umbrel architectures.
- Umbrel login and gateway behavior on supported OS versions.
- Multi-tab actions, network changes, disconnections and pending backups.
- Camera and clipboard permission paths on real desktop and mobile browsers.
- Motion parity, keyboard access, screen reader behavior and reduced motion.
- A documented backup, restore and update policy for current channel state.

The initial work does not claim production wallet safety or complete visual
parity. Keep testing data separate from existing wallets.
