# Fox's state folder and limited agents

Fox keeps its database, secrets, settings, records and worktrees in one folder, `~/.fox` by default. An
agent below **Full access** must not change them, also when its project is the home folder.

## Codex

`codexStateProtection.ts` makes two [permission profiles](https://developers.openai.com/codex/permissions):
`fox-workspace` extends Codex's `:workspace` and `fox-read-only` extends `:read-only`. Each thread gets
them in its `config`. A turn names one in `permissions`, with the thread's folders in
`runtimeWorkspaceRoots`, in place of a `sandboxPolicy`. Codex refuses a turn that has both.

Codex also refuses a thread whose config has profiles when neither `sandbox_mode` nor
`default_permissions` is set. So Fox starts `codex app-server` with `-c sandbox_mode="read-only"`. It only
holds until the first turn, which names its own sandbox. In a thread's `config` the same key would replace
the permissions that Codex saved with the thread, and a goal that goes on after a restart would lose its
full access.

- The base folder is `read`. The more specific rule wins, so it stays unwritable inside a writable
  project, and the agent's own worktree stays writable inside it.
- In the state folder everything is `deny`, except what an agent's commands read: attachments, browser
  artifacts, skills and Fox's own commands. The rules name each entry, because on Linux Codex cannot make
  a folder readable again inside a denied one.

| Codex            | Project that contains the base folder       | Other projects           |
| ---------------- | ------------------------------------------- | ------------------------ |
| 0.180 and later  | Writable, if it is the base folder's parent | Writable, secrets hidden |
| 0.165 to 0.179   | Read-only, secrets hidden                   | Writable, secrets hidden |
| Older            | Read-only                                   | Writable                 |
| Windows, managed | Read-only                                   | Writable                 |

- Before 0.165, Codex does not find the profiles in a thread's config. Before 0.180, a rule for a file
  that does not exist fails the turn on Linux when the project contains it.
- _Managed_ means that `requirements.toml` or device management limits the profiles or sandbox modes, or
  that Codex could not tell.
- A project that is further up than the parent is read-only: a command could rename a folder between
  the two, and Fox would start with an empty folder next time. The same holds for a project with a
  symbolic link that leads to the base folder.
- The base folder itself and Fox's folders in it are read-only as projects, except a worktree and a
  thread's scratch folder.

**Supervised** gets `fox-workspace` too, with the approval policy `untrusted`. Codex then asks before
every command that no rule of the person allows, `ls` included, and before every patch. What the person
approves works in the project. A read-only sandbox would stop it: Codex runs an approved command in the
turn's own sandbox. With hidden files it never offers to repeat the command outside. Without them it does,
but only when the command fails within a fraction of a second, so Supervised gets `workspaceWrite` where
there are no profiles. These stay read-only: plan mode, projects that the table calls read-only, a Codex
whose administrator allows no writable sandbox or that could not tell, and a goal that goes on after a
restart, until its next turn.

A supervised command that writes in another folder or in the project's `.git` has to ask for it with
`require_escalated`. With profiles, Codex then lets it write everywhere except in the hidden files, and the
network stays off, so a command that needs the network needs Full access. Without profiles it runs outside
the sandbox. Codex does not explain this to its newer models under `untrusted`, so Fox adds a short note to
the turn (`t3_code_supervised`). A command that did not ask and that Codex reports as denied says in its
step what to do. A command that a rule in the person's Codex rules allows runs without a question, and with
profiles it never gets more than the project folder.

When a thread that may write gets only a read-only turn, it shows one notice.

The `codex exec` calls that write titles and commit messages run with `fox-read-only` too, from Codex
0.133 on. They keep plain `-s read-only`, which hides nothing, on Windows, with launch arguments that set
a sandbox, permissions or a profile, and when Codex reports any administrator requirement or none can be
read. The last matters: where an administrator lists the allowed profiles, `codex exec` puts a writable
one in place of ours and only prints a warning.

## Grok Build, DeepSeek Harness and Muse Code

Their sandboxes cannot keep one folder unwritable inside a writable project. `mustOnlyRead` in
`provider-core/server/foxFiles` finds the projects that need it: those that contain the base folder, are
inside it, or link to it, except a worktree and a scratch folder. Below Full access such a thread only
reads and shows the same notice once.

| Agent            | How it only reads                                                                |
| ---------------- | -------------------------------------------------------------------------------- |
| Grok Build       | The SDK's `tools` list has only tools that read. No shell, edits or subagents.   |
| DeepSeek Harness | Sandbox mode `read-only`. A command that needs more has to ask the person first. |
| Muse Code        | `--disable-shell --disable-write`. These also refuse its `monitor` commands.     |

## What still gets through

- An approval can run a command outside the sandbox. The person or Codex's automatic review decides.
- On Linux a rule hides the file that is there when the command starts. A file that Fox replaces
  meanwhile, such as `settings.json`, can be read until the command ends. It cannot be changed. The
  database and the `secrets` folder are not replaced.
- Attachments of all threads, other worktrees and caches can be read.
- Where the table does not say _secrets hidden_, a limited agent can read everything that the person can.
- Grok Build, DeepSeek Harness and Muse Code can read Fox's secrets in every project.
- MCP servers that the person added run outside every sandbox.
- Other agents do not get these rules. Most have no sandbox of the system from Fox.
