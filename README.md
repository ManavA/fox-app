<p align="center"><img src="./docs/images/fox-logo.png" alt="Fox logo" width="128" /></p>

# Fox

**Run Claude Code, Codex, DeepSeek, Grok, Muse Code, Gemini, Copilot, OpenCode and more side by side on your Mac.** Give each agent a branch, watch the tests in a terminal and try the result in a browser beside the chat. Agents can share a map of your code and remember decisions across chats.

[Install beta 2](#install-beta-2) · [Features](#features) · [Supported agents](#supported-agents) · [User guide](./docs/user/README.md) · [foxapp.us](https://foxapp.us)

![Illustration of a lead agent dividing Saturday pickup among four workers, running tests and opening the shop preview](./docs/images/scene-hero.gif)

**Using an agent to set up or learn Fox?** Send it to [FOR-AGENTS.md](./FOR-AGENTS.md).

## Contents

- **Work together** · [Groups](#agent-groups) · [Code graph and memory](#code-graph-and-memory) · [Ready and Map](#ready-and-map) · [Skills](#skills-from-idea-to-release) · [Terminals](#terminals-and-panes)
- **Try it out** · [Computer control](#computer-control) · [Preview](#preview) · [Data](#data-work) · [Learning](#recursive-learning-and-self-improvement) · [Race](#race)
- **Set up Fox** · [Phone](#phone) · [Looks](#looks) · [Companies](#fox-for-companies) · [Install](#install-beta-2) · [Agents](#supported-agents) · [Local models](#local-models)
- **Reference** · [Tokens](#how-fox-uses-tokens) · [Keys](#keys) · [Commands](#commands) · [Settings](#settings) · [Privacy](#privacy) · [Limits](#beta-limits)
- **Project** · [Architecture](#how-fox-is-built) · [Development](#development) · [FAQ](#questions-and-answers) · [Credits](#credits) · [Licence](#licence)

## Features

The scenes below illustrate how Fox works. The chess match, shopping trip, form, games and theme changes are recordings.

### Agent groups

Give one agent the lead. Each worker editing code gets a Git branch and a separate working copy, called a worktree. Open any worker’s chat to read its progress or change its task. A [group](./docs/user/subagents.md) can run 16 workers at once by default. You can set the limit from 1 to 64.

> Add Saturday pickup. Have Codex change the API and write tests. Ask Claude to update the order form and the guide. Show me the four diffs before merging.

![Illustration of Codex assigning the API, page, tests and guide to four Codex and Claude workers](./docs/images/scene-group.gif)

<details>
<summary>Watch two workers play chess</summary>

![Codex plays White and Claude plays Black as the workers trade jokes and Claude wins by checkmate](./docs/images/fox-demo-chess.gif)

_Recording at about three times normal speed. A script checks each move._

</details>

### Code graph and memory

[FoxDB](https://github.com/ManavA/fox-db) indexes the project on the machine running your agents. Ask who calls a function and which tests reach it. FoxDB gives file names and line numbers. It marks calls it can prove **certain**. Check the guesses in the code.

> Trace parseInvoice through billing and printing. Which tests would catch a rounding error?

![Illustration of the paths from parseInvoice to the billing and printing functions and their tests](./docs/images/scene-impact.gif)

The **memory** is a file on your computer. Agents save decisions with the reason and the date. Any agent in the same project can search it from a new chat. Notes that you replace stay in the history. Unfinished steps go on a handoff board.

> Why do we keep sessions in Postgres? Find the saved decision and check it against the code.

![Illustration of a decision that Codex saves on Monday, Claude finds on Thursday and Codex uses next month](./docs/images/scene-memory.gif)

### Ready and Map

**Map** shows which branches touch the same modules. **Ready** can flag a call to a function another branch renamed, even when Git can merge the files cleanly. Inspect the diff and run the tests too. Changes to markup can slip through.

> Check the reports branch against the API rename. Show me any calls that still use the old name.

![Illustration of Ready flagging an old call in reports after an API rename on another branch](./docs/images/scene-ready.gif)

### Skills from idea to release

[fox-dev](https://github.com/ManavA/fox-dev) comes with Fox. It gives your agents one way of working: agree on a spec, write a failing test, make the change, ask a fresh agent for a review and show the evidence. Each step can use the code graph and the memory. You can keep another skill pack and choose which one goes first.

> /fox-dev:shape Add CSV export to reports. Keep the column order accounting uses.

![Six fox-dev steps from shape to ship, with what FoxDB adds to each step, and four more skills](./docs/images/fox-info-skills.webp)

### Terminals and panes

Split a tab into up to four panes. Drag a pane to move it or drop it in the middle of another to swap them. Zoom in on a failure while the other programs keep running. Each [terminal](./docs/user/terminal.md) keeps up to 5,000 lines by default. Raise the limit to 50,000 in **Settings → Threads → Terminal history** before opening a new pane.

> Open a pane to the right and start the test watcher. Send me the first failure with the command that produced it.

![Illustration of a shell, a test run and Git sharing a tab before the test pane zooms in](./docs/images/scene-terminal.gif)

### Computer control

On macOS 14 or later, open **Settings → Computer control** and grant the requested permissions. Set the chat to **Full access**. When an app exposes its accessibility controls, Fox can read fields and press buttons directly. Move the pointer to pause or click **Stop**. [Setup guide](./docs/user/computer-control.md)

> Put the parts for a studio PC in the cart. Check that they fit the case, show me the total and stop before checkout.

![Illustration of an agent filling a form and adding computer parts to a cart without placing the order](./docs/images/scene-computer.gif)

<details>
<summary>Watch Fox shop for parts and fill a Mac form</summary>

![An agent finds eight PC parts in the built-in browser and stops at the Amazon cart](./docs/images/fox-demo-shopping.gif)

_Sped-up recording. The original shopping trip took about three minutes. The cart came to $2,026.86. The agent stayed signed out and bought nothing._

<img src="./docs/images/fox-demo-form.gif" alt="Fox fills ten fields, selects three options and a seat, then submits a sample trip request" width="480">

_Real-time recording in our sample Mac app. Filling the form took one second._

</details>

### Preview

Open the [browser](./docs/user/browser.md) beside the chat. Pick an element on the page and send it with your message so the agent knows which button you mean.

> Make this button easier to tap on a phone. Check the page at 390 pixels wide and again on desktop.

![Illustration of selecting the Visit us button on a greenhouse page and checking the larger button in Preview](./docs/images/scene-preview.gif)

### Data work

Open a spreadsheet or notebook beside the conversation. Ask for an interactive chart in chat, then check a few points against the original file.

> Chart the tomato harvest by day from harvest.csv. Highlight the busiest day and show the rows behind that bar.

![Illustration of a five-day harvest chart with Thursday selected at 42 kilograms](./docs/images/scene-data.gif)

### Recursive learning and self-improvement

Turn on learning in **Settings → Providers → Fox in your agents**. While your Mac is idle and plugged in, Fox can turn a failed check into a short rule for later chats that name the check.

**Beta 2 gives agents the rule before you review it.** Open **What Fox learned**. **Undo** stops the rule. **Forget** also removes its copy from FoxDB. Fox can disable a rule if the check fails more often with it.

> Run the web tests. If the command can’t find any tests, check which directory the project expects and try again there.

![Illustration of next beta’s approval step for a rule about running web tests from the app directory](./docs/images/scene-learn.gif)

_In the next beta, rules will wait for your approval. Fox will mark new rules **Not tested** and leave them out of roughly one in four matching chats to compare results._

### Race

Type `/race` to give up to four agents the same job on separate branches. Compare their tests and diffs, try each result and keep one.

> Build a game where a fox jumps through gaps. Use one key to jump. Include an autoplay mode so I can watch the games side by side.

![Three fox games playing side by side in the browser next to the race results](./docs/images/fox-demo-race.gif)

_Recording of the finished games playing themselves. In this race Codex finished in 2 minutes, Claude in 3 and DeepSeek in 7. All three passed the tests._

### Phone

Open a [pairing link](./docs/user/remote-access.md#pair-over-a-lan-or-private-network) in your phone browser over a LAN or private network. Keep the Mac awake. It runs the agent while you read, reply or start another task.

> Run the pickup tests and ask me before merging. Include the test count in your message.

![Illustration of a pickup change awaiting approval on the Mac and the reply arriving from a phone browser](./docs/images/scene-phone.gif)

### Looks

Pick Standard, Monospace or Terminal in **Settings → Appearance**. Choose a theme and [how much detail to show](./docs/user/appearance.md). Try the same request in each look.

> Summarize the last change in two lines. Include the command you ran to verify it.

![One chat shown in Fox, Tokyo Night, Synthwave, Paper and Hacker themes, ending in the Terminal look](./docs/images/fox-looks.gif)

_Recording, sped up._

### Fox for companies

Use a [managed policy](./docs/user/managed-policy.md) to set defaults, lock settings and limit providers, permissions or remote access. The server applies the policy to all connected clients. Keep secrets out of the policy file. Local users can read it.

> Draft a desktop-only policy for our Macs. Show me how to validate it and check which settings it locks. Leave the installed policy alone.

![Illustration of a desktop-only policy taking effect on three Macs](./docs/images/scene-policy.gif)

## Install beta 2

Fox 2.0.0 beta 2 is free. The signed, Apple-notarized download is 264 MB and requires an Apple silicon Mac with macOS 13 or later.

1. Download `Fox-2.0.0-beta.2-arm64.dmg` from [GitHub Releases](https://github.com/ManavA/fox-app/releases/tag/v2.0.0-beta.2).
2. If you’re updating, let agents and terminals finish, then quit Fox. Open the DMG and drag Fox to **Applications**. Replace the old copy. Your chats, settings and memory stay.
3. Open Fox. Setup finds installed agents. For Codex or Claude Code, choose **Set up** to install the CLI and sign in with your existing subscription. Neither requires an API key for this.
4. Click **Add project**, select a folder and start a chat. Try “Where does this app start, and how do I run its tests? Leave the files unchanged.”

[Release notes and SHA-256](./docs/releases/2.0.0-beta.2.md) · [Installation guide](./docs/user/install.md)

## Supported agents

Fox has built-in support for Claude Code, Codex, OpenCode, Google Antigravity (Gemini), Grok Build, GitHub Copilot, Muse Code, Kiro, Pi and fx. It also runs DeepSeek Harness and other agents that speak the [Agent Client Protocol](./docs/user/providers-acp.md). DeepSeek and OpenRouter models can run [inside Claude Code](./docs/user/providers-claude.md#openrouter-and-deepseek) too.

Mix them in one project. For example, let Codex lead a group with a DeepSeek worker on the tests and a Grok worker on the docs.

Choose providers on the machine running the agent in **Settings → Providers**. You can change model or provider mid-chat. Each provider has its own account requirements and charges.

<details>
<summary>Set up each agent</summary>

| Agent and guide                                                       | Setup and capabilities                                                                                                                         |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex](./docs/user/providers-codex.md)                               | Welcome **Set up** or `codex login`. Reasoning levels and image generation on supported models.                                                |
| [Claude Code](./docs/user/providers-claude.md)                        | Welcome **Set up** or `claude auth login`. MCP sign-in and Claude in Chrome.                                                                   |
| [OpenCode](./docs/user/providers-opencode.md)                         | Install the CLI and run `opencode auth login`. Local CLI or an external OpenCode server.                                                       |
| [Antigravity](./docs/user/providers-antigravity.md)                   | Welcome **Set up**, then sign in with Google. Gemini models over ACP with a separate Fox sign-in.                                              |
| [GitHub Copilot](./docs/user/providers-copilot.md)                    | Install the Copilot CLI and sign in through Fox. Account models and project agents from `.github/agents`.                                      |
| [Grok Build](./docs/user/providers-grok.md)                           | **Sign in** on Welcome or in Settings. Image attachments and mid-turn text steering.                                                           |
| [Kiro](./docs/user/providers-kiro.md)                                 | Install the CLI and run `kiro-cli login`. Reasoning on supported models. No Auto or Auto-accept edits.                                         |
| [Pi](./docs/user/providers-pi.md)                                     | Install Pi 0.84.3 or later with Node.js 22.19 or later, then run `pi` and use `/login`. Delegated child threads. Auto behaves like Supervised. |
| [Muse Code](./docs/user/providers-muse.md)                            | Install Muse Code and run `muse login`. Supervised, Auto review and Full access.                                                               |
| [fx](./docs/user/providers-fx.md)                                     | Install fx and run `fx login`. Multiple model backends, skills and MCP.                                                                        |
| [DeepSeek Harness and other ACP agents](./docs/user/providers-acp.md) | **Add provider → More agents**. ACP v2 preview where supported, with v1 fallback.                                                              |

</details>

## Local models

Connect Ollama or LM Studio as a [text generator](./docs/user/text-generation.md) for chat titles and commit messages. You can also use [dictation](./docs/user/voice-input.md) and have replies read aloud.

A local model can suggest edits to skills you’ve saved. If you enable testing, Codex can replay past work and keep a change only if the result improves. Most projects have too few suitable commits for this to work. Learning rules from failed checks requires no local model.

## How Fox uses tokens

A caller lookup can return a handful of file names and lines. An agent can read those sections instead of sending every matching file to its model. Fox can also read accessible controls without asking the model to inspect a screenshot at every step.

**In our tests with real agents, we haven’t seen a clear token saving yet.** The large savings in the [FoxDB comparison](https://github.com/ManavA/fox-db/blob/main/docs/benchmarks.md#versus-grepread-and-caller-recall-021) are estimates for single lookups compared with reading whole files. An agent may still open those files, run tests and read the output.

## Keys

In **Settings → Keybindings**, choose `Ctrl+B` or `Ctrl+Space` as the terminal prefix. It starts off. Press the prefix and pause for hints, or press it twice to send it through to the running program.

<details>
<summary>Keys to press after the terminal prefix</summary>

| Key                              | Action                           |
| -------------------------------- | -------------------------------- |
| `s` or `%`                       | Split right                      |
| `"`                              | Split down                       |
| Arrow keys or `h`, `j`, `k`, `l` | Focus the pane in that direction |
| `z`                              | Toggle pane zoom                 |
| `p` or `n`                       | Move to the previous or next tab |
| `1` through `9`                  | Jump to a tab                    |
| `?`                              | Show available keys              |

[All keybindings](./docs/user/keybindings.md)

</details>

## Commands

Run these in a Fox terminal in a **Full access** chat. The first command opens a second pane and saves its ID in a shell variable. Wait for Codex to show its prompt before sending the review.

```sh
reviewer=$(fox-app terminal open --split right --name Review -- codex)
```

```sh
fox-app terminal send "$reviewer" "Review the diff. Report regressions only." --enter
fox-app terminal wait "$reviewer" --for needs-you,done,failed,exit --timeout 10m
fox-app terminal read "$reviewer" --lines 40
```

Use `fox-app terminal list` to find existing panes, `fox-app swarm` to coordinate a group and `fox-app status` to check how devices can reach the host. See the [CLI reference](./docs/user/cli.md) and [examples for agents](./FOR-AGENTS.md).

## Settings

- **Providers** controls which agents are available. [fox-dev](https://github.com/ManavA/fox-dev) gives them a shared process for planning, testing, review and verification. Start with `/fox-dev:shape` in Claude Code or `$fox-dev:shape` in Codex.
- **General → When you quit Fox → Keep working** leaves the [background service](./docs/user/background-service.md) running so agents and terminals can continue.
- **Labs → Workflows** enables [workflows](./docs/user/workflows.md) with steps and approvals. For one recurring prompt, use a scheduled task.
- [Project settings](./docs/user/project-settings.md) let you override defaults for one project.

## Privacy

Fox stores app data and the FoxDB index on the host. Hosted agents send prompts and project context to their model providers. Connecting a local model for titles leaves your coding agent’s provider unchanged.

Fox ships without a product telemetry collector. Usage events, automatic error reports and feedback stay local unless an administrator configures a collector and the [telemetry settings](./docs/user/telemetry.md) allow sending.

Choose [Supervised](./docs/user/permission-modes.md) to review commands and file changes. **[Super agent mode](./docs/user/super-agent-mode.md) gives agents every permission you gave Fox and approves requests without asking again.** It starts off. Use it only with projects and pages you trust.

## Beta limits

- Updates are manual. Computer control stops when you quit the window, even if agents keep working.
- Session resume and handoff depend on what each agent saves. Some imported chats can continue without showing their history.
- Phone pairing hasn’t been tested on a physical phone in beta 2. The mobile view shows one terminal at a time and doesn’t accept pasted files in a terminal.
- Approval before using learned rules, one list for answering agents across Macs and keeping terminals alive across a Fox restart are planned for the next beta. A native iPhone app is planned for later.

## How Fox is built

The Mac app bundles a Node.js server. The desktop and browser clients connect to it over WebSocket. The server runs agents and tools on the project host. A paired phone can disconnect without interrupting a job.

```text
 Mac app          Phone browser
    |                   |
    +---------+---------+
              |
       Fox server on host
              |
              ├── Agent CLI
              │     └── Model provider
              ├── Git and worktrees
              ├── FoxDB graph and memory
              ├── Terminals and preview
              └── Mac controls
```

## Development

Install [Vite+](https://viteplus.dev/guide/) for the project’s pinned Node.js version. Clone the [Fox repository](https://github.com/ManavA/fox-app) and start the desktop app.

```sh
git clone https://github.com/ManavA/fox-app.git
cd fox-app
vp i
vp run dev:desktop
```

Use `vp run build:desktop` to build it. See the [development runbook](./docs/operations/00_development.md) and [Mac packaging guide](./docs/operations/03_release.md#fox-for-mac).

## Questions and answers

**How do I find an agent waiting for me?** Open **Needs you** in the sidebar. The menu bar counts waiting agents even while you use another app.

**Can I use Fox tools from another agent?** Yes. [Connect over MCP](./docs/user/outside-agents.md) or use the CLI. FoxDB and fox-dev also work independently. FoxDB runs on macOS and Linux.

**What happens if I quit during computer control?** Fox stops everything unless you already chose **Keep working**. Even then, agents lose computer control until you reopen Fox.

**Where do I report a problem?** Check [diagnostics](./docs/user/diagnostics.md) and [search or open an issue](https://github.com/ManavA/fox-app/issues). Remove private project details before posting.

## Credits

Fox began as a fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. T3 Code supplies the multi-provider chat, Git worktrees and review tools, built-in browser, interactive replies, remote access, scheduled tasks and workflows. Fox is an independent project.

## Licence

Fox is open source under the [MIT licence](./LICENSE). See the [notices](./NOTICE) and [upstream trademark policy](./TRADEMARK.md).
