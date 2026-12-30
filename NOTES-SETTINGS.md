# Native Fox settings and workspace

Worked on `native-settings`. `NOTES-GAPS.md` records the starting web-to-native gaps.

The downloaded app has searchable native Settings, provider model options, theme and terminal previews, rule review and skills, access controls, computer pairing, project memory sync, and MCP server management. Changes adds local index operations, a commit message suggestion, and server-backed branch actions. Chat adds rewind confirmation, question navigation, queue actions, completions, permission controls, and Markdown export. Terminal adds ANSI colors, Control-Space and named split layouts. Chats and groups adds search, archive recovery, import and race controls. The preview console can add context to a draft.

Offscreen captures cover Settings in light, dark and OLED, Changes at 900 and 2560 points, chat, terminal colors, groups, import and preview. The targeted runs passed 21 native tests and five Store tests using fixtures and disposable Git repositories. The native release executable and FoxKit’s iOS 17 target built.

Remaining parity includes remote Git index operations, workspace-wide Needs you for independently paired hosts, richer question attachments and mentions, some web Settings options, and advanced browser routing. Agent sign-in and standalone host launch belong to ENGINE. Live paired computers, provider actions, pull requests and WebKit console delivery still need an isolated end-to-end run. Checkpoint safety and remote mutation wiring were reviewed against the current server contracts.

FoxKit additions use package-scoped APIs. A server-side Git index service and a paired attention feed would let native clients cover the remaining multi-host workflows.
