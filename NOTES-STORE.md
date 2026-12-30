# FoxApp · Store round 2

Unsigned universal archive in `apps/mac/.build/store/FoxApp-1.0.0-6.xcarchive`. Both dSYM UUIDs match. Shared macOS and iOS listing, com.foxapp.mac. Owner verified sandbox startup and sample on the prior build, then distribution signing on build 5. Build 6 passed the standalone hidden sample, approval and terminal split.

Both Swift release suites reported 45 tests passing. Two non-Store live shell checks failed initially and passed on rerun without terminal changes. Sustained load passed separately there. Services pasteboard was unavailable.

## Network

Store HTTP requires confirmation for localhost, 127.0.0.1, ::1, .local, 192.168/16, 10/8, 172.16/12, 100.64/10 and fd00::/8, including recent servers. Other servers require HTTPS.

On macOS 27.2 the Foundation probe using build 6’s Info.plist and NSAllowsLocalNetworking received HTTP 200 from a one-request server on this Mac’s LAN IPv4 address, port 55984. Worker sandbox only. Apple App Sandbox verification needs a signed probe, excluded this round. Outside the worker, run `scripts/fox-mac/test-store.sh <archive> <Mac-LAN-IPv4>` for the disposable ad hoc check.

## Submission

Six reviewed 2880 × 1800 images start with the approval. The Mac client has no Fox Link transport and sends no workspace data to the publisher. Check iOS collection for the combined listing. Replace {{PUBLISHER}}, publish both pages and rebuild before distribution. See [submission notes](store/Submission.md). Verify signed Keychain persistence, local network permissions, Intel runtime and Services pasteboard. No signing, upload or commit.
