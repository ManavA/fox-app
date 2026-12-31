# Terminal

Fox includes integrated terminals running on the environment's host machine, with persistent scrollback across reconnects.

## Choose a shell

Set `T3CODE_TERMINAL_SHELL` in the T3 server's environment to an executable name or full path (no quotes or arguments) to override the platform default shell for new terminals. This does not affect agent commands or project setup/settle scripts.

Example for Git Bash on Windows (PowerShell, then fully quit and reopen Fox):

```powershell
[Environment]::SetEnvironmentVariable('T3CODE_TERMINAL_SHELL', 'C:\Program Files\Git\bin\bash.exe', 'User')
```

> Note: Use `bin\bash.exe`, not `git-bash.exe`. Remove with `$null` to restore the default.

## Links that open a browser

When a command in a terminal on a Linux host opens a web page, such as `gh auth login --web` or a dev server's `--open`:

- **Desktop app on that host**: the page follows **Open links in** (**Settings → Browser & devices**), which picks your default browser (the default) or a new tab in the chat's built-in browser.
- **Other hosts**, such as a server started with `fox-app` on a headless or remote machine: the page opens as a new tab in the chat's built-in browser, so you see it on web and mobile.

Pages that aren't `http` or `https`, such as local files, open in the host's default browser. Fox also prints the URL in the terminal, unless the command hides that output, so you can open it yourself if no page appears.

A `BROWSER` you set is kept, even an empty one. You can set it in your shell profile, in the environment that launches Fox, or in a provider instance's environment. If a provider instance removes `BROWSER`, it stays removed. Not available on Windows or macOS, or when the Fox data folder path has spaces or quotes. There, commands open pages as before.

## Find terminals and manage tabs

Open the command palette and search for a terminal name, program,
project, or folder. Choose a result under **Terminals** to open it and give it keyboard
focus. Results include connected computers you show in the sidebar.

On web and desktop, right-click a workspace tab or press Shift+F10 on it for **Rename**, **Mark as unread**,
**Mute**, and **Close**. On a narrow screen, open **Workspace tabs** to act on the current tab.
Search for the same actions in the palette to use them on
the current tab. Clear a terminal name to return to its automatic name. After **Close
others**, **Reopen tab** restores the closed tabs together in their original order.

Muting suppresses sounds and system notifications on this device. A muted chat also
mutes its terminals and subagents. Status marks and the **Needs you** list still update.
The two native phone apps receive their notifications from the server.

## Scrollback and navigation

Each terminal keeps up to **5,000 lines** and **8 MiB** of scrollback on the server. For up to 50,000 lines, use **Settings → Appearance → Terminal history**. A terminal takes the value in force when it opens, and more lines use more memory. The mobile apps load the latest 512 KiB.

| Action                     | macOS                              | Windows / Linux                              |
| -------------------------- | ---------------------------------- | -------------------------------------------- |
| Scroll page up/down        | `Shift+PageUp` / `Shift+PageDown`  | `Shift+PageUp` / `Shift+PageDown`            |
| Jump to start / latest     | `Cmd+Shift+Home` / `Cmd+Shift+End` | `Ctrl+Shift+Home` / `Ctrl+Shift+End`         |
| Select all retained output | `Cmd+A`                            | `Ctrl+Shift+A` (`Ctrl+A` stays shell home)   |
| Find                       | `Cmd+F`                            | `Ctrl+F` on Windows, `Ctrl+Shift+F` on Linux |
| Clear screen and history   | `Cmd+K`                            | Right-click → **Clear screen and history**   |
| Paste                      | `Cmd+V`                            | `Ctrl+V` on Windows, `Ctrl+Shift+V` on Linux |
| Previous / next command    | `Cmd+Up` / `Cmd+Down`              | `Ctrl+Shift+Up` / `Ctrl+Shift+Down`          |
| Next / previous terminal   | `Cmd+Shift+]` / `Cmd+Shift+[`      | `Ctrl+Alt+]` / `Ctrl+Alt+[`                  |
| Full-size pane on or off   | `Cmd+Shift+Enter`                  | `Ctrl+Shift+Enter`                           |

Every terminal action is also in the command palette, under **Terminal**. In a terminal, open the palette with `Cmd+Shift+P` on a Mac or `Ctrl+Shift+P` elsewhere; `Ctrl+K` goes to the shell. It acts on the terminal you were in, or else on the one you see. To change the keys, use **Settings → Keyboard shortcuts**.

Find marks every match and counts them; Enter and Shift+Enter step through them. In a full-screen program such as an editor, `Cmd+K` only makes the program draw its screen again. `Ctrl+L` clears the screen and keeps the history.

On iOS/iPadOS, long-press the terminal to paste or choose **Select Text**.

## Command marks

On web and desktop, a small bar sits beside each command you ran: short and green when it passed, tall and red when it failed, gray while it runs. Right-click a command or its output to use:

- **Copy command output**: copies only what that command printed.
- **Send command to chat**: adds the command and its output to the composer.

