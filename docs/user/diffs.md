# Diffs and workspace files

Inspect changes, browse or edit workspace files, and send line-specific feedback directly to your agent without leaving the chat.

## Diff pane

Open the Diff pane in the right panel (web and desktop) and choose a source from the source picker:

- **This chat**: What this chat changed, also when a command changed the file. This is where the panel opens, and the number on the panel's button counts these files. If two chats changed the same file at the same time, both show it and the panel names the other chat.
- **All changes in the folder**: Everything in the working tree that is not committed, whoever changed it.
- **Turn changes**: Files edited, committed, or conflict-resolved by a specific turn (excludes unrelated files brought in by `git pull`/`merge`/`rebase`).
- **Branch**: Full branch comparison against your base branch.
- **Commits**: Inspect up to the newest 100 local commits individually.

In [multi-repo projects](./multi-repo-projects.md), use the repository picker beside the source picker to filter by repository.

- **Find in diff**: Click into a diff and press `mod+f` to search across all loaded files (automatically unfolds matching files; `Enter` / `Shift+Enter` navigates matches).

## Add a result to the project

A chat with its own copy of the project shows **Add to project** above its changes. The same action is in the chat's menu and in the search field, and it works on a phone.

- The arrow beside the button chooses **As changes** or **As one commit**. Fox keeps your last choice. Git hooks do not run for that commit; Fox names the ones it left out.
- Your own uncommitted changes, what you staged and your stashes stay as they are.
- Fox checks first whether the result fits. If it does not, nothing is written and the panel names the files. **Let the agent fit it** puts the project's present files into the copy, and the agent solves the rest there. Then the button is ready again.
- **Undo** takes exactly this result out again. If someone changed the same lines since, Fox leaves the folder alone and names those files.
- **Remove the copy** deletes the chat's copy once nothing in it is missing from the project.

Keeping the winner of a race uses the same way in, and the same way back. A result from a helper goes to the chat that asked for it when that chat has its own copy, and to the project folder otherwise.

Changes inside a submodule or another repository within the project stay in the copy, and Fox names them. The project must be a Git repository.

## Two agents in one project

When an agent already works in the project folder, a new chat starts in its own copy. The workspace choice below the message field shows it, for example **New folder copy with your 3 changed files**, and one click changes it back to the project folder. The copy starts with the files as they are now, uncommitted ones included. Races start the same way, so you never have to commit first. To choose for a project or a computer, use **Settings → Agent defaults → Work in**: the project folder, a new folder copy, or the project folder with a copy when another agent works there.

When two chats change the same lines, a mark appears in their sidebar rows and one line in the chat. Select it to see which chats and what each one changed; **Changes** lists them too. The mark goes away once a chat's result is added or undone and the chat is idle.

## Review by importance

Select **By importance** in the header of the Diff pane, **Review changes** in Ready, or **Review changes by importance** in the command palette. Fox splits the change into parts and shows one at a time:

- **Look here first**: a changed condition, value or call, a removed check, callers that did not change, code that no test reaches, and code that deletes data or handles permissions, payments or data formats. Each part shows its reasons. Parts that follow from another one stand below it.
- **Other changes**: everything else that a person should read.
- **Mechanical**: moves, renames, spacing, generated files and lock files, folded into one line. Fox repeats the move, rename or spacing change itself and folds the part only when the result is equal.

Below a part you see callers that did not change, its tests, whether the last test run in the chat came after the last edit, and files that usually change with it. **Show the moment** goes to the step of the chat that wrote the part.

| Key       | Action                               |
| --------- | ------------------------------------ |
| `J` / `K` | Next or previous part                |
| `V`       | Looked at                            |
| `C`       | Comment, sent with your next message |
| `U`       | Undo this part                       |

On a phone, swipe sideways or use the arrows. Fox remembers what you looked at. After an edit, only the changed parts are open again.

With FoxDB, callers and tests come from the code index. Without it, Fox compares names and text and says less.

## Undo a change

In changes against a branch, uncommitted changes and turn changes, you can take back one block, one file or one part:

- Point at a changed block, or tap it, and select **Undo**. A right click offers the same.
- Select the undo button in a file header for the whole file or one of its blocks.

**Restore** brings the change back. If the file changed at this place since then, Fox writes nothing and says so. Commits and binary files cannot be undone here.

## Workspace files

Open files from agent file links, the file picker, or the Diff pane to read or edit them (editing over a remote connection requires `filesystem:write`).

On web and desktop, a file link in the chat opens in a dialog, so the right panel keeps what it was showing. **Open in panel** moves the file beside the conversation, and folder links always open there. To open files in the panel every time, change **Settings → Chat → Open file links in**.

- Supports syntax-highlighted code/JSON, rendered and raw views for Markdown, HTML, CSV, and TSV, PDF previews, and ZIP browsing. Large files open automatically when the app runs on that same computer. If a remote file exceeds the preview download limit, select **Load anyway**.
- Files outside the workspace open read-only.
- Edits save on their own. If an agent changes the same file while you edit it, Fox keeps both texts and asks which one to use.

## Inline review comments

Select lines in any diff or workspace file to leave a review comment. Comments attach to your composer as inline context chips so you can collect feedback across multiple files and send it to the agent in one message.

## Diff settings

Configure defaults in **Settings → Chat**:

- **Diff layout**: Unified (stacked) or split (side-by-side).
- **Diff colors**: Standard or colorblind-friendly palettes.
- **Hide whitespace changes**: Ignore whitespace-only edits.
- **Default diff file state**: Expanded or collapsed by default.
- **Open pull requests and changes panels proactively**: Automatically open relevant panels when turns finish.
- **Open pull requests and issues in Fox**: Open pull request, issue, and local commit links inside Fox. Turn off to open them like any other link (`Cmd/Ctrl+Click` opens in your default browser either way).
