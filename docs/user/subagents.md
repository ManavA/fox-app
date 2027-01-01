# Subagents and delegation

Fox supports running parallel agents—either spawned natively by a provider or delegated through Fox's orchestration tools—so a parent chat can split up research, implementation, or reviews across models, folder copies, or computers.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                      | Interactive?                              | Where approvals go                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------ |
| **T3-delegated subagent**    | Agent calls `delegate_task` (supports choosing another provider/model, an isolated git worktree, or a [linked computer](./remote-access.md#link-another-computer)) | Yes—has its own composer                  | In the child chat (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, GitHub Copilot, Antigravity, fx, or Pi                                                                            | Read-only—message the parent chat instead | Bubbles up to the parent chat with the subagent's name |

> Tip: Type `@` and part of a model name (such as `@opus` or `@opus:opencode`) in your prompt to tell the agent which model to delegate to without changing the current chat's model.

## Follow and manage subagents

- Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list. On mobile, tap the agent count beside the collapsed duration to open **Agents**.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Fewer status updates**: Turn on **Settings → Chat → Activity → More → Fold background updates** on each device to fold short subagent and pull request updates once a newer reply replaces them. Answers to your messages and longer updates stay in view.
- **Stopping & archiving**: Pressing **Stop** on a parent chat also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent chat.
- **Deleting**: On web and desktop, open the subagent in the main view and choose **Delete** from its title menu. On mobile, touch and hold a finished subagent in **Agents** and choose **Delete**.
- **Permissions**: A delegated subagent can never exceed its parent chat's [permission mode](./permission-modes.md).
- **PR watching**: Subagents cannot watch pull requests—the parent chat watches PRs instead.
- **Linked computers**: Delegating to a linked computer runs a regular chat on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked computer's chats](./remote-access.md#read-a-linked-computers-chats)).

## Agent groups

An agent can lead a group of workers that work at the same time. Ask for it in a chat, for example: "Start a group: one Codex agent for the tests, one Claude agent for the docs."

- **Mixed agents**: each worker can use another agent program and model. They use the accounts you already set up.
- **Own copy of the code**: each worker gets its own folder copy and branch, so they do not overwrite each other. Workers that only read can share the chat's folder.
- **Results**: a worker's result or question goes to the leading chat, and wakes it. You can open any worker and write to it yourself.
- **Stop**: **Stop** on the leading chat stops its workers and drops those that still wait. Other chats go on.
- **Permissions**: a worker never gets more than the chat that started it has when the worker starts.
- **Restart**: waiting workers are kept when Fox or its background service restarts.

Send a follow-up to a worker or the whole group. Queued workers get a group message when they start. Finished and stopped workers are skipped.

**Swarm workers** in **Settings → Agent defaults → Agent groups** chooses the model for workers without an explicit agent or model. Automatic prefers the newest Sol available to Codex, then a ready provider with usage available. The lead keeps its own model.

**Limits** are in **Settings → Agent defaults → Agent groups**. 16 workers run at the same time on one computer, and you can set 1 to 64. More tasks wait for a free place. Workers may start workers of their own, 2 levels deep; you can set 1 to 4. When the computer is short of memory, no new worker starts until there is room.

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

Without `--machine`, a group also uses your [paired computers](./remote-access.md#pair-your-own-computers) that allow workers. `--machine local` keeps it here. Use `--machine Box` to start workers on a paired computer, or `--machine any` to choose a computer with a free place and the project repository. A comma-separated list assigns the computers in turn. Each receiving computer applies its own worker limit and takes workers from a paired computer with worker access. For other linked computers, turn on **Accept workers from paired computers** under **Settings → Agent defaults → Agent groups**.

The paired computer needs a project with the same Git repository. Workers start at the lead folder's commit. Fox sends a Git bundle when that commit is missing there. Staged edits and untracked files stay on the lead computer. A disconnected worker continues on its computer, and the lead catches up when the link returns. Commit the worker's changes to bring them back on a branch in the lead's repository.

Workers use your subscriptions like any other chat, so a large group uses your limits faster.
