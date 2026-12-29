# FoxTerm

Built on the KIT skeleton at 6ddb2e6f75. Construct TerminalView(frame:), then call connect with the TerminalSession created for terminalSize. Set searchText, optionAsMeta and title, exit, error or link handlers as needed. No interface changes requested.

No Mac archive or system Zig was present. Run scripts/fox-mac/build-ghostty-vt.sh before SwiftPM. It verifies Zig 0.17.0, builds the pinned arm64 archive offline after extraction and copies the MIT notice. Unicode properties are derived from the web WASM with a local grapheme adapter. Kitty uses libz, Core Graphics and scalar conversions. Uncommon grapheme sequences and animated images remain unverified.

Adapted the owner's TerminalSurface replay isolation and ordered input, CopyModeGrid cell selection and TerminalSnapshotDisplay style and width handling. FoxKit owns transport and sequence deduplication. Each snapshot replaces the VT. Search and selection cover the viewport.

Nine release tests passed. Eight 72×16 web core replays matched text, colours, style flags, spacers and cursor state. Vim and Git were captured locally. Monitor, Codex and Claude Code were synthetic. PNGs and replays are in sibling term-pictures. Set FOX_CASES to its replays directory, FOX_PICTURES to its root and FOX_BENCH=1 for swift test -c release --disable-sandbox --build-system native --no-parallel --filter FoxTermTests in apps/mac.

100 MB ASCII plus final screen update took 46.35 ms. Key encoding through forkpty echo to bitmap took 0.595 ms median, 0.806 ms p95 over 32 keys. Twenty 80×24 engines and renderers with 10,000 lines each added 144.23 MB physical footprint. Core Graphics only. No Metal device or shader compiler. Live window input and remote server untested.

Git denied index.lock. Intended commits

- Build pinned Ghostty for Mac
- Render FoxTerm and connect terminal input
- Verify replays and measure shell latency
