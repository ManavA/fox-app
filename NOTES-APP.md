# Fox Native · APP round 2

Fox Native finds an existing local host or accepts a pairing link. First use needs a fresh link from Fox Settings → Access. The app starts no server and imports no credentials. It stores sessions and workspace keys under com.foxapp.native in Keychain. Drafts and tabs are encrypted. Disconnects preserve the open view.

Projects, chats, model choices, streaming, queue, stop, questions and approvals use FoxKit. FoxTerm shares tabs with chat and supports four resizable panes, keyboard focus and zoom. The sidebar overlays narrow windows.

## Evidence

16 optimized tests passed. An isolated server with Replay and an in-memory session store exercised pairing, 20 chats, six shells, approvals, queue, questions, stop and simulated sleep/wake. Eleven offscreen PNGs are in app-pictures2.

With 5,000+ synthetic messages, peak mounted rows were 17. At 1230 × 812, p95 bitmap frames took 10.35 ms scrolling and 8.95 ms streaming. Both exceed 8.33 ms. Update alone took 1.39 and 0.47 ms respectively.

SwiftPM couldn't write its output map here. FOX_DIRECT_BUILD=1 scripts/fox-mac/build-app.sh produced a verified ad hoc Apple Silicon bundle. Exclude .proof from commits.

## Remaining

Attachments are text only. Tab tear-off and terminal prefix/copy mode are missing. FoxKit could forward run.created for other clients’ queues and supply patches for path-only diffs.

On screen, test local discovery, Keychain relaunch, Codex and Claude Code, gestures, drag, shortcuts, full screen, Services, VoiceOver, contrast and reduced motion. Measure launch, memory and 120 Hz typing during an hour of use.

## Intended commits

- Sync FoxKit from KIT
- Pair Fox Native and restore encrypted workspaces
- Connect chat and requests to Fox
- Host FoxTerm in tabs and split panes
- Test Replay workflows and package Fox Native
