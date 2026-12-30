# Fox Native · APP round 3

Idle chats show time without icons. Sections fold after six chats. Pins stay in the encrypted workspace. Hover for actions. The tinted sidebar shares a title bar with tabs. Waiting summaries come from the server. Running commands appear for mounted chats.

Approvals describe the action. ⌥⌘1–9 chooses a visible option in the focused chat. Provider choices take precedence. Edit previews require an adjacent pending edit with matching run and path. Expanding a tool fetches omitted output or patches. Completed steps fold together.

Terminal panes follow the theme. ⌘F searches history. ⇧⌘C starts copy mode. Enable ⌃B hints in Settings. Agents and access scopes reflect the server. Added browser reload, Markdown tables, task marks and link destinations.

## Evidence

scripts/fox-mac/check-app.sh runs isolated release checks. 43 tests passed. Standalone welcome bitmap took 321 ms. Replay used 64 MiB with 20 created chats and six shells. Separate 5,000-message scroll/stream p95s were 1.37/0.19 ms for layer updates and 9.02/8.84 ms for bitmaps.
Reviewed 21 offscreen images in app-pictures3. The ad hoc bundle verified but its offscreen probe aborted in the sandbox. The standalone binary rendered.

## Remaining

No pane drag or tear-off, server history or welcome counts, image uploads, inline images, code block controls, Mermaid viewer, shortcut editing, notifications, menu item, quick entry, FoxDB or Git panels. Access is read-only.

On screen, verify packaged launch, traffic lights, hover, VoiceOver, approval focus across splits, provider session scope, reconnect, IME, clipboard and sustained 120 Hz presentation and memory.

## Intended commits

- feat(mac) Simplify sidebar and unify window controls
- feat(kit) Fetch omitted turn details
- feat(mac) Review approvals, tool results and Markdown
- feat(mac) Theme terminals and add search, prefix keys and settings
- test(mac) Check release performance and capture Replay sessions