Marks work in `zsh`, `bash` 4.4 or later, and `fish`, on macOS and Linux, and they come back with the scrollback after a reconnect. `/bin/bash` on macOS is too old for them. Fox loads a small script when it starts the shell and never edits your shell files. If your shell already sends its own marks (OSC 133), Fox uses those.

When a command that ran for 10 seconds or more ends in a terminal you are not looking at, Fox tells you whether it finished or failed. It follows your choices in **Settings → General → Notifications**, on web and desktop.

To turn this off, use **Settings → Appearance → Command marks**. Terminals that are already open keep the script until you restart them.

## Status from programs

A program can tell Fox what it is doing. Claude Code and Codex do this by themselves, and so does OpenCode. The icon of the terminal's tab and the terminal icon on its chat in the sidebar then show it:

| Color | Meaning                                                                 |
| ----- | ----------------------------------------------------------------------- |
| Teal  | Working. The name above the terminal adds a percentage if there is one. |
| Amber | Needs you: a permission, an answer or a sign-in                         |
| Green | Done                                                                    |
| Red   | Failed                                                                  |

Point at the icon in the sidebar to read what the program says, and click it to open that terminal. "Done" and "Failed" go away when you type in the terminal or the program reports something new.

When a program asks for you, finishes, fails, sends a notification or rings the bell in a terminal you are not looking at, Fox tells you, with your choices in **Settings → General → Notifications**. A program can raise at most one alert every few seconds.

Programs report with these terminal sequences: OSC 7501 for status, OSC 9;4 for progress, OSC 9, 99 and 777 for notifications, and the bell. The host's server reads them, so a terminal that no window shows still reports.

## Splits

On web and desktop, a terminal tab starts with one pane. **Split Terminal** opens a second terminal beside it. Next to a chat it opens below instead if each side would have fewer than 80 columns. **Split right** and **Split down**, in the command palette or by shortcut, always do what they say.

- Drag the line between two panes to resize them, or select it and use the arrow keys.
- **Full-size pane on or off** lets the pane you are in fill the tab. The others keep running behind it.
- When you close a pane, its neighbor takes the space.
- With more than one terminal, each pane shows its name and its running program or folder. The highlighted name is the pane that receives the keys.
- **3 terminals** (the number changes) lists the terminals of every tab. On a wide window you can pin the list. A full-size pane hides it.

A tab holds up to four panes; after that, a split opens a new tab. Fox keeps your layout when you restart it. A tab from an older version that has more panes keeps them all.

