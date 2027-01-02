# Keyboard focus

Navigate Fox's workspace, sidebar, and settings entirely from the keyboard on web and desktop. See [Keybindings](./keybindings.md) to customize shortcuts.

## Move between workspace areas

Press `F6` or `Shift+F6` to cycle between visible workspace areas—the Chats sidebar, conversation, composer, and open panels (or the section list and content pane in Settings). Each area remembers its last focused control, and hidden areas are skipped.

In a web browser, plain `F6` may focus the browser toolbar. Use `mod+F6` and `mod+Shift+F6` instead (`Cmd` on macOS, `Ctrl` elsewhere), or run **Focus Next / Previous Workspace Area** from the command palette.

## Browse chats and settings

- `Tab`: Moves through each chat row and its actions.
- `Up` / `Down`: Moves between chats (or Settings sections) without opening them.
- `Enter`: Opens the focused chat or toggles a group.
- `Right` / `Left`: Expands and collapses groups.
- `F2`: Renames the focused chat.
- `Shift+F10` (or Context Menu key): Opens the focused chat's menu (`Esc` closes it).

## Leave a page

Usage, Settings, Scheduled tasks, Memory, Bots, Pull requests and Issues open from the sidebar. Click a tab, a chat or **New chat** to leave such a page, or press `Esc`. In a text field, the first `Esc` leaves the field and the second one the page. In **Memory**, **Make a Bot**, a Bot's routine and a scheduled task, your text is still there when you come back; **Cancel** discards it. Usage, Settings, Scheduled tasks, Pull requests and Issues also close with the button that opened them.

## Focus behavior

- Closing the command palette returns focus to the composer in chat (or the previous control elsewhere).
- While the command palette or model picker is open, number shortcuts select its entries instead of switching chats.
- If you resume typing in the composer while a terminal is starting, the composer keeps focus when the terminal finishes loading.
