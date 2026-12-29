# Subagents and delegation

Fox supports running parallel agents—either spawned natively by a provider or delegated through Fox's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or machines.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                        | Interactive?                                | Where approvals go                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `delegate_task` (supports choosing another provider/model, an isolated git worktree, or a [linked machine](./remote-access.md#link-another-environment)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, GitHub Copilot, Antigravity, fx, or Pi                                                                              | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

> Tip: Type `@` and part of a model name (such as `@opus` or `@opus:opencode`) in your prompt to tell the agent which model to delegate to without changing the current thread's model.

## Follow and manage subagents

- Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list. On mobile, tap the agent count beside the collapsed duration to open **Agents**.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Fewer status updates**: Turn on **Settings → Labs → Fold background updates** on each device to fold short subagent and pull request updates once a newer reply replaces them. Answers to your messages and longer updates stay in view.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Deleting**: On web and desktop, open the subagent in the main view and choose **Delete** from its title menu. On mobile, touch and hold a finished subagent in **Agents** and choose **Delete**.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **PR watching**: Subagents cannot watch pull requests—the parent thread watches PRs instead.
- **Linked machines**: Delegating to a linked machine runs a regular thread on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked machine's threads](./remote-access.md#read-a-linked-machines-threads)).

## Agent groups

An agent can lead a group of workers that work at the same time. Ask for it in a chat, for example: "Start a group: one Codex agent for the tests, one Claude agent for the docs."

- **Mixed agents**: each worker can use another agent program and model. They use the accounts you already set up.
- **Own copy of the code**: each worker gets its own worktree and branch, so they do not overwrite each other. Workers that only read can share the chat's folder.
- **Results**: a worker's result or question goes to the leading chat, and wakes it. You can open any worker and write to it yourself.
- **Stop**: **Stop** on the leading chat stops its workers and drops those that still wait. Other chats go on.
- **Permissions**: a worker never gets more than the chat that started it has when the worker starts.
- **Restart**: waiting workers are kept when Fox or its background service restarts.

Send a follow-up to a worker or the whole group. Queued workers get a group message when they start. Finished and stopped workers are skipped.

**Swarm workers** in **Settings → Agent defaults → Agent groups** chooses the model for workers without an explicit agent or model. Automatic prefers the newest Sol available to Codex, then a ready provider with usage available. The lead keeps its own model.

**Limits** are in **Settings → Agent defaults → Agent groups**. 16 workers run at the same time on one machine, and you can set 1 to 64. More tasks wait for a free place. Workers may start workers of their own, 2 levels deep; you can set 1 to 4. When the machine is short of memory, no new worker starts until there is room.

In a terminal, `fox-app swarm` does the same:

```sh
fox-app swarm start --thread <chat id> --provider claudeAgent,codex "Fix the login test" "Update the docs"
fox-app swarm list
fox-app swarm wait <group id>
fox-app swarm send <worker id> "Also check the error text"
fox-app swarm send <group id> "Also check the setup guide"
fox-app swarm read <worker id>
fox-app swarm stop <group or worker id>
```

Without `--machine`, a group also uses your [paired computers](./remote-access.md#pair-your-own-computers) that allow workers. `--machine local` keeps it here. Use `--machine Box` to start workers on a paired machine, or `--machine any` to choose a machine with a free place and the project repository. A comma-separated list assigns the machines in turn. Each receiving machine applies its own worker limit and takes workers from a paired computer with worker access. For other linked machines, turn on **Accept workers from paired machines** under **Settings → Agent defaults → Agent groups**.

The paired machine needs a project with the same Git repository. Workers start at the lead checkout's commit. Fox sends a Git bundle when that commit is missing there. Staged edits and untracked files stay on the lead machine. A disconnected worker continues on its machine, and the lead catches up when the link returns. Commit the worker's changes to bring them back on a branch in the lead's repository.

Workers use your subscriptions like any other chat, so a large group uses your limits faster.
