# Settings and project overrides

Fox separates **device preferences** (saved locally per browser/device, like Appearance and Confirmations) from **server settings** (stored on each computer, like Agent defaults, Folder copies, and Source control).

Pages that few people need are under **Advanced** at the end of the settings list: Browser & devices, Scheduled tasks, Snapshots, Folder copies, Secrets (when a computer has secret providers), Maintenance and Labs. The settings search finds every setting, also in a folded page.

## Start in a new folder

Choose **New folder** when adding a project. Pick the computer and parent folder, then enter the folder name. Turn on **Set up Git** to add a Git repository and starter files. Leave it off for an empty folder.

If the first commit fails, you can still open the project and work in the new folder. Fox shows what needs fixing before you can commit.

## Scope and inheritance

Use the **"Applying settings for …"** selector at the top of Settings (web/desktop) or the header filter (mobile) to choose which **computers** and **project** you are editing:

- **All computers**: Bulk-edits every currently connected computer (offline computers keep their values). Controls show **Mixed** where computers disagree. A model is saved only on the computers that have it.
- **Project scope**: Creates a project override for that setting without changing computer defaults. Settings that cannot be overridden appear read-only.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Leave a setting on **Inherit** to defer to the next tier.
- Click the **layers icon** beside a server setting to inspect its inheritance chain, jump to overriding projects, or **Reset all** back to the computer default.
- Where computers disagree, the same menu groups them by value. **Apply to all** copies a group's value to every other connected computer.
- **Per-project providers**: With a project selected in **Settings → Agents & accounts**, toggling a provider enables or disables it for that project only (in either direction). Running turns finish; no new turns start on a disabled provider.

## Pin and archive projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar filter, and mobile (`mod+shift+p` on a highlighted row, or **Settings → Projects**).
- **Archive**: Archive finished projects in **Settings → Projects** (mobile: **Settings → Projects → Organize**). Archived projects leave pickers while keeping their chats, settings, and files; unarchive anytime from Settings.
- Pinning or archiving a project that exists on multiple computers requires all of those computers to be connected.

## Project icons and multi-repo projects

- **Icons**: In **Settings → Projects**, set an icon, emoji, monogram, or image (applies across folders). Without one, Fox generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Folder copy settings

Configure folder copies in **Settings → Folder copies** (computer default or project override):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a folder copy; Fox names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch naming**: Choose a static prefix (default `fox/`), model-selected semantic prefix (`feat/`, `fix/`), or custom instructions. With a static prefix, a chat or task that already has a title gets its branch name from that title. Falls back to the temporary branch name if generation fails or collides.
- **Submodules** (under Advanced): By default Git checks out all of them, also nested ones; set to **Top level only** or **Skip** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). Set Submodules to **Skip** if you don't want submodules initialized under excluded paths.
- **Files Git ignores**: List what a new copy needs, such as `.env` or test keys, in a file named `.worktreeinclude` in the project folder. It uses the rules of `.gitignore`. Only files that Git ignores come along, and nothing that is already in the copy is replaced. When the setup script fails in a copy, Fox asks once which of the project's ignored files new copies need and writes the list. A folder above 200 MB comes along only after you click **Copy** in the setup card. Linked folders outside the project stay out, so two agents never share one. Git repositories inside the project are not searched.
- **Folder copy location** (per computer): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new folder copies elsewhere. Existing folder copies stay where they are; cleanup covers both folders.
- **Fast folder copy (beta)**: Enable **Settings → Labs → Fast folder copy** to start new chats sooner. On Windows and Linux, the folder copy is prepared while you type the first message, and deleted after five minutes if you don’t send. On a Mac (Git 2.42+), new folder copies are cloned via APFS copy-on-write from a local cache, except for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Storage cleanup

Enable automatic cleanup in **Settings → Folder copies → Cleanup** (off by default; runs on startup, on change, and hourly). Projects can set **Automatic folder copy cleanup** to **Inherit**, **Off**, or **Custom**.

