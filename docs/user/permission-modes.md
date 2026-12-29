# Permission modes

Permission modes control when an agent must ask for your approval before running commands or editing files. Set the mode per thread from the composer (`mod+shift+a` or the model picker's **Permissions** menu).

Configure the default for new threads in **Settings → Agent defaults → New chats → Permissions** (default: **Full access**; projects can override). Administrators can cap available modes with a [managed policy](./managed-policy.md#permission-modes).

| Mode                  | Behavior                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------- |
| **Supervised**        | Requests approval for commands and file changes.                                          |
| **Auto-accept edits** | Approves file edits automatically; commands and other actions may still ask.              |
| **Auto**              | Uses the provider's automatic review to approve routine actions and ask about risky ones. |
| **Full access**       | Runs commands and edits without approval prompts.                                         |

To give every agent all permissions in every thread with one switch, see [Super agent mode](./super-agent-mode.md).

Permission modes never stop an agent from asking clarifying questions. Subagent approval requests appear in the parent conversation with the subagent's name so you can approve without switching threads.

## Remembering Fox tool approvals

When Codex asks to run a built-in Fox tool, such as starting a delegate, choose **Always allow in this project** to remember your approval for that tool and Codex instance. New threads in the same project use the saved approval.

Open **Settings → Tools → Fox tools** to revoke an approval. On mobile, open **Settings → Threads → Fox tools**. **Reset all** clears the approvals shown by your current filters.

## Git push hooks below Full access

When an agent below **Full access** opens a PR using Fox's built-in pull request tool and the push would execute local Git hooks (`pre-push`, `reference-transaction`, or `hook.<name>.command`), Fox prompts you every time—naming the branch and hook files/commands—before pushing.

- Declining cancels the push. There is no "always allow" option, and Plan mode prompts too.
- Providers that can't show this prompt push without running hooks and inform the agent.
- Direct shell commands (`git push`, `gh pr create`) follow the provider's normal command approval rules instead.

## Commits below Full access

A sandboxed agent cannot write Git's own files, so Fox makes the commit for it in the chat's worktree. Below **Full access**:

- The repository's commit hooks do not run, because the agent can edit what they start.
- Commits are not signed, even when you have set Git to sign them.

The commit's line in the chat, the worker's line and the agent's result say so. With **Full access**, hooks run and commits are signed as you set it up.

In every mode, the Git filters you have set up yourself (`filter.<name>.clean`, `filter.<name>.smudge`, such as Git LFS) run when Fox reads or restores files, for example for a checkpoint, a diff or a commit. If a filter starts a script inside the project, an agent that can edit the project can change that script. Fox does not run the filters of a repository inside the project that keeps its own `.git` folder.

## Provider differences

Providers enforce permissions differently, and some read-only actions proceed even in **Supervised**:

- **Auto mode**: Supported by Codex, Claude, Grok Build, Antigravity (account-dependent; falls back to Supervised if unavailable), Muse Code, fx, and GitHub Copilot. Providers without an equivalent (including OpenCode and DeepSeek Harness) fall back to asking. Agents from the ACP Registry and local ACP agents don't: Fox approves everything they ask about.
- **Claude**: In **Auto**, asks about actions its review leaves open (unavailable if disabled in Claude settings or by the model). If its review or a command rule blocks an action without asking, the thread shows what was blocked and why. When Claude stops there instead of finding another way, the thread is marked **Needs you** and does not settle automatically until you open it (a delegated thread still settles; its parent gets the reason). An action refused by your own hook or a file path rule shows only as a failed tool call. In **Full access**, Claude's own settings can still require approval, and dangerous removals are blocked, as are PowerShell commands Claude can't check because they contain `using module`, `using assembly`, `#requires`, or `Import-DscResource`, which can load code. While an approval is pending, typing a reply declines it with feedback directly to that agent or subagent.
- **Codex**: In **Full access**, skips dangerous-command prompts, though managed network restrictions can still prompt unless commands were allowed for the session.
  Codex offers only the modes your organization's `requirements.toml` or device management allows. If it rules out `danger-full-access`, **Full access** is unavailable and a thread already set to it runs in **Supervised**; if it also rules out `read-only`, pick a mode Codex offers. This covers sandbox requirements only, not approval-policy requirements, and when Codex can't report its requirements every mode stays offered.
  Below **Full access**, Codex cannot change Fox's own files (`~/.fox`), except its own worktree. With Codex 0.180 or later you can still work in your home folder. With an older Codex, or in a folder further up, the agent can only read there, and the thread says so. From Codex 0.165 on, the agent also cannot read Fox's database and secrets. Windows and organization-managed Codex do not hide them.
- **Grok Build, DeepSeek Harness and Muse Code**: Below **Full access**, a thread whose project contains Fox's own files (`~/.fox`), such as your home folder, can only read there, and the thread says so. DeepSeek Harness can ask you to allow a single change. In every project, these agents can still read Fox's files.
- **Grok Build**: Restricted modes enable the SDK sandbox where supported. See the [Windows permission limits](./providers-grok.md#capabilities-and-limits).
- **fx**: No **Auto-accept edits**; **Full access** requires fx 0.0.14+ (otherwise falls back to Supervised).
- **Muse Code**: No **Auto-accept edits** (falls back to Supervised).
- **Kiro**: Only **Supervised** and **Full access** (other modes fall back to Supervised). In Supervised, Kiro also asks you to review turn file changes; see [Kiro](./providers-kiro.md#permission-modes).
- **Antigravity**: May still send native approval prompts in **Full access**.
- **GitHub Copilot**: In every mode, reads workspace files and runs commands it considers read-only without asking; see [GitHub Copilot](./providers-copilot.md#permission-modes).
- **ACP Registry agents**: Fox answers their approval requests according to the selected mode; see [ACP Registry permissions](./providers-acp.md#permissions-and-terminals).

See the [provider guides](./install.md#providers) for provider-specific setup and limits.