To move between panes, search the command palette for **Focus pane left**, **Focus pane right**, **Focus pane up**, or **Focus pane down**. In a workspace tab, these commands also reach chat, files, and previews. A full-size pane stays full size as you move. Set a shortcut for each direction in **Settings → Keyboard shortcuts**, or [enable a prefix key](./keybindings.md#terminal-prefix).

Drag a terminal by its name. When the name is hidden, hold **Command+Shift** on macOS or **Ctrl+Shift** on Windows and Linux, then drag inside the pane. Drop on a highlighted side to move the pane there, in the center to swap, or on the tab bar or the number of terminals to open the pane in its own tab. To bring in a terminal from another tab, open the list and drag its name. Press **Esc** or drop outside to cancel. Programs keep running while you drag.

The palette also offers **Swap with next pane**, **Move pane to new tab**, and **Make panes equal**. Three panes in a row get a third of the row each. You can assign keys to these commands too.

## One terminal on several devices

Use **Open on another device** in the terminal toolbar to open that terminal in another browser. **Watch only** lets the device read chats and see terminal screens and scrollback on the host. Choose **Allow terminal control** for a device you trust to open, type in, and close those terminals. If the terminal has closed, open the chat to find its other terminals.

On a shared terminal you can operate, Fox shows which device last typed and when the terminal follows another device’s size.

A terminal has one size, even when several devices show it. The first computer that opened it decides. Every other device shows that size, and you scroll to see the rest. To fit the terminal to your own window, select **Use my size** in its corner. When the device that decides closes the terminal, another one takes over: a computer before a phone or tablet, and the one that has been open longest first. The phone apps cannot scroll sideways in a terminal yet. While one shows the terminal, the size stays small enough for it.

## Names and folders

A terminal's tab shows the title its program sets, or else the program's name. To choose the name yourself, double-click it, or right-click it and pick **Rename**. If the drawer has only one terminal and shows no name, use **Rename** in the command palette under **Terminal**. Your name stays until you close the terminal. Clear it to go back to the automatic one.

When you close a terminal, Fox offers **Undo** for 10 seconds. Until then its program keeps running, and undo puts the terminal back in its tab or split. After that the program stops and the history is deleted. If you quit or reload Fox in those 10 seconds, the terminal stays open. A terminal whose shell has ended closes without the offer.

Fox asks before closing only when a program runs in the terminal, or when it cannot tell. To turn the question off, use the terminal close confirmation in **Settings → General**.

A new terminal or split starts in the folder that the active terminal is in. This works in `zsh`, `bash` and `fish` with [command marks](#command-marks) on, and in any shell that reports its folder (OSC 7). In other cases, and if the folder is gone, it starts in the chat's folder. While the active terminal is on another computer through `ssh`, the new one starts in the folder where you ran `ssh`.

## After a restart

When Fox restarts, terminals that stopped reopen with their text in their last folder. If a folder is gone, Fox reopens the terminal in the chat's folder and says so.

If a command was running, a line above the terminal names it, such as "`pnpm dev` was running". Select **Run again** to start it, or close the line. Fox never starts it by itself. The line also goes when you type or run something else. It needs [command marks](#command-marks). Agents, commands typed with a leading space, and commands that take several lines or are very long are not offered.

A Codex, Claude Code or other agent that you opened from **New tab** comes back as that agent, with the same conversation. One without a message starts afresh. If Fox cannot find the conversation, the tab says so and offers **Start again**, which begins a new one. An agent that you started by typing its name does not come back; the terminal says that it was running.

Fox keeps the folder and the command next to the terminal's history on the server and deletes them with it.

### Keep terminals running

Turn on **Settings → Maintenance → Keep terminals running when Fox restarts** to let normal shells, and the commands in them, go on while Fox restarts. It is off by default and set per computer.

| What happens                             | Shells | Agents in a terminal                  |
| ---------------------------------------- | ------ | ------------------------------------- |
| Fox updates or crashes                   | Go on  | End, and come back as described above |
| You quit Fox and choose **Keep working** | Go on  | Go on, except the first time          |
| You quit Fox without **Keep working**    | End    | End                                   |

Turning the switch on or off affects only terminals that you open afterwards. It never ends a running one: a terminal opened while it was on goes on through restarts after you turn it off, and one opened before you turned it on ends at the next restart.

This works on macOS and on Linux 6.5 or later. It is not available on Windows, or where Fox itself runs restricted, such as in some containers. The switch is then off and says why.

## Paste, drop and the Option key

On web and desktop, Fox asks before it pastes text with line breaks or control characters, because the program could run each line as it arrives. It shows the text first. It does not ask when the program takes a paste as one block, as most shells and agents do. To turn the question off, use **Settings → Appearance → Paste confirmation**.

Paste a picture or drop files on a terminal to insert their paths, quoted for the shell. Fox never presses Enter for you. If the clipboard also has text, Fox pastes the text.

- Dropped files that are already on the terminal's computer are not copied: their own paths go in.
- Pasted pictures, and files for a terminal on another computer, are uploaded first. A line in the pane shows the progress and **Cancel**. All paths go in together when the last file has arrived. The files stay until you delete the chat.
- If the program ends or changes during the upload, Fox inserts nothing and offers to copy the paths.
- Folders work only in a terminal on this computer.

The phone apps do not take pasted or dropped files in a terminal yet.

## Write a long message

**Write message** in the command palette or the terminal's right-click menu opens a text field at the bottom of the pane. Write as many lines as you need, attach files, then send it as one block to the program. **Insert without sending** leaves Enter to you. `Esc` closes the field and keeps the draft until you send it or close the terminal.

On macOS, Option types characters such as å. To use it for Alt shortcuts in terminal programs, choose one or both Option keys in **Settings → Appearance → Option as Alt**.

## Let agents use your terminals

An agent in a chat with [Full access](./permission-modes.md) can use the terminals of its own chat: list them, open one, read the output, type, and wait for a command to finish or for some text to appear. You see the same terminal and can type in it too. Ask, for example, "start the dev server in a terminal and watch it for errors".

Agents cannot use the terminals of other chats. Chats with less than Full access, and work that a linked environment started, get no terminals.

## Control terminals from scripts

A program running in a Fox terminal can use `fox-app terminal` to start and talk to another program in the same chat. The chat must use [Full access](./permission-modes.md).

For example, an agent can start OpenCode in a pane to its right, send a task, and wait for a result or question.

```sh
worker=$(fox-app terminal open --split right --name "Review" -- opencode)
fox-app terminal send "$worker" "Review the current diff and report any regressions." --enter
fox-app terminal wait "$worker" --for needs-you,done,failed --timeout 10m
fox-app terminal read "$worker" --lines 30
```

Wait for the worker's prompt before sending if it needs time to start. Web and desktop place split panes beside the current terminal. Mobile shows terminals one at a time. See the [terminal CLI reference](./cli.md#terminal-commands) for the other commands and wait exit codes.

## Quick terminal

The desktop app can drop a terminal over whatever you are doing. Set a shortcut in **Settings → Appearance → Quick terminal**; it is off until you do. The shortcut works in every app while Fox runs, and pressing it again hides the terminal.

The terminal opens in the project of the chat you have open, or else in your most recent project. Each project keeps its own, and it keeps running while hidden. Type `exit` to end it.

Works on macOS, Windows and Linux with X11. Wayland does not let an app place its own windows, so the setting is off there. If you closed the main window, the shortcut opens Fox first; press it again for the terminal.

## fish shell

Fox launches `fish` with `no-query-term` to avoid startup delays, which overrides universal `fish_features`. To keep custom flags or re-enable `query-term`, export `fish_features` in the environment that launches Fox.
