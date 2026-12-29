# Fox for agents

You are an agent, and a person wants to know what Fox is, set it up or get more from it. Use this page to explain it, do the setup steps you can do, and choose the right Fox tool.

To change Fox's own source code, read [AGENTS.md](./AGENTS.md) instead.

## Explain Fox in three sentences

Fox is a Mac app that runs Claude Code, Codex, OpenCode and other coding agents in one window, on the subscriptions the person already has. It adds groups of agents that work in parallel, computer control, memory that all agents share, a map of the code, and panes for terminals and previews. It is free, open source (MIT) and in beta.

| Part                                         | What it is                                                                                  | Works without the app         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------- |
| Fox                                          | The app and its `fox-app` command                                                           |                               |
| [fox-db](https://github.com/ManavA/fox-db)   | A local index of the code, plus memory and handoffs, as `fox_*` tools and the `fox` command | Yes, on macOS and Linux       |
| [fox-dev](https://github.com/ManavA/fox-dev) | Skills for planning, building with tests, debugging, review and shipping                    | Yes, in Claude Code and Codex |

The app brings fox-db and fox-dev with it. Install them separately only for agents outside Fox.

## Find out where you are

- **You have `t3_*` tools.** You are in a Fox chat, or you connected to Fox over MCP. Fox keeps the `t3` prefix from the project it started from.
- **`fox-app status` works, but you have no `t3_*` tools.** You are in a terminal on a computer with Fox. If the shell cannot find `fox-app`, try `~/.fox/bin/fox-app`.
- **Neither.** Fox is not installed or not yet opened on the computer you run on. If you run in the cloud or on another machine, ask what the person's Mac has. Go to the next section.

You may have some of the tools below and not others. That depends on the agent, the chat's permission mode and the settings. Look at your own tool list before you promise something.

## Set it up with the person

The Mac app needs Apple silicon and macOS 13 or later. Computer control needs macOS 14.

1. Get the DMG from [GitHub Releases](https://github.com/ManavA/fox-app/releases). Ask before you download it.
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

## What you can do from a terminal

Start one agent and wait for its answer:

```sh
fox-app thread start --wait . "Find why the tests are slow"
```

Start a group. The results go to the chat that you name:

```sh
fox-app thread list
fox-app swarm start --thread <chat id> --provider claudeAgent,codex "Fix the login test" "Update the docs"
fox-app swarm wait <group id>
fox-app swarm read <worker id>
```

In a Fox terminal with Full access, open another agent beside you and give it a task:

```sh
worker=$(fox-app terminal open --split right --name "Review" -- codex)
fox-app terminal send "$worker" "Review the current diff." --enter
fox-app terminal wait "$worker" --for needs-you,done,failed --timeout 10m
fox-app terminal read "$worker" --lines 30
```

Wait until the program shows its prompt before you send. See the [terminal commands](./docs/user/cli.md#terminal-commands).

Most of these commands take `--json`. Add `--help` to any command for its flags. To give an agent the `t3_*` tools outside Fox, [connect it over MCP](./docs/user/outside-agents.md).

Agents use the person's subscriptions. Say so before you start a large group.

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
- **How do I update?** Download the new DMG. The beta does not update itself.

## New in beta 2

Check the installed version with `fox-app --version` before you offer these. Beta 1 does not have them.

- **Recursive learning:** Fox suggests a short rule after a failed check. No agent gets it until the person turns it on, and it then says that it is not tested. With a model on the person's own computer, Fox also suggests changes to saved skills. The person can use a change at once, untested. If the person allows tests, Codex tries it on past commits or on small faults that Fox puts into tested code, and Fox says which of the two it was. The person turns learning on in **Settings → Learning** (beta 2: **Settings → Providers → Fox in your agents**). **Undo** removes a rule there, also its copy in FoxDB.
- **`fox-app terminal`:** open, read, write to and wait for Fox terminals from a script.
- **tmux-style keys:** off until the person chooses a prefix in **Settings → Keybindings → Terminal prefix key**.

## When something fails

1. Run `fox-app doctor --help` and read what it does before you run it. It can pause the background service.
2. Look in [the user guide](./docs/user/README.md) for the page about that feature.
3. Search the [issues](https://github.com/ManavA/fox-app/issues). If the problem is new, show the person a draft and ask before you post it. Leave out private paths, keys and project names.
