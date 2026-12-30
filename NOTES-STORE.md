# Fox Mac Store handoff

## Ready

Unsigned Xcode Release archive in `apps/mac/.build/store/Fox-1.0.0-4.xcarchive`. Verified arm64 and x86_64, matching debug symbols, bundle metadata and privacy resources. FOX_STORE excludes host discovery and process launch. It supports Fox app links, pasted links, address plus code, recent servers and the offline Trail Atlas sample. Remote pairing requires HTTPS.

The Store suite passed 43 tests including live pairing on isolated loopback servers, terminal sharing, app replay, sample approval, eight generated web terminal comparisons and sustained load. The executable passed the hidden sample check outside its bundle. Six opaque 2880 × 1800 captures and submission text are in `store/`. [Submission notes](store/Submission.md) include Apple sources, build steps and release checks.

## Open

The disposable ad hoc signature verified with three sandbox entitlements. The bundled app aborted at startup here. A minimal bundled probe aborted during AppKit initialization too. System logs were blocked. Run `scripts/fox-mac/test-store.sh` outside the worker sandbox and investigate any denials. Verify signed Keychain persistence, Intel runtime, Services pasteboard, real desktop interactions and automatic distribution export. No certificate signing or upload performed.

## Review risks

Support and privacy URLs returned 404. Publish both with contact details. Confirm privacy recipients, age answers, name availability, AI disclosure and whether review requires live credentials or advance demo approval. Explain that commands run on the chosen host.

## Intended commits

- Isolate Store pairing and session storage
- Add the offline Trail Atlas workspace
- Archive a universal sandboxed Mac client
- Prepare Store metadata and offscreen captures
