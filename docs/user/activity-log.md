# Activity log

The activity log shows what an agent is doing during a turn—shell commands, file edits, searches, and tool calls—as expandable summaries in the conversation.

## Choose how much to show

Pick a level for one chat from the menu beside its title, or type its name, such as "answer first", in the command palette. `Ctrl+O` on a Mac, or `Ctrl+Alt+O` elsewhere, steps through the levels. Earlier messages change too, and the line at the top stays in place.

**Settings → Chat → Chat detail** sets the level of every chat without a choice of its own. To make a chat follow Settings again, pick the level that Settings has. Choices are kept on this device or browser.

| Level                      | What a chat shows                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Answer first** (default) | Folds the steps between two answers into one line. Failed steps stay in view.                                                                              |
| **Every step**             | Shows thinking as it arrives and each step on its own line, with its result and time. Edits show their changes; a running command shows its newest output. |
| **Full output**            | Opens every step, with full thinking, tool inputs and output.                                                                                              |

Select **Worked for…** above a turn to fold or open that turn. In **Every step**, a finished thought folds to its first sentence. Select it to read the full thought. While a turn runs, the line below the activity shows elapsed time, the model, reported context tokens, and the stop shortcut. Before model activity arrives, Fox shows that it is waiting.

## Terminal look

On web and desktop, steps look like the agent's own terminal: a `$` before each command, code type and tight rows. A running command shows its newest lines as they arrive. Select **earlier lines** to open all of its recent output. In **Every step**, a finished command keeps its exit result and last three lines. Failed commands keep a longer excerpt. Select a command to see more.

Claude Code, Codex, OpenCode, Cursor, GitHub Copilot and Pi send output while a command runs. Some other agents send it only in larger parts or at the end. Fox then shows the command and its time. Claude Code on Windows sends output only at the end.

To go back to the plain look, turn off **Settings → Appearance → Terminal look**. **Monospace messages**, beside it, sets messages and thinking in the code font too.

To see one chat as a full terminal transcript, choose **More → Terminal view** in the menu beside the chat title. It opens every step and lasts until you turn it off or reload Fox.

**Open in program** opens a saved session in its agent’s terminal. Use **Continue in Fox view** to switch back. Wait for the current reply to finish or stop it before switching. Claude Code, local Codex, and compatible OpenCode and DeepSeek sessions can switch.

## Inspect tool calls

- In **Answer first**, expand a summary group on web and desktop to inspect commands, tool inputs, status, and exit codes.
- Expand an individual tool call to view its output. Running commands stream live, showing the most recent output for long logs.
- Select **Open diff** on a file change to review the edit.

## Hide tool calls

Configure **Settings → Chat → Activity → More → Tool calls in chat** (web and desktop) or **Settings → Appearance → Tool calls in chat** (mobile) to reduce noise in the conversation. This setting applies per device or browser.

| Mode                   | Behavior                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Show all** (default) | Shows all tool calls and summaries.                                                                                                                       |
| **Hide successful**    | Shows a call while it runs and keeps it only if it fails.                                                                                                 |
| **Hide all**           | Hides every tool call and shows **Waiting for the model** between replies.                                                                                |
| **Zen**                | Also hides intermediate agent messages, showing only your prompt and the agent's final reply once the turn ends (plus any reply finished before a steer). |

Approvals, questions, and errors are always shown. On web and desktop, opening Find temporarily reveals hidden intermediate messages.

## Screen reader announcements

On web and desktop, configure **Settings → Chat → Screen reader announcements** to hear turn progress for the open chat (per device/browser):

- **Status only**: Announces when a turn starts, needs approval or input, and finishes.
- **Status and messages**: Also reads intermediate agent messages once complete (long messages are truncated). The final reply is not read automatically so you can read it yourself after hearing **Done**.
- **Everything**: Adds the current step (such as the command running); rapid steps may be skipped for newer ones.

Agent reasoning text is never read. Announcements follow actual agent activity regardless of **Tool calls in chat**.

### Screen reader window title

Turn on **Settings → Chat → Screen reader window title** to prefix the window title with the open chat's status (**Working**, **Needs approval**, or **Needs your input**), chat title, and project name. The status prefix clears when the turn ends.

> Note: This title is visible in your taskbar, window switcher, and shared screens, and time trackers that group by window title will count each status separately.

## Workspace tabs

On web and desktop, choose **Settings → Chat → Window layout → Tabs** to keep the chats you visit in tabs for their project. Closing a tab leaves the chat and its agent running. Use **Reopen tab** to restore the last tab you closed. Choose **Classic** to return to the original window.

Use **Split** to open one pane beside the chat. Pick a different view to replace it, or pick the same view again to hide it. On narrow windows, select the chat tab to return to the chat. You can pin an available pane to the tab bar from **Settings → Chat**. A pinned pane opens when you select it.

The command palette can open another chat beside the current one, split down, or zoom the focused pane. On a command row, hold Command on macOS or Control elsewhere and click to open its full output beside the chat.