- **Triggers**: Inactive days, days after the chat became done (`0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or done/archived chats with no commits beyond the default branch.
- **Safety**: Active sessions and shared folder copies are never removed. **Keep folder copies with local changes** defaults to **Uncommitted changes** (protects tracked edits and untracked files). Choose **Any local files** (also protects ignored files except `node_modules`) or **Edited tracked files** (protects tracked edits only). With every choice, a folder copy stays while it holds ignored files that no tool can make again, such as `.env`, a local database or your own notes. Installed packages, caches and build output do not count, and neither does a file of up to 1 MB that the project folder holds at the same place with the same content. The cleanup report lists the folder as kept and names the files.
- **Kept folder copies**: When a folder copy is due but stays for its local changes, cleanup still deletes what can be reinstalled or rebuilt: Git-ignored `node_modules` folders, and Git-ignored folders that the tool that made them tagged as a cache with `CACHEDIR.TAG` (such as Cargo's `target`). Every other file stays, including `.env`. With **Any local files**, only `node_modules` goes. An ignore rule must name the folder itself: a rule for its contents, such as `node_modules/*`, does not count. Folders that contain a Git repository stay, and so do installs that would free under 50 MB, such as pnpm packages that share disk space with the pnpm store. The chat shows a notice. Your setup script does not run again, so reinstall before you continue.
- **Continuing a cleaned-up chat**: Your next message recreates its folder copies, each on the branch or commit it had checked out. A [custom folder copy layout](./multi-repo-projects.md#custom-folder-copy-layout) rebuilds them all on the chat's branch.
- **When you delete a chat**: If no other chat uses its folder copy, Fox asks whether the folder goes too. It first names what would be lost: uncommitted files, commits on no branch, edits hidden from Git status, ignored files such as `.env` that differ from the project folder, work in submodules, and repositories made inside the folder. The branch stays. If the folder changes while the question is open, Fox asks again.
- **Delete with deleted chats**: Enable **Delete folder copies with deleted chats** to automatically clean up safe folder copies once their last chat is deleted.
- **Scratch folders**: The rules for inactive and done chats also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain a Git repo or enabled scheduled task). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Click **Delete now** in **Settings → Maintenance → Cleanup** to run rules immediately and inspect what was removed, kept, or orphaned (untracked folders are listed but never auto-deleted).
- **Captures and logs**: Browser captures and rotated logs have separate machine-wide retention periods.

## Keep the default branch current

Enable **Settings → Source control & issues → Automatically pull** to fast-forward clean default-branch folders from their configured upstream. Skips folders with local changes, untracked files, local commits, other branches, or no upstream.

## Scheduled tasks and webhooks

Create and manage scheduled tasks in **Settings → Scheduled tasks** (web, desktop, and mobile).

- **Schedules**: Recurring fixed-time schedules use the target computer's time zone. **Once** uses your local time zone (runs on reconnect if offline).
- **Destination**: Choose **New chat each run**, **One chat (continue conversation)**, or **One chat (fresh session each run)**. Deleting a target chat deletes tasks bound to it; archiving a target chat causes runs to fail (mark it done instead).
- **Delivery** applies when runs continue a conversation in one chat. **Queue** waits for the current turn to finish. This is the default. Choose **Steer or start** to reach an agent that stays in one long turn. It sends the prompt to the active turn if the agent can accept it without interrupting work. It queues the prompt during approvals, questions, compaction, or a queue pause. Both modes start a turn if the chat is idle. Web and desktop show **Queued** while the prompt waits.
- **Quiet runs**: A successful run with no reply (for example, a check that found nothing) moves its chat to Done without a completion alert, even if the chat was active. The chat stays if, for example, it is pinned, snoozed, has automatic done turned off for that chat, watches a pull request, or waits on you or on work. If that changes later, the earlier check does not mark it as done. A chat that stays keeps an earlier result you have not opened marked **Done**. A reply, a failure, or a question works as usual.
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). A public URL requires a [T3 Connect](./remote-access.md) tunnel; click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Offline delivery**: By default, offline computers return an error. Enable **Settings → Sharing & access → Hold webhooks while offline** to buffer T3 Connect webhooks for up to 24 hours, and optionally set **Skip requests older than** on the task.
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.
