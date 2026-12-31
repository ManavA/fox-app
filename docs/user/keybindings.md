# Keybindings

Customize keyboard shortcuts in **Settings → Keyboard shortcuts** on web and desktop. That page lists every available command ID and default binding.

To free a default shortcut, choose **Unassign** from its row menu (**Reset to default** restores it).

> Note: `mod` means `Cmd` on macOS and `Ctrl` on Windows and Linux.

## Common composer shortcuts

| Action                      | Default         | Notes                                                                                                                                  |
| --------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Start / finish dictation    | `mod+shift+d`   | `Esc` discards. See [Voice input](./voice-input.md).                                                                                   |
| Opposite queue/steer action | `mod+Enter`     | Uses the non-default follow-up behavior while a turn runs.                                                                             |
| Start chat in background    | `mod+Alt+Enter` | Also `mod+Enter` in a new chat; opens a fresh draft immediately.                                                                       |
| Send and go to next chat    | `mod+Enter`     | In an idle chat; stays for a draft begun during a turn, queued messages, or background work. Add `Shift` if sending needs `mod+Enter`. |
| Send first queued message   | `Ctrl+Enter`    | Empty or unfocused composer on Windows/Linux, or once stopped; `mod+Shift+Enter` also works while typing. Steers, or starts a turn.    |
| Pick model                  | `mod+shift+m`   | `mod+shift+up/down` switches providers inside the picker.                                                                              |
| Pick host / computer        | `mod+shift+h`   | Bind **Composer: Cycle Host** to step without a menu.                                                                                  |
| Pick effort                 | `mod+shift+e`   | Use `ctrl+shift+,` to decrease effort or `ctrl+shift+.` to increase it without opening the picker. Use Control on Mac too.             |
| Pick permissions            | `mod+shift+a`   |                                                                                                                                        |
| Pick workspace mode         | `mod+shift+x`   | `mod+shift+l` reuses the previous folder copy directly.                                                                                |
| Pick Git branch             | `mod+shift+g`   |                                                                                                                                        |

Configure whether `Enter` sends or requires `mod+Enter` in **Settings → Chat → Send shortcut** (`Shift+Enter` always inserts a newline).

In the model picker, use `Left`/`Shift+Tab` to move to the provider list, `Right` to return to search or move into effort levels, and `Up`/`Down`/`Enter` to select.

## Copy pull request and chat references

- `mod+shift+c`: Copies the open PR's URL (or copies a chat chip link when no PR is open).
- `mod+shift+k`: Copies the open PR's `#number`.

Remap under **Copy Link or Chat** and **Copy Number** in **Settings → Keyboard shortcuts**.

## Find

- **Current chat** (`chat.find`, default `mod+f` outside terminals/previews): Searches all messages and plans in the chat (requires an up-to-date server). Use `Enter` / `Shift+Enter` to step through matches and `Esc` to close.
- **Diffs** (`mod+f` inside a diff or PR Code tab): Searches all loaded files in the diff, unfolding matching files. Not configurable. Very large uncommitted diffs only search files loaded so far.
- **PDF** (`preview.find`, default `mod+f`): Search the loaded document with the PDF pane focused. Press Esc to close Find.
- **Browser page** (`preview.find`, default `mod+f` in a desktop browser tab): Searches the open page. If a page handles `mod+f` itself, use the browser's **⋮** menu. Not supported in web clients or streamed browser tabs.

## Chat detail

`chat.steps` opens and closes [the steps of the latest turn](./steps.md). The default is `mod+alt+s`, outside terminals.

