<p align="center"><img src="./docs/images/fox-logo.png" alt="Fox logo" width="128" /></p>

# Fox

Fox is a Mac app for running coding agents, terminals, and previews in one workspace. Run Claude Code, Codex, and OpenCode with their own sign-in and settings. Ask different agents to work together, give them separate Git worktrees, and let them share a code map, project decisions, and skills.

![Native Codex in Fox gives two workers separate Git worktrees, merges the pickup changes and checks the tests.](./docs/images/fox-group.gif)

_Native Codex in Fox gives two workers separate Git worktrees, merges the pickup changes and checks the tests. Sped up._

[Features](#features) · [Start in five minutes](#start-in-five-minutes) · [Supported agents](#supported-agents) · [Beta limits](#beta-limits) · [Guides](#guides)

**Using an agent to set up or learn Fox?** Send it to [FOR-AGENTS.md](./FOR-AGENTS.md).

## Features

### Run different agents together

Give a lead agent a task it can split up. Claude and Codex workers can run in the same group, with a Git branch and worktree for each worker editing code. Open a worker's chat to read its progress or redirect it. The default is 16 concurrent workers, configurable from 1 to 64.

Start a group from chat or use [`fox-app swarm`](./docs/user/subagents.md#agent-groups) from a terminal. Use **Map** to see what each branch touches and **Ready** to check for conflicts before merging. Give up to four agents the same task, compare their test results, and choose one. You can also change the agent or model mid-chat to hand off work.

> Start a group. Have Codex trace how the settings API saves changes and Claude check which tests cover that path. Keep both workers read-only and report what each found.

### Compare two solutions

Use a race when you want alternatives. Give each agent the same task and the same test command. Compare the results and the diffs before keeping one. A group works better when you need pieces of several answers.

> Have two workers write a six-word label for basil. Give each its own branch. Compare the labels, check the word counts and keep one.

![Two Sol workers compete in native Codex. The lead compares the labels and keeps one commit.](./docs/images/fox-race.gif)

_Two Sol workers compete in native Codex. The lead compares the labels and keeps one commit. Sped up._

### Keep agents and terminals in one workspace

Open the native Codex, Claude Code, or OpenCode terminal program beside Fox chat. Split a tab into up to four panes, drag panes to move or swap them, and zoom a pane while the others keep running. Search up to 50,000 lines per terminal, navigate by command marks, or send a command and its output to chat. Undo a tab close within 10 seconds.

The sidebar sorts agents into **Needs you**, **Done**, **Working**, and **Idle**. It shows the latest line from each working agent. The menu bar counts agents that need you, and you can set separate alerts for questions, completions, and failures.

With **Keep working** selected, the background service keeps agents and terminals going when you quit the window. On restart, Fox restores the layout and resumes sessions the agent programs saved. Keeping terminals alive across a restart is planned for the next beta.

> Open a pane to the right, run the test watcher there, and tell me when the first run finishes.

![Native Codex, a test watcher and Git share one tab. Drag to swap panes and use the prefix key followed by Z to zoom.](./docs/images/fox-panes.gif)

_Native Codex, a test watcher and Git share one tab. Drag to swap panes and use the prefix key followed by Z to zoom. Sped up._

An agent with **Full access** can open, send to, read, and wait on a terminal. Scripts can use the same commands:

```sh
reviewer=$(fox-app terminal open --split right --name Review -- codex)
fox-app terminal send "$reviewer" "Review the current diff. List only real bugs." --enter
fox-app terminal wait "$reviewer" --for needs-you,done,failed --timeout 10m
fox-app terminal read "$reviewer" --lines 40
```

Wait for the program to show its prompt before sending input. See the [terminal CLI guide](./docs/user/cli.md#terminal-commands).

You can also drop a file into a terminal to insert its path, paste a picture, or use the message box to send a multi-line prompt as one block. The quick terminal opens over other apps. See the [terminal guide](./docs/user/terminal.md) for search, history and command marks.

### Find the tab that needs you

Click **Needs you** to find a blocked task. Check what the agent wants to run and where it will run before approving. Right-click a tab to rename it, mute it or mark it unread. Search by project or program when several tabs have similar names.

> Start the test watcher. If a test fails, ask me before changing its expected output.

![The gnome has an alibi. Rename the test watcher so you can find it later.](./docs/images/fox-funny.gif)

_The gnome has an alibi. Rename the test watcher so you can find it later. Sped up._

### Check work in the browser and on your Mac

Fox's built-in browser lets you and the agent use the same page. Open a preview beside chat, select an element to send it to the agent, or check the page at phone width. The side panel also opens diffs, files, notebooks, spreadsheets, PDFs, and Word or PowerPoint documents. Agents can put a filterable chart or an interactive HTML answer in chat.

Computer control requires macOS 14 or later. Go to **Settings → Computer control** and grant the requested macOS permissions. Where the app exposes accessibility controls, Fox can read and operate them directly. The pointer stays available to you. Use **Stop** or move the pointer to interrupt.

> Open the local preview at phone width. Use test data to go through checkout, stop before submitting, and tell me which steps break.

![A website open beside the chat that built it](./docs/images/fox-preview.webp)

On the Mac, setup opens the relevant System Settings pane. Drag the Fox icon from the setup card into the list. macOS may ask you to authenticate before it enables access.

![Illustration of dragging the Fox icon into System Settings](./docs/images/fox-demo-permission.gif)

### Explore a spreadsheet or CSV

Open a file beside chat and ask a question about the data. Give the agent a way to check its answer. For example, compare the values on the chart with the original CSV before sharing the page.

> Read harvest.csv and build a weekly bar chart with a filter for each crop. Keep the scale fixed when I switch crops and label every bar.

![Codex built a page from four weeks of harvest data. Switch between basil, mint and sage in Fox Preview.](./docs/images/fox-data.gif)

_Codex built a page from four weeks of harvest data. Switch between basil, mint and sage in Fox Preview. Sped up._

### Find code and carry decisions across chats

[FoxDB](https://github.com/ManavA/fox-db) keeps an index of your project on the host. Agents can look up callers, tests, and the likely impact of a change and jump to the relevant files and lines. FoxDB labels calls it can prove **certain** and marks inferred results so agents know where to verify.

A scripted comparison showed large savings against reading whole files, but our earlier tests with real agents showed no clear saving, and new tests are running. See the [code lookup benchmarks](https://github.com/ManavA/fox-db/blob/main/docs/benchmarks.md#versus-grepread-and-caller-recall-021).

> What breaks if I change parseInvoice? Find the callers with FoxDB, trim whitespace from crop names and run the tests.

![FoxDB finds two callers. The receipt changes, the total stays the same and the regression test passes.](./docs/images/fox-impact.gif)

_FoxDB finds two callers. The receipt changes, the total stays the same and the regression test passes. Sped up._

### Save a decision for the next chat

Agents can also save decisions with their reasons and leave unfinished work on a handoff board. A later agent can pick it up in a new chat, even if it uses a different provider. Fox includes FoxDB. You can also run FoxDB on its own on macOS or Linux.

Try this pair of prompts in separate chats in the same project.

> Save a decision in FoxDB. Store prices in integer cents to avoid rounding errors on receipts.

> Look up the pricing decision in FoxDB. Why did we choose this representation?

![A new Codex chat retrieves the reason the shop stores prices in cents.](./docs/images/fox-memory.gif)

_A new Codex chat retrieves the reason the shop stores prices in cents. Sped up._

### Check branches before merging

Open **Map** to see which branches touch the same modules. Open **Ready** and expand the findings under **Other work**. Check the named functions on both branches. Run the related tests and inspect the Git diff too. A clean code check can miss changes to markup.

> Compare the pickup times on both branches. Show me the conflict in the receipt and the shop page before merging anything.

![Ready flags conflicting pickup times in two other checkouts.](./docs/images/fox-ready.gif)

_Ready flags conflicting pickup times in two other checkouts. Sped up._

### Use skills from idea to pull request

[fox-dev](https://github.com/ManavA/fox-dev) gives agents steps for shaping, planning, building, debugging, reviewing, verifying, and shipping work. The skills use FoxDB for code context and ask for evidence before calling a change done. Start an idea with `/fox-dev:shape` in Claude Code or `$fox-dev:shape` in Codex. You can keep your existing skills and choose which pack takes precedence. Save a workflow that went well as a skill to use it again.

> Use fox-dev to shape a CSV export for this project. Ask me about the output format and write acceptance criteria before changing files.

![Illustration of the fox-dev workflow and the code context each step uses](./docs/images/fox-info-skills.webp)

### Recursive learning and self-improvement

In beta 2, Fox can turn a failed check into a short rule for future chats that name the check. Enable it in **Settings → Providers → Fox in your agents**. Fox learns while the Mac is idle and plugged in. Open **What Fox learned** to see the rules. **Undo** stops a rule, and **Forget** also removes its copy from FoxDB. If the check fails more often with a rule, Fox can turn it off.

An optional local model can suggest changes to skills you saved. With testing enabled, Codex can try changes against suitable past work. Most projects have too few suitable commits for this and keep their existing skill.

In the next beta, suggested rules wait for your approval before agents receive them. Fox labels new rules **Not tested** and leaves a rule out of roughly one in four matching chats to compare results. **Undo** will also remove its copy from FoxDB.

The next beta also shows the old and proposed skill text before you accept a change. If you allow testing, Codex can replay past work or try deliberately introduced faults in tested code. These checks use your subscription, up to 40 runs a week. The [beta 2 release notes](./docs/releases/2.0.0-beta.2.md) describe what ships now.

> Run the project checks. If one fails, fix the first reported error and rerun that check before the full suite.

### Use local models for small jobs

Connect Ollama or LM Studio for tasks such as naming chats and drafting commit messages. A local model can also suggest edits to saved skills. Fox supports dictation and spoken replies. See [text generation](./docs/user/text-generation.md) and [voice input](./docs/user/voice-input.md).

> Draft a commit message from this diff. Name the behavior that changed and the test that covers it.

![Illustration of local model tasks and a small model benchmark](./docs/images/fox-info-local.webp)

### Choose a look for the workspace

Open **Settings → Appearance**. Pick a color theme and try Standard, Monospace or Terminal. Use chat details to inspect the commands behind a short answer.

> Summarize the last change in two lines and show the command that verified it.

![The same chat in Fox, Tokyo Night, Synthwave, Paper and Hacker. The last view uses the Terminal look.](./docs/images/fox-looks.gif)

_The same chat in Fox, Tokyo Night, Synthwave, Paper and Hacker. The last view uses the Terminal look. Sped up._

### Continue from another device

Pair a phone browser over a [LAN or private network](./docs/user/remote-access.md#pair-over-a-lan-or-private-network). Keep the Mac awake and use the browser to read an answer, reply, or start the next task. You can also pair other machines and start work on their environments. Answering agents across Macs from one list is planned for the next beta. A native iPhone app is planned for later.

> Run the tests, then ask me which failing case to investigate first.

![Illustration of the same real Fox chat at desktop and phone widths.](./docs/images/fox-phone.gif)

_Illustration of the same real Fox chat at desktop and phone widths. Sped up._

### Schedule a recurring check

Use a scheduled task for one prompt on a timer. For a sequence of steps with approvals, enable **Settings → Labs → Workflows** and follow the [workflow guide](./docs/user/workflows.md). Start with a read-only task and check the first result before letting it run unattended.

> Every Monday morning, summarize the failing checks on open pull requests. Group them by failing test and leave the branches untouched.

## Start in five minutes

### Requirements and download

Fox 2.0.0 beta 2 is free. The Mac app requires Apple silicon and macOS 13 or later. Computer control requires macOS 14 or later.

1. Download `Fox-2.0.0-beta.2-arm64.dmg` from [GitHub Releases](https://github.com/ManavA/fox-app/releases). The app is signed and notarized by Apple.
2. Open the DMG, drag Fox into **Applications**, and open Fox.
3. Follow setup. Fox detects installed agents and lets you choose the interface appearance. For Codex or Claude Code, **Set up** can install the CLI and open its sign-in. Both support their own subscriptions without an API key.
4. Click **Add project**, choose a folder, and start a chat with an agent.

> Give me a short tour of this project. Identify the entry point and tell me how to run the tests. Leave the files as they are.

If you're updating, let active work finish before replacing Fox. See the [beta 2 release notes](./docs/releases/2.0.0-beta.2.md) and the [installation guide](./docs/user/install.md).

### Where a request goes

```mermaid
flowchart LR
    A["You send a request in Fox"] --> B["Selected agent runs on the project host"]
    B <--> C["Agent's model provider"]
    B --> D["Available Fox tools"]
    D --> E["Code index, memory, or skills"]
    D --> F["Terminal, preview, or computer control"]
    B --> G["Progress and results appear in Fox"]
```

Tool access depends on the provider, the chat's permission mode, and the permissions you grant.

## Supported agents

Enable providers on the machine that runs the agent in **Settings → Providers**. The provider guides cover sign-in, models, and other configuration.

| Agent | Setup | What works | Guide |
| --- | --- | --- | --- |
| Codex | Welcome **Set up** or `codex login` | Reasoning levels and image generation on supported models | [Codex](./docs/user/providers-codex.md) |
| Claude Code | Welcome **Set up** or `claude auth login` | MCP sign-in and Claude in Chrome | [Claude Code](./docs/user/providers-claude.md) |
| OpenCode | Install the CLI and run `opencode auth login` | Local CLI or an external OpenCode server | [OpenCode](./docs/user/providers-opencode.md) |
| Antigravity | Welcome **Set up**, then sign in with Google | Gemini models over ACP with a separate Fox sign-in | [Antigravity](./docs/user/providers-antigravity.md) |
| GitHub Copilot | Install the Copilot CLI and sign in through Fox | Account models and project agents from `.github/agents` | [Copilot](./docs/user/providers-copilot.md) |
| Grok Build | **Sign in** on Welcome or in Settings | Image attachments and mid-turn text steering | [Grok Build](./docs/user/providers-grok.md) |
| Kiro | Install the CLI and run `kiro-cli login` | Reasoning on supported models. No Auto or Auto-accept edits | [Kiro](./docs/user/providers-kiro.md) |
| Pi | Install Pi 0.84.3 or later with Node.js 22.19 or later, then run `pi` and use `/login` | Delegated child threads. Auto behaves like Supervised | [Pi](./docs/user/providers-pi.md) |
| Muse Code | Install Muse Code and run `muse login` | Supervised, Auto review and Full access | [Muse Code](./docs/user/providers-muse.md) |
| fx | Install fx and run `fx login` | Multiple model backends, skills and MCP | [fx](./docs/user/providers-fx.md) |
| DeepSeek Harness and other ACP agents | **Add provider → More agents** | ACP v2 preview where supported, with v1 fallback | [ACP providers](./docs/user/providers-acp.md) |

## Privacy and permissions

Fox keeps local app data and the FoxDB index on the host. Hosted agents can send prompts and project context to their model providers as they work. Fox has no bundled product telemetry collector. Usage events, automatic error reports, and feedback stay local unless a host administrator configures a collector and the telemetry settings allow it. See [product usage data](./docs/user/telemetry.md).

Choose the access each chat gets in [permission modes](./docs/user/permission-modes.md). Computer control requires macOS permissions. Manage those in **Settings → Computer control**.

## Beta limits

- The Mac app is Apple silicon only. Updates are manual.
- Computer control is unavailable while agents run in the background after you quit Fox.
- Native resume and handoffs back to Fox chat depend on what each agent program saves. Imported chats can resume a session without loading its previous messages.
- Phone pairing was untested on a real phone for beta 2. Mobile shows one terminal at a time and does not accept pasted files in the terminal.
- In beta 2, agents can receive an enabled learning rule before you review it. To remove its saved copy from FoxDB, use **Forget**.
- **Super agent mode gives agents every permission you gave Fox and accepts their requests without asking again.** It starts off. Use it only with projects and webpages you trust. See [Super agent mode](./docs/user/super-agent-mode.md).

## Shortcuts

Set a terminal prefix of `Ctrl+B` or `Ctrl+Space` in **Settings → Keybindings**. The prefix starts off. In a terminal, press the prefix and then one of these keys.

| Key | Action |
| --- | --- |
| `s` or `%` | Split right |
| `"` | Split down |
| Arrow keys or `h`, `j`, `k`, `l` | Focus the pane in that direction |
| `z` | Toggle pane zoom |
| `p` or `n` | Move to the previous or next tab |
| `1` through `9` | Jump to a tab |
| `?` | Show available keys |

Pause after pressing the prefix to see hints. Press it twice to pass it through to the terminal program. See the [full keybindings guide](./docs/user/keybindings.md).

## FAQ

**Do I need another subscription?** Fox is free in beta. Codex and Claude Code use your existing subscriptions when you sign in through their CLIs. Other providers have their own account and billing setup.

**Will my agents stop when I quit?** Choose **Keep working** when prompted or in **Settings → General → When you quit Fox**. If computer control is active, Fox stops everything unless you have already selected **Keep working**. See the [background service guide](./docs/user/background-service.md).

**Can I use Fox tools outside Fox chat?** Yes. Connect an agent [over MCP](./docs/user/outside-agents.md), or use the [`fox-app` command](./docs/user/cli.md). FoxDB and fox-dev can also be installed separately.

**Can I change the way Fox looks?** Choose the normal, monospace, or terminal look. You can also choose how much agent output and thinking to show. See the [appearance guide](./docs/user/appearance.md).

**Where do I report a problem?** Check the [diagnostics guide](./docs/user/diagnostics.md) and search or open a [GitHub issue](https://github.com/ManavA/fox-app/issues).

## Guides

- [User guide](./docs/user/README.md) and [agent setup and usage](./FOR-AGENTS.md)
- [Agent groups](./docs/user/subagents.md), [terminals](./docs/user/terminal.md), and [command-line reference](./docs/user/cli.md)
- [Browser](./docs/user/browser.md), [computer control](./docs/user/computer-control.md), and [remote access](./docs/user/remote-access.md)
- [Workflows and scheduled tasks](./docs/user/workflows.md), [FoxDB](https://github.com/ManavA/fox-db), and [fox-dev](https://github.com/ManavA/fox-dev)

## Build from source

Install [Vite+](https://viteplus.dev/guide/), clone this repository, and run `vp i`. Use `vp run dev:desktop` to run Fox or `vp run build:desktop` to build it. See the [development runbook](./docs/operations/00_development.md) and [Mac packaging guide](./docs/operations/03_release.md#fox-for-mac).

## What comes from T3 Code

Fox builds on [T3 Code](https://github.com/pingdotgg/t3code), which provides these parts:

- **Many agents in one app.** Run Codex, Claude Code, OpenCode, Antigravity, Copilot, Grok, Kiro, Pi, and other agents. Change models or providers mid-chat.
- **Parallel work with Git.** Give chats their own worktrees and handle diffs, commits, and pull requests in the app.
- **A built-in browser.** Use the same browser as the agent, annotate pages, and record.
- **Interactive answers.** Open HTML pages, diagrams, and MCP apps in chat.
- **Remote work.** Connect to remote computers and use the web interface.
- **Automation.** Run scheduled tasks and workflows.

## License and origin

Fox is open source under the [MIT license](./LICENSE). It started as a fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. Fox is not an official T3 product. See the [notices](./NOTICE) and the [upstream trademark policy](./TRADEMARK.md).
