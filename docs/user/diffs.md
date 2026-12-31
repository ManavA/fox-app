# Diffs and workspace files

Inspect changes, browse or edit workspace files, and send line-specific feedback directly to your agent without leaving the chat.

## Diff pane

Open the Diff pane in the right panel (web and desktop) and choose a source from the source picker:

- **Turn changes**: Files edited, committed, or conflict-resolved by a specific turn (excludes unrelated files brought in by `git pull`/`merge`/`rebase`).
- **Uncommitted**: Current working-tree changes.
- **Changes**: Full branch comparison against your base branch.
- **Commits**: Inspect up to the newest 100 local commits individually.

In [multi-repo projects](./multi-repo-projects.md), use the repository picker beside the source picker to filter by repository.

- **Find in diff**: Click into a diff and press `mod+f` to search across all loaded files (automatically unfolds matching files; `Enter` / `Shift+Enter` navigates matches).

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

- Supports syntax-highlighted code/JSON, rendered and raw views for Markdown, HTML, CSV, and TSV, PDF previews, and ZIP browsing. Large files open automatically when the app and environment run on the same machine. If a remote file exceeds the preview download limit, select **Load anyway**.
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