`chat.cycleDetail` steps the open chat through **Answer first**, **Every step** and **Full output**, which set [how much of an agent's work a chat shows](./activity-log.md#choose-how-much-to-show). The default is `ctrl+o` on a Mac and `ctrl+alt+o` elsewhere, outside terminals.

## Terminal prefix

In the web or desktop workspace, choose **Ctrl+B** or **Ctrl+Space** under **Settings → Keyboard shortcuts → Terminal prefix key**. It starts **Off**. In a terminal, press the prefix and then a key from the table. Pause for about half a second or press **?** to see the keys in the pane.

| Key after the prefix             | Action                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------ |
| Arrow keys or `h`, `j`, `k`, `l` | Focus the pane on the left, below, above, or right using the corresponding arrow or letter |
| `z`                              | Toggle full size                                                                           |
| `p` / `n`                        | Previous / next workspace tab                                                              |
| `1` through `9`                  | Jump to a workspace tab by position                                                        |
| `s` / `%`                        | Split right                                                                                |
| `"`                              | Split down                                                                                 |
| `c` / `,` / `x`                  | New / rename / close workspace tab                                                         |
| `[`                              | Copy mode                                                                                  |
| `?`                              | Show key hints                                                                             |

Press **Esc** to cancel. An unrecognized key also cancels the sequence. Press the prefix twice to send it to the program, for example when using tmux.

Assign direct shortcuts for **Focus pane left**, **Focus pane right**, **Focus pane up**, and **Focus pane down** in **Settings → Keyboard shortcuts**. Focus moves to a pane that shares an edge. At the edge of the layout it stays where it is. See [Terminal splits](./terminal.md#splits) for the commands to move and resize panes.

## Hardware keyboards on iPad and Android

- **iPad**: `Cmd+1`–`Cmd+9` open the first nine visible chats. Hold `Cmd` to see each chat's number; the numbers stay put until you let go, even if new activity reorders the list. `Cmd+K` opens the command palette (prefix with `>` for actions only); `Cmd+Shift+H` cycles host on a new chat. `Return` sends (`Shift+Return` for newline; `Cmd+Return` for opposite follow-up). Change Return behavior in **Settings → Keyboard**.
- **Android**: `Ctrl+1`–`Ctrl+9` open chats the same way, and holding `Ctrl` shows their numbers. Same composer Return behavior using `Ctrl` instead of `Cmd`. The on-screen keyboard's Return always inserts a newline.

## Edit the configuration file

Keybindings are stored on that computer at `~/.fox/userdata/keybindings.json` as a JSON array:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

New default bindings are added on startup without overwriting customized commands. Invalid rules are ignored; an unparseable file falls back to defaults.

### Rule shape and key syntax

Each rule requires `key` and `command`, plus an optional `when` condition. Project scripts use `script.{id}.run` (e.g. `script.test.run`).

Join modifiers and keys with `+` (`mod`, `cmd`/`meta`, `ctrl`/`control`, `alt`/`option`, `shift`).

### When conditions

Available context keys: `terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`, `draftThreadRoute`, `turnRunning`, `composerEmpty`, `editableFocus`, `isMac`, `isWeb`, `isDesktop`. Unknown keys evaluate to `false`.

Combine with `!`, `&&`, `||`, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

> Tip: `mod+1`–`mod+9` default to `isDesktop` so they don't hijack browser tabs. Remove that condition in Settings if you want chat jumps on web.

## Precedence

The last matching rule in `keybindings.json` wins, even across different commands. Place more specific rules after general ones.

## Commands with special behavior

- `thread.stop` (`Escape`): Interrupts the running turn when no dialog, menu, Find bar, or text input (except an empty composer) has focus.
- `thread.popout` (desktop only) opens the chat in its own window or returns it to the main window. Enable **Settings → Labs → Chat pop-out windows** and assign a shortcut to use it.
- `thread.regenerateTitle`: Regenerates the focused chat's title (unbound by default).
- `thread.saveAsSkill`: Opens **Save as skill** for the focused chat (unbound by default).
- `thread.previousTurn` / `thread.nextTurn` (unbound by default): Jumps to the previous or next prompt in the open chat, like the minimap arrows.
- `thread.toggleRead` (unbound by default): Marks the focused chat's latest result read or unread.
- `chat.citeSelection`: Cites the text selected in an assistant message, like clicking **Cite** (unbound by default).
- `thread.undo` (`mod+z`): Undoes recent sidebar actions (unpin, mark done, snooze, archive, discard draft) within 5 seconds, including consecutive actions of the same kind.
- `navigation.back` (`mod+[`) / `navigation.forward` (`mod+]`): Moves through visited pages.
- `mod+;` (`agent.nextNeedsYou`) opens the next agent that needs you: an approval, a question, or an error. `mod+shift+;` (`agent.peekNextNeedsYou`) shows it over the present page instead.
- On desktop, `Ctrl+Tab` (`thread.next`) and `Ctrl+Shift+Tab` (`thread.previous`) cycle through the sidebar in the same order as `mod+1` through `mod+9`. Browsers reserve these shortcuts for tabs.
- To switch by visit history, assign shortcuts to `thread.recent.next` and `thread.recent.previous` in **Settings → Keyboard shortcuts**. With a Ctrl shortcut, hold Ctrl to see the list, press Tab to move, then release Ctrl to open the selected chat. Press Escape to cancel.
- `chat.new` / `chat.newLocal` / `chat.newWithoutProject` (`mod+alt+n`): Start new chats using your [new-chat defaults](./thread-sidebar.md#start-a-chat) or [without a project](./thread-sidebar.md#start-without-a-project).

## Reserved and platform shortcuts

- `mod+w` (desktop) closes the focused terminal, the selected range of right-panel tabs, or the active tab if there is no range. On web, browsers intercept `mod+w`. Rebind `rightPanel.close` and `terminal.close` to a shortcut such as `alt+w`.
- `mod+shift+t`: Reopens the last closed panel tab (files, diffs, PRs, browsers, devices) in order. Browser tabs reopen as fresh sessions. Rebind on web if your browser intercepts it.
- Keep `!terminalFocus` when remapping shortcuts that shouldn't intercept terminal input. `sidebar.toggle` ignores `Ctrl+B` inside terminals so `tmux` keeps its prefix (`Cmd+B` still works on macOS).

## Desktop quit shortcut

`Cmd+Q` (macOS) or `Ctrl+Q` (Windows/Linux) defaults to **Hold** mode: hold for 1.2 seconds or press twice within 500 ms. Change this in **Settings → General → Confirmations → Quit shortcut** to **Direct** or **Double press**. Quitting from the application menu needs no hold or second press. The first time you quit, Fox may ask whether [agents keep working](./background-service.md#keep-agents-working-after-you-quit-fox).
