<p align="center"><img src="./docs/images/fox-logo.png" alt="Fox logo" width="128" /></p>

# Fox

Fox is a Mac app that runs Codex, Claude Code and other coding agents. Each agent works in a Fox chat or in its own terminal program inside a tab. Fox shows the commands, the changed files, and the callers and tests that a change reaches.

![A Codex chat beside the changes it made](./docs/images/fox-main.webp)

## Download

Fox 2 beta needs a Mac with Apple silicon and macOS 13 or later.

**The beta is in its last tests. The signed DMG will appear on [GitHub Releases](https://github.com/ManavA/fox-app/releases).** When it is there:

1. Download `Fox-2.0.0-beta.1-arm64.dmg`.
2. Open it, drag Fox to Applications, then open Fox.
3. Follow the setup. It finds the agents on your Mac and lets you choose a look.

Fox uses the subscriptions you already have. It needs no API key for Codex or Claude Code.

## Two ways to work with an agent

**Fox chat.** Commands, output, thinking and changed files appear as the agent works. Choose how much of it you see.

**The agent's own program.** Open the real Codex or Claude Code in a tab. Move a session between the program and the Fox chat, and keep its history.

| ![The Codex terminal program in a Fox tab](./docs/images/fox-codex.webp) | ![The same Codex tab in the Hacker theme](./docs/images/fox-codex-hacker.webp) |
| :----------------------------------------------------------------------: | :----------------------------------------------------------------------------: |
|                         Codex in its own program                         |                           The same tab, Hacker theme                           |

## Real terminals

Commands get colors while you type them: programs, options, strings, pipes and comments. A mark at the left shows if a command passed.

![Shell commands with syntax colors and their output](./docs/images/fox-shell.webp)

## See what a change breaks

**Ready** reads the code graph of your project. It lists callers that still use the old form of a function, overlapping work in other checkouts, and the tests that reach the change. In this picture an agent changed a function and missed three callers.

![The Ready panel blocks a change with three callers that were not updated](./docs/images/fox-ready.webp)

## Full terminal look

One command turns the whole app into a terminal: a prompt line, numbered tabs, a status row, and no buttons in the way. It works with every theme.

|         ![Terminal look in the Fox theme](./docs/images/fox-terminal.webp)         |       ![Terminal look in the Hacker theme](./docs/images/fox-terminal-hacker.webp)       |
| :--------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------: |
|                                        Fox                                         |                                          Hacker                                          |
|     ![Terminal look in the Amber theme](./docs/images/fox-terminal-amber.webp)     | ![Terminal look in the Retro Gaming theme](./docs/images/fox-terminal-retro-gaming.webp) |
|                                       Amber                                        |                                       Retro Gaming                                       |
| ![Terminal look in the Synthwave theme](./docs/images/fox-terminal-synthwave.webp) |      ![Terminal look in the Dracula theme](./docs/images/fox-terminal-dracula.webp)      |
|                                     Synthwave                                      |                                         Dracula                                          |
|      ![Terminal look in the OLED theme](./docs/images/fox-terminal-oled.webp)      |         ![Terminal look in light colors](./docs/images/fox-terminal-light.webp)          |
|                                        OLED                                        |                                          Light                                           |

## More than 30 themes

Each theme has colors for the app, the code and the terminal. Two are made for color-blind people, and one has high contrast. You can also make your own.

|       ![OLED theme](./docs/images/fox-oled.webp)       | ![Fox theme in light colors](./docs/images/fox-light.webp) |     ![Synthwave theme](./docs/images/fox-synthwave.webp)     |
| :----------------------------------------------------: | :--------------------------------------------------------: | :----------------------------------------------------------: |
|                          OLED                          |                         Fox light                          |                          Synthwave                           |
|      ![Candy theme](./docs/images/fox-candy.webp)      |       ![Dragon theme](./docs/images/fox-dragon.webp)       |         ![Retro theme](./docs/images/fox-retro.webp)         |
|                         Candy                          |                           Dragon                           |                            Retro                             |
|     ![Gaming theme](./docs/images/fox-gaming.webp)     |   ![Futuristic theme](./docs/images/fox-futuristic.webp)   |   ![Tokyo Night theme](./docs/images/fox-tokyo-night.webp)   |
|                         Gaming                         |                         Futuristic                         |                         Tokyo Night                          |
| ![Catppuccin theme](./docs/images/fox-catppuccin.webp) |        ![Paper theme](./docs/images/fox-paper.webp)        | ![High contrast theme](./docs/images/fox-high-contrast.webp) |
|                       Catppuccin                       |                           Paper                            |                        High contrast                         |

![The appearance page with looks, color schemes and themes](./docs/images/fox-themes.webp)

## Setup

|       ![First page of the setup](./docs/images/fox-setup.webp)       |    ![Setup page with three looks](./docs/images/fox-setup-look.webp)    |
| :------------------------------------------------------------------: | :---------------------------------------------------------------------: |
|                               Welcome                                |                              Choose a look                              |
| ![Setup page with color themes](./docs/images/fox-setup-colors.webp) | ![Setup page for a phone or tablet](./docs/images/fox-setup-phone.webp) |
|                            Choose colors                             |                     Follow your agents from a phone                     |

## What else is in Fox

- **Shared memory.** Agents save project notes with [FoxDB](https://github.com/ManavA/fox-db). The next agent can read them, also when it comes from a different company.
- **Fox skills.** Every agent gets the bundled [fox-dev](https://github.com/ManavA/fox-dev) skills for planning, tests, debugging and review. If you already use another skill pack, both stay, and you choose which one goes first.
- **Groups of agents.** Give one task to several agents, or let them race and keep the best result.
- **Computer control.** Agents can use Mac apps after you give macOS permission. A card in System Settings shows you what to drag.
- **Splits.** Put a terminal, changes, files, a web preview or live output beside a chat.
- **Import.** Bring in projects and chats from Codex, Claude Code, ChatGPT and Claude.

## Beta limits

- Updates are manual. This release is only for Apple silicon.
- Native resume and the return to a Fox chat depend on what the agent program saves.
- **Super agent mode gives agents every permission that you gave Fox, and they do not ask again.** It is off until you turn it on. Use it only with projects and web pages that you trust.

## Build from source

Install [Vite+](https://viteplus.dev/guide/), clone this repository, then run `vp i`. Use `vp run dev:desktop` to run Fox or `vp run build:desktop` to build it. See the [development runbook](./docs/operations/00_development.md) and [Mac packaging](./docs/operations/03_release.md#fox-for-mac).

## License and origin

Fox has the [MIT license](./LICENSE). It started as a fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. and is not an official T3 product. See the [notices](./NOTICE) and the [upstream trademark policy](./TRADEMARK.md).
