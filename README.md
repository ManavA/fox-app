# Fox

Fox is a Mac app for running coding agents and reviewing their work.

![Fox chat beside a source file in a project workspace](./docs/images/fox-main.webp)

## Download

Fox 2 beta requires an Apple silicon Mac with macOS 13 or later.

1. Download `Fox-2.0.0-beta.1-arm64.dmg` from [GitHub Releases](https://github.com/ManavA/fox-app/releases).
2. Open the disk image, drag Fox to Applications, then open Fox from Applications.
3. Set up an agent. To let agents use Mac apps, choose **Grant** and follow the card in System Settings.

## What you can do

- Run agents in Fox chats or use supported agent programs in terminal tabs.
- Split a workspace to keep chat, terminals, files, and changes in view.
- See command output, changed files, and usage as agents work.
- Use the **Ready** panel to see callers, overlapping changes, and checks related to your branch.

## Pictures

|                                                                                                    |                                                                                       |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ![Terminal look with a command-line composer and status row](./docs/images/fox-terminal-look.webp) | ![Fox chat using the OLED theme with a black background](./docs/images/fox-oled.webp) |
| ![Hacker theme with green text on a dark background](./docs/images/fox-hacker.webp)                | ![Synthwave theme with pink and purple accents](./docs/images/fox-synthwave.webp)     |
| ![Fox chat and changes in the light theme](./docs/images/fox-light.webp)                           | ![Theme picker with color previews](./docs/images/fox-themes.webp)                    |

![Codex running in a native terminal tab](./docs/images/fox-native-codex.webp)
![Setup page with agent sign-in and Mac permissions](./docs/images/fox-setup.webp)
![Workspace split between chat and a second pane](./docs/images/fox-split.webp)
![Shell command with syntax highlighting in the chat composer](./docs/images/fox-command-highlighting.webp)
![Ready panel showing the checks for the current branch](./docs/images/fox-ready.webp)
![Project memory feed with saved notes](./docs/images/fox-memory.webp)
![Usage view showing agent and model totals](./docs/images/fox-usage.webp)

## The fox package

Fox includes [FoxDB](https://github.com/ManavA/fox-db), which indexes project code, finds callers, and stores project notes and handoffs. **Install the fox command** in project settings makes its CLI available outside Fox.

## Build from source

Install [Vite+](https://viteplus.dev/guide/), clone this repository, then run `vp i`. Use `vp run dev:desktop` to run Fox or `vp run build:desktop` to build the desktop app and server. See the [development runbook](./docs/operations/00_development.md) for setup and [Mac packaging](./docs/operations/03_release.md#fox-for-mac) for the disk image.

## Beta limits

The public beta package is for Apple silicon. Updates are manual. Native terminal resume and returning to a Fox chat depend on the agent program. Fox uses your own agent accounts.

## Attribution

Fox is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. See the [MIT license](./LICENSE), [notices](./NOTICE), and [upstream trademark policy](./TRADEMARK.md).
