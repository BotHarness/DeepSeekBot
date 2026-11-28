# DSH compatibility in Channels

## Sources

- `packages/client/src/index.ts`
- `packages/client/src/client/host-compatibility.ts`
- `packages/client/src/client/bot-sidebar-view.tsx`
- `packages/host-protocol/src/host-compatibility.ts`
- `packages/core/src/cli/cli-doctor.ts`

## Terms

- Channel
- Roster

## Sub-features

- The Channel list panel identifies an unsupported DSH runtime and gives the supported range and rollback version.
- When the startup roster route is missing on a supported version, Channels instead advises checking the Profile. Activity subscriptions start only after these startup checks pass.
- `deepseekbot doctor` can read the running DSH version even when the Tobs core Plugin cannot activate.

## How to get to it (user POV)

Open the isolated Host's Web Client and select Bot mode. Read the alert below the Channels header. Run `deepseekbot doctor --host <origin> --token-file <file>` for the same running Host.

## Driving it with verify-app

1. Start a healthy isolated `0.2.2-rc.5` Host. Open Bot mode and confirm the Channel list panel shows no compatibility alert. Confirm online `doctor` reports the running version and a healthy Plugin.
2. Stop that Host before launching `0.2.3-alpha.3` with Node 24.22.3 or a compatible release. Follow the `dsh-dev` pitfall note for the degraded Profile. Assert that `botharness/list` returns HTTP 404, then capture the real Channels alert in English and Chinese, light and dark. The page must show the alpha version, range and rollback version without the Activity reconnect notice. `doctor` must report `unsupported-dsh-version`.
3. On a supported Host, intercept only the roster list request in the task browser and return HTTP 404. Confirm the Profile recovery alert and absence of Activity reconnect. Repeat with HTTP 503 and confirm the ordinary failure and reconnect path remains available.

## Gotchas

- `verify-app doctor` checks bridge health and therefore fails on the incompatible Host by design. Product `deepseekbot doctor` reports the compatibility diagnostic.
- Web evidence exercises the code shared with Desktop. An installed Desktop build needs its own verification.
