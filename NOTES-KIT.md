# FoxKit round 2

See KIT2-READY for calls. FoxServer covers typed requests and answers, tool activity, diffs, attachment references, per-chat models, queued delivery, projects, server folders, checkpoints, read state, permissions and terminals. Undo rolls back history and restores files.

LocalOwner.discover checks the selected home, exclusive lock holder, process, listener and descriptor twice across the handshake where applicable. It never starts a server. Explicit pairing remains necessary.

Keep one ServerPool per profile. Forward lifecycle signals, remove signed-out environments and supply SessionStore from the app. Preserve the relay device key securely. Server policy permits revoking another session. Sign-out forgets local credentials. Renewable pairing links support refresh. Connect requires a fresh relay exchange at expiry.

Pass the expected environment ID and a separate profile cache key to use encrypted previews. ShellViewState and ChatViewState mark cached data stale. Observe individual message rows. Request tracking and resume adapt the owner's reference design. No new reference code was copied this round.

In apps/mac, FOX_KIT_LIVE=1 swift test --disable-sandbox passed 18 active tests including foreground discovery, Replay and the repository relay with simulated cloud boundaries. The separate FOX_KIT_LOAD=1 release test applied all 600,000 updates in 60.002 seconds across 200 cursors and 50,000 rows. Main-actor row mutations took 0.726 seconds. Peak test RSS was 67.58 MiB. This excludes network and rendering.

The arm64 iOS 17 library compiled. Regenerate with node scripts/fox-kit.ts. Generator checks and drift test passed.

Remaining integration work includes app lifecycle wiring, Keychain storage and uploading new attachment bytes. Native agent programs and production cloud accounts were not exercised.
