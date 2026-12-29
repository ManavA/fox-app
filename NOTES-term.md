# FoxTerm round 2

Run `scripts/fox-mac/check-term.sh`. Thirteen release tests passed here, including eight web replays and an isolated built Fox server. Two FoxKit connections verified 94×30 sharing, 60×18 takeover and reconnect with 128 lines delivered once in order. FoxServer and TerminalSession remain unchanged. Package-only GridSession carries size events, takeover and marked replies.

Last Core Graphics run added 16.81 MB for twenty 80×24 engines with 10,000 coloured lines each after compression and three offscreen targets. Metal remains unmeasured. The script measures two idle and three active textures per visible grid without WindowServer.

The last two mixed 100 MB PTY runs varied from 90 to 139 MB/s at 118–120 fps. Longest main queue gaps were 2.88–8.28 ms with a 1 ms probe. Final key-to-parsed-echo median was 0.089 ms and p95 0.137 ms over 28 keys. This excludes presentation latency.

TerminalView’s source note covers APP integration. Adapted TerminalSurface ordering, CopyModeGrid motions and TerminalSnapshotDisplay width handling. Command-Shift-C enters copy mode. Use arrows, g/G, v or b, y and Escape. Option-drag selects rectangles.

Live IME, dead keys, VoiceOver, menus, drag and Services need desktop verification. Sandbox pasteboard unavailable. No interface requests.

Git denied index.lock. Intended commits

- Follow shared terminal sizes and verify resume
- Share rendering, compress history and parse off-main
- Add history selection, search and Mac input
- Measure mixed PTY traffic and memory
