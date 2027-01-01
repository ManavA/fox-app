# Fox for agents

Use this guide when someone asks you to explain Fox, help set it up, or choose the right workflow. The [README](./README.md) has a quick start, the provider list, and the beta limits. If you're editing Fox itself, follow [AGENTS.md](./AGENTS.md). The product site is [foxapp.us](https://foxapp.us).

## What Fox does

Fox is a multi-agent multiplexer and swarm coordinator for the Mac. It never routes chats to models or providers: the person or the lead agent chooses. It runs Codex, Claude Code, OpenCode, Google Antigravity (Gemini), Grok Build, GitHub Copilot, Muse Code, Kiro, Pi, fx, DeepSeek Harness, and other ACP agents alongside terminals and previews. Agents can work in parallel in separate Git worktrees, share a local code index and memory, and use the browser or desktop apps with permission. Fox is free, open source under MIT, and in beta.

| Part                                         | What it is                                                                                  | Works without the app         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------- |
| Fox                                          | The app and its `fox-app` command                                                           |                               |
| [fox-db](https://github.com/ManavA/fox-db)   | A local index of the code, plus memory and handoffs, as `fox_*` tools and the `fox` command | Yes, on macOS and Linux       |
| [fox-dev](https://github.com/ManavA/fox-dev) | Skills for planning, building with tests, debugging, review and shipping                    | Yes, in Claude Code and Codex |

The app brings fox-db and fox-dev with it. Install them separately only for agents outside Fox.

## Find out where you are

- If your tool list includes `t3_*` tools, you may be in a Fox chat or connected to Fox over MCP.
- On the user's Mac, run `fox-app --version` to check the CLI version and `fox-app status` to see service setup and remote access settings. The status command reports configuration without testing connections. If the command is missing from PATH, try `~/.fox/bin/fox-app`.
- In a remote shell, confirm which Mac runs Fox before using host commands.

Tool access depends on the agent, the chat's permission mode, and Fox settings. Check which tools your chat exposes.

## Set it up with the person

The Mac app needs Apple silicon and macOS 13 or later. Computer control needs macOS 14. On Linux x64, use the [AppImage or the Debian package](./README.md#linux) in place of steps 1 and 2.

1. Get [Fox-2.0.0-beta.7-arm64.dmg](https://github.com/ManavA/fox-app/releases/download/v2.0.0-beta.7/Fox-2.0.0-beta.7-arm64.dmg). Ask before downloading it.
2. The person drags Fox to **Applications** and opens it.
3. The setup finds the installed agents. If Claude Code or Codex is missing, **Set up** installs it and opens its own sign-in. Both work with a subscription and need no API key. Without an account, **Set up** can install OpenCode with its free models. Some of them may learn from what is sent, so keep private code out.
4. Add a project: **Add project** in the app, or `fox-app project add <path>`.
5. For computer control, open **Settings → Computer control**. A card opens the right page in System Settings, and the person drags the Fox icon into the list.

Leave these to the person: passwords, sign-ins, API keys, macOS permission questions, and **Super agent mode**. That mode gives agents every permission that Fox has, in every chat, and Fox accepts their requests without asking. If the person wants it, explain [what it allows](./docs/user/super-agent-mode.md). They turn it on themselves, at the top of **Settings**. Do not suggest it to fix a problem.

For fox-db alone, follow its [AGENTS-SETUP.md](https://github.com/ManavA/fox-db/blob/main/AGENTS-SETUP.md). For fox-dev alone, follow its [README](https://github.com/ManavA/fox-dev#install-both).

## What you can do in a Fox chat

<details>
<summary>Choose a tool for a task</summary>

| Task                                    | Tool and usage                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Several tasks at once                   | `t3_swarm` Each worker gets its own worktree and branch. End your turn after `start`; results and questions wake you.               |
| One task for another agent or model     | `delegate_task`                                                                                                                     |
| Who calls this, what breaks             | `fox_graph` `rel=callers` or `rel=impact`. Run `fox check` after you change a signature.                                            |
| Find or read code and docs              | `fox_find`, `fox_read` Search with grep for literal strings.                                                                        |
| Remember a decision                     | `fox_memory op=note` Add the reason. Every other agent can find it later.                                                           |
| What did we decide                      | `fox_memory op=recall` Try it before you ask the person again.                                                                      |
| Leave work for the next agent           | `fox_memory op=packet` The next agent takes it with `op=pickup`.                                                                    |
| Use an app on the computer              | `computer_apps`, `computer_look`, `computer_act` Needs Full access and computer control. The person can press **Stop** at any time. |
| Check a website                         | `preview_open`, `preview_snapshot`, `preview_act` The person sees the same page beside the chat.                                    |
| Show a chart, a diagram or a small tool | `html_preview`, then `html_render` The person can use it in the chat.                                                               |
| Run a server, watch its output          | `t3_terminal_open`, `t3_terminal_read`, `t3_terminal_wait` Needs Full access. The person sees the same terminal.                    |
| Do it every morning                     | `schedule_task`                                                                                                                     |
| Get a key or a password                 | `request_secret` The person types it into Fox. Never ask for it in the chat.                                                        |

The </details>

fox-dev skills cover the usual steps: `shape`, `plan`, `build`, `debug`, `review`, `verify` and `ship`. Claude Code calls them as `/fox-dev:build`, Codex as `$fox-dev:build`.

## Commands for the Fox host

Run these on the computer running Fox. Use `--help` on a subcommand to see its flags.

List chats in the current project, or start a chat and wait for its reply. With `--wait`, exit code 1 means the run failed and exit code 2 means the agent needs an answer.

```sh
fox-app thread list --json
fox-app thread start --wait . "Find out why the tests are slow"
```

Set `thread_id` to a chat ID from the list. Use it to inspect the chat or send a follow-up.

```sh
fox-app thread show "$thread_id" --messages 5
fox-app thread send --wait "$thread_id" "Which test should we inspect first?"
```

Start a group whose results go to that chat. By default each worker gets its own Git worktree. The CLI assigns providers in the order you list them. Agents use the user's subscriptions, so tell the user before starting a large group.

```sh
fox-app swarm start --thread "$thread_id" --provider claudeAgent,codex "Find slow tests" "Check the setup docs"
fox-app swarm list --thread "$thread_id"
```

Set `group_id` and `worker_id` from the group output, then wait for workers to finish or ask for input, or read one worker's output.

```sh
fox-app swarm wait "$group_id"
fox-app swarm read "$worker_id"
```

From a Fox terminal in a **Full access** chat, find the active IDs or open Codex in a pane beside you.

```sh
fox-app terminal whoami --json
fox-app terminal list
worker=$(fox-app terminal open --split right --name Review -- codex)
```

Wait for Codex to show its input prompt, then send the task. Terminal waits return when one of the comma-separated conditions matches.

```sh
fox-app terminal send "$worker" "Review the current diff." --enter
fox-app terminal wait "$worker" --for needs-you,done,failed,exit --timeout 10m
fox-app terminal read "$worker" --lines 30
```

Use `--thread "$thread_id"` to target a chat's terminal from an ordinary shell. See the [CLI reference](./docs/user/cli.md#terminal-commands). To give an agent the `t3_*` tools outside Fox, [connect it over MCP](./docs/user/outside-agents.md).

## Inspect code with FoxDB

Run from an indexed project. Replace the search term and symbol below with ones from that project.

```sh
fox find "session timeout"
fox code parseSession --rel callers
fox code parseSession --rel impact
fox check
```

FoxDB marks calls it can prove as **certain**. Inspect the source around results FoxDB marks as guesses. Run `fox check` after changing an API or renaming or removing a definition. Use `fox check --base main` to compare against an existing branch called `main`.

Use the graph to find relevant lines and read the surrounding code as needed. The large estimated token savings compare a single lookup with reading whole files. Our tests with real agents have yet to show a clear saving. See the [code lookup benchmarks](https://github.com/ManavA/fox-db/blob/main/docs/benchmarks.md#versus-grepread-and-caller-recall-021).

## Suggest a first task

Offer one of these that fits the person's project:

- "Start a group: one Codex agent finds slow tests, one Claude agent checks the docs. Change no files."
- "Who calls this function, and what breaks if I change it?"
- "Remember that we chose SQLite because the app must work offline." Then ask another agent about it in a new chat.
- "Open the site in the preview and check it at phone width."
- "Turn this CSV into a chart that I can filter."

## Answer common questions

- **Does my code leave the computer?** Fox keeps its data on the host. If you permit it, paired computers can exchange code and tasks for workers and sync the FoxDB notes of selected projects. The agent still sends what it reads to its own model provider. Fox reports no usage data unless someone sets up a collector. [More](./docs/user/telemetry.md)
- **Do agents stop when I quit Fox?** Fox asks at the first quit whether to keep working or stop everything. The first switch to the background service can interrupt terminal commands. Change the choice in **Settings → General → When you quit Fox**. Computer control needs the app open. [More](./docs/user/background-service.md)
- **Why does an agent ask for each command, or never ask?** See [permission modes](./docs/user/permission-modes.md).
- **Can I keep my other skill pack?** Yes. [Choose which one goes first](./docs/user/tools.md#fox-in-your-agents).
- **Can I use local models?** Yes, for chat titles, commit messages and pull request text through Ollama or LM Studio, and for speech.
- **How do I update?** Beta 6 updates itself under **Settings → About**. From an older beta, let agents and terminals finish, quit Fox, and replace the app in **Applications** using the beta 7 DMG. Fox keeps chats, settings, and memory. Beta 6 cannot open data that beta 7 has used: see [going back](./docs/releases/2.0.0-beta.7.md#going-back-to-beta-6).

## New in beta 8

- Choose **New folder** from the project picker when adding a project, starting a chat, setting up a Bot, or making a scheduled task.
- Shell commands use theme colours. Long command output can fold, file links open from the output, and Files and Changes show diagnostics.
- Chat progress shows checklists, waiting messages, and workers. Fox shows the next step while a workflow follows its planned order. Editing a queued message keeps its attachments with its chat.
- In **Settings → Sharing & access**, use **Let another agent control Fox** to connect an outside agent. Check active work with `t3_control_overview`, `fox-app thread overview` on the host, or **Open dashboard** in Settings. Starting, messaging, or stopping chats requires the right access. [Outside agents](./docs/user/outside-agents.md)
- A supported host can use the hosted relay without an invite word after the person turns on **Connect from anywhere**. [Remote access](./docs/user/remote-access.md)
- The person can start agent setup from Welcome, a chat's setup notice, or **Settings → Agents & accounts**. Check **Program in use** and the account or key choices. Fox shows a reason and a next step for actions it can't handle. [Agent setup](./docs/user/install.md#providers)
- New chats start with **Full access** unless a different default or an administrator limit applies. Saved modes still apply. Bots and Commander start with **Supervised**. Check the chat's mode and what the agent supports before relying on a tool. [Permission modes](./docs/user/permission-modes.md)

[Beta 8 release notes](./docs/releases/2.0.0-beta.8.md)

## Check the installed version

Use `fox-app --version`. For beta 7, see the [release notes](./docs/releases/2.0.0-beta.7.md) and the [README beta limits](./README.md#beta-limits). The beta DMG requires Apple silicon and macOS 13 or later. Computer control needs macOS 14 or later.

- **Restarts and updates.** Fox downloads updates in the background and installs them while the person is away, at quit, or after at most 24 hours with a ten-minute countdown. It never ends a running turn. After a day, open terminals and dev servers no longer hold it back. **Settings → Maintenance → Continue chats after restarts** resumes supported chats. **Keep terminals running when Fox restarts** is off by default and applies to new shells. Other terminals reopen with scrollback, and agent tabs can resume if their program saved the conversation. Computer control stops when the person quits Fox.
- **Paired computers.** Pair only computers the person owns. A swarm can use both once the person allows workers and **My work may go there**. Fox compares the share of worker slots in use, then free memory. The computers need the same Git repository. With permission from the paired computer, the person can answer a worker from the computer that started it. Turn on FoxDB memory sync for the chosen projects on both computers. Supported hosts can turn on off-network access through the encrypted relay at `relay.foxapp.us` without an invite word.
- **Recursive learning.** A suggested rule waits for **Use it** in **Settings → Learning**. Fox shows later check results with and without the approved rule. **Undo** removes the rule and its FoxDB copy. `fox-app learning try` tests a rule with Codex without enabling it. A local model can suggest edits to saved skills. If skill testing is on, Fox shows what changed and what the trials measured on past work or faults it added. **Undo** restores the previous skill. Skill tests need enough suitable project tasks and tests that run offline.
- **Setup and terminals.** Setup walks through connecting an agent and opening a project. Less common settings are under **Advanced**. Saved skills appear in the project’s skill list. Fox uses readable colours in light terminals and reports them to Codex. The Mac fix stops Fox’s shell check from closing a terminal during startup.
- **`fox-app terminal`.** Open terminals, read output, send input, and wait for a program to finish or need input. Check your access before opening a pane.
- **Races.** Type `/race` in the message box to give the same task to up to four agents. Use races for competing approaches and groups for distinct tasks.
- **Terminal prefix keys.** Choose `Ctrl+B` or `Ctrl+Space` in **Settings → Keyboard shortcuts → Terminal prefix key**. This is off by default. Press the prefix and wait briefly to see shortcuts.
- **T3 Code updates.** The terminal opens in front of the side panel. Queued message edits keep their context. Continuing a chat after worktree cleanup restores the branch or commit.
- **Fox-App for Mac.** This native Swift app connects to Fox on another computer and runs no agents itself. Pair it with a link from **Settings → Sharing & access** on that computer. It shows chats and terminals of connected computers in one window, puts them side by side and answers requests. It is in testing on TestFlight. There is no public test link yet. Install Fox 2 beta 7 for the full app. A companion app for iPhone and iPad is also in testing. [More](./README.md#native-mac-app)
- **Remote access.** The phone browser can pair over a LAN or private network. Keep the host awake. Phone pairing has yet to be tested on a physical phone. The browser shows one terminal at a time and does not accept pasted files in a terminal. [Pair a phone](./docs/user/remote-access.md#pair-over-a-lan-or-private-network)

## When something fails

1. Run `fox-app doctor --dry-run` to inspect database storage and see proposed repairs. Applying repairs can pause the background service.
2. Look in [the user guide](./docs/user/README.md) for the page about that feature.
3. Search the [issues](https://github.com/ManavA/fox-app/issues). If the problem is new, show the person a draft and ask before you post it. Leave out private paths, keys and project names.
