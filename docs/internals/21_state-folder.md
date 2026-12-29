# Fox's state folder and limited agents

Fox keeps its database, secrets, settings, records and worktrees in one folder, `~/.fox` by default. An
agent below **Full access** must not change them, also when its project is the home folder.

## Codex

`codexStateProtection.ts` makes two [permission profiles](https://developers.openai.com/codex/permissions):
`fox-workspace` extends Codex's `:workspace` and `fox-read-only` extends `:read-only`. Each thread gets
them in its `config`. A turn names one in `permissions`, with the thread's folders in
`runtimeWorkspaceRoots`, in place of a `sandboxPolicy`. Codex refuses a turn that has both.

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

When a thread that may write gets only a read-only turn, it shows one notice.

## What still gets through

- An approval can run a command outside the sandbox. The person or Codex's automatic review decides.
- On Linux a rule hides the file that is there when the command starts. A file that Fox replaces
  meanwhile, such as `settings.json`, can be read until the command ends. It cannot be changed. The
  database and the `secrets` folder are not replaced.
- Attachments of all threads, other worktrees and caches can be read.
- Where the table does not say _secrets hidden_, a limited agent can read everything that the person can.
  So can the `codex exec` calls that write titles and commit messages; they are read-only.
- Agents other than Codex do not get these rules. Most have no sandbox of the system from Fox.
