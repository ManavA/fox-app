# APP · Fox Native

The arm64 macOS 14 build is in `apps/mac/.build/release/Fox Native.app`. It uses FixtureServer. The design is in `apps/mac/DESIGN.md`. The sibling app-pictures gallery has 15 views in four sizes and four themes, including simulated streaming and thinking.

Ported the owner's action catalog, palette filtering and keyboard selection, project expansion, per-window workspace and proportional pane sizing patterns into AppKit. Menus and search share commands. Tabs restore order and splits. The source list yields space before the middle. Drafts survive switching. The read-only terminal shows fixture output.

Five optimized Swift Testing checks passed via swiftc. SwiftPM could not write its manifest. At 1230 × 800 with 5,006 messages, scrolling mounted at most 16 rows. Across 180 frames each, full bitmap p95 was 5.23 ms scrolling and 3.28 ms streaming 16 upserts per frame. One scroll frame exceeded 8.33 ms. No live refresh, typing, launch, footprint, VoiceOver, pointer drag, relaunch or network validation.

Markdown and syntax highlighting cover common constructs. Attachments are inline UTF-8 text up to 128 KB. Agent/model selections are local. More requires a Fox web URL. Please add provider/model discovery and message options, typed attachments, thinking events and question resolution to FoxKit.

Git denied FETCH_HEAD and index.lock. Copied the ready skeleton at 6ddb2e6f75. Intended commits after integrating that base

- Describe the Mac workspace
- Add native navigation, panes, menus and settings
- Render visible chat rows and send drafts through FoxKit
- Test workspace restoration, answers and frame times
