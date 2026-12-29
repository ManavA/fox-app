# Fox for agents

Use this guide when someone asks you to explain Fox, help set it up, or choose the right workflow. The [README](./README.md) has a quick start, the provider list, and the beta limits. If you're editing Fox itself, follow [AGENTS.md](./AGENTS.md). The product site is [foxapp.us](https://foxapp.us).

## What Fox does

Fox is a Mac app that runs Codex, Claude Code, OpenCode, and other coding agents alongside terminals and previews. Agents can work in parallel in separate Git worktrees, share a local code index and memory, and use the browser or desktop apps with permission. Fox is free, open source under MIT, and in beta.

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

The Mac app needs Apple silicon and macOS 13 or later. Computer control needs macOS 14.

1. Get the signed and notarized 264 MB `Fox-2.0.0-beta.2-arm64.dmg` from the [Fox download page](https://foxapp.us/download/mac) or [GitHub Releases](https://github.com/ManavA/fox-app/releases). Ask before downloading it.
2. The person drags Fox to **Applications** and opens it.
3. The setup finds the installed agents. If Claude Code or Codex is missing, **Set up** installs it and opens its own sign-in. Both work with a subscription and need no API key.
4. Add a project: **Add project** in the app, or `fox-app project add <path>`.
5. For computer control, open **Settings → Computer control**. A card opens the right page in System Settings, and the person drags the Fox icon into the list.

Leave these to the person: passwords, sign-ins, API keys, macOS permission questions, and **Super agent mode**. That mode gives agents every permission that Fox has, in every chat, and Fox accepts their requests without asking. If the person wants it, explain [what it allows](./docs/user/super-agent-mode.md). They turn it on themselves, at the top of **Settings**. Do not suggest it to fix a problem.

For fox-db alone, follow its [AGENTS-SETUP.md](https://github.com/ManavA/fox-db/blob/main/AGENTS-SETUP.md). For fox-dev alone, follow its [README](https://github.com/ManavA/fox-dev#install-both).

## What you can do in a Fox chat

| The person wants                        | Use                                                        | Good to know                                                                                               |
| --------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Several tasks at once                   | `t3_swarm`                                                 | Each worker gets its own worktree and branch. End your turn after `start`; results and questions wake you. |
| One task for another agent or model     | `delegate_task`                                            |                                                                                                            |
| Who calls this, what breaks             | `fox_graph`                                                | `rel=callers` or `rel=impact`. Run `fox check` after you change a signature.                               |
| Find or read code and docs              | `fox_find`, `fox_read`                                     | Search with grep for literal strings.                                                                      |
| Remember a decision                     | `fox_memory op=note`                                       | Add the reason. Every other agent can find it later.                                                       |
| What did we decide                      | `fox_memory op=recall`                                     | Try it before you ask the person again.                                                                    |
| Leave work for the next agent           | `fox_memory op=packet`                                     | The next agent takes it with `op=pickup`.                                                                  |
| Use an app on the computer              | `computer_apps`, `computer_look`, `computer_act`           | Needs Full access and computer control. The person can press **Stop** at any time.                         |
| Check a website                         | `preview_open`, `preview_snapshot`, `preview_act`          | The person sees the same page beside the chat.                                                             |
| Show a chart, a diagram or a small tool | `html_preview`, then `html_render`                         | The person can use it in the chat.                                                                         |
| Run a server, watch its output          | `t3_terminal_open`, `t3_terminal_read`, `t3_terminal_wait` | Needs Full access. The person sees the same terminal.                                                      |
| Do it every morning                     | `schedule_task`                                            |                                                                                                            |
| Get a key or a password                 | `request_secret`                                           | The person types it into Fox. Never ask for it in the chat.                                                |

The fox-dev skills cover the usual steps: `shape`, `plan`, `build`, `debug`, `review`, `verify` and `ship`. Claude Code calls them as `/fox-dev:build`, Codex as `$fox-dev:build`.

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

Graph lookups and computer controls let agents read targeted results and inspect app controls, which can use fewer model tokens than reading whole files or repeatedly sending screenshots. Token use depends on the task, provider, and context. See the [code lookup benchmarks](https://github.com/ManavA/fox-db/blob/main/docs/benchmarks.md#versus-grepread-and-caller-recall-021).

## Suggest a first task

Offer one of these that fits the person's project:

- "Start a group: one Codex agent finds slow tests, one Claude agent checks the docs. Change no files."
- "Who calls this function, and what breaks if I change it?"
- "Remember that we chose SQLite because the app must work offline." Then ask another agent about it in a new chat.
- "Open the site in the preview and check it at phone width."
- "Turn this CSV into a chart that I can filter."

## Answer common questions

- **Does my code leave the computer?** Fox and fox-db keep their data locally. The agent still sends what it reads to its own model provider. Fox reports no usage data unless someone sets up a collector. [More](./docs/user/telemetry.md)
- **Do agents stop when I quit Fox?** Fox asks at the first quit: **Keep working** or **Stop everything**. While computer control is on, Fox stops everything without asking, unless the person chose **Keep working** in **Settings → General → When you quit Fox**. Computer control does not work while agents run in the background. [More](./docs/user/background-service.md)
- **Why does an agent ask for each command, or never ask?** See [permission modes](./docs/user/permission-modes.md).
- **Can I keep my other skill pack?** Yes. [Choose which one goes first](./docs/user/tools.md#fox-in-your-agents).
- **Can I use local models?** Yes, for chat titles, commit messages and pull request text through Ollama or LM Studio, and for speech.
- **How do I update?** Let agents and terminals finish, quit Fox, then replace it in **Applications** using the new DMG. Fox keeps chats, settings, and memory.

## Check the installed version

Use `fox-app --version`. For beta 2, see the [release notes](./docs/releases/2.0.0-beta.2.md) and the [README beta limits](./README.md#beta-limits).

- **Learning from failed checks.** Enable it under **Settings → Providers → Fox in your agents**. Fox learns while the Mac is idle and plugged in. In beta 2, Fox can give agents a rule before the user reviews it, when a new chat names the check. Fox stops using the rule if the check fails more often with it. **Undo** stops the rule. **Forget** also removes its copy from FoxDB. With a local model and testing enabled, Fox can test edits to saved skills against suitable past work. Most projects have too few suitable commits and keep the existing skill.
- **`fox-app terminal`.** Open terminals, read output, send input, and wait for a program to finish or need input. Check your access before opening a pane.
- **Races.** Type `/race` in the message box to give the same task to up to four agents. Use races for competing approaches and groups for distinct tasks.
- **Terminal prefix keys.** Choose `Ctrl+B` or `Ctrl+Space` in **Settings → Keybindings → Terminal prefix key**. This is off by default. Press the prefix and wait briefly to see shortcuts.
- **Next beta.** Fox plans to ask for rule approval before use, let users answer agents across Macs from one list, and keep terminals alive through Fox restarts.
- **Remote access today.** The phone browser can already pair over a LAN or private network. Keep the host awake. Pairing remains untested on a physical phone in this beta. The phone interface shows one terminal at a time and accepts text input. A native iPhone app is planned. [Pair a phone](./docs/user/remote-access.md#pair-over-a-lan-or-private-network)

## When something fails

1. Run `fox-app doctor --dry-run` to inspect database storage and see proposed repairs. Applying repairs can pause the background service.
2. Look in [the user guide](./docs/user/README.md) for the page about that feature.
3. Search the [issues](https://github.com/ManavA/fox-app/issues). If the problem is new, show the person a draft and ask before you post it. Leave out private paths, keys and project names.
