# Working with chats

Use a separate chat for each task. Choose **New folder copy** when a task needs its own Git branch and working directory; chats sharing a folder share its branch, so Fox blocks branch switches while one is running.

## Filter the chat list

On web and desktop, open **Projects** beside Search. If you have multiple computers, expand **All computers** and uncheck the ones you want to hide. This also hides their drafts and search results. Check **All computers** to show everything again.

The app remembers your choices on this device. New computers appear by default. If you hide the last computer that contains your selected project, the filter switches to **All projects**. If you uncheck every computer, the app remembers the project and restores it when you select a computer that contains it.

## Start a chat

- **Web and desktop**: **New chat** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing folder copy, choose **New chat in this folder copy** from the branch toolbar.
- **Mobile**: **New chat** uses the current, filtered, or last-opened project. Disable **Settings → General → Use last project** to pick every time.
- **Defaults**: New chats inherit your last mode. See [how Fox chooses the model](composer.md#custom-models-and-defaults).

### Start without a project

Chats don't require a project. Pick **No project** (or press `mod+alt+n` on web/desktop) to start a scratch chat in `~/.fox/scratch/<date>-<slug>-<id>`.

- Deleting a scratch chat leaves its folder on disk.
- Git branch, folder copy, and diff controls are hidden (and scratch chats are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the chat menu to make the folder a project in place. To start a repository, choose **Initialize Git** in [Git actions](./source-control.md#show-git-actions).

### Start in the background and multi-model runs

- **Background start** (web/desktop): Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new chat to submit it and immediately open another draft with the same workspace mode and base branch.
- **Send and go to next** (web/desktop): Press the same shortcut in an existing idle chat to send and open the next chat in the list. After the last chat, it opens a new chat. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`.
- **Same prompt, multiple models** (web/desktop, Git projects): `Shift`-click models in a new chat's model picker to select several. Sending starts a separate chat and folder copy for each model.

## Move a chat on the same computer

Choose **Move to project…** from an idle chat's menu or the command palette. The chat keeps its conversation and link. The next message runs in the destination project folder. Files stay in the folder where you left them.

If a turn fails because its workspace folder is missing, T3 pauses sending and shows recovery options at the end of the conversation. If you restore the folder yourself, use **Check again** to re-enable sending.

- **Change project folder** opens the folder picker on the chat's computer. Chats that use the project folder pick up the new path. For a chat in a missing folder copy, **Choose folder** changes that chat's workspace.
- **Continue without project** moves only this chat to an empty folder managed by Fox. Use **Move to project…** when you want to attach it to a project again.

## Sidebar layout and organization

- **Resize or hide** (web/desktop): Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back.
- **Drop files onto a chat** (web/desktop): Drag files from your computer onto any chat row to open it and attach them to its composer.
- **Pin and reorder**: Pin a chat from its menu or drag chats between **Pinned**, **Active**, and **Done** (or drag out of **Snoozed** to wake). On mobile, use **Arrange chats** or **Move up / Move down** in the chat menu. Custom order syncs across devices (requires an up-to-date server).
- **Undo** (web/desktop): Unpinning, marking done, snoozing, archiving, or discarding a draft shows a 5-second **Undo** toast (`mod+z`).
- **Titles**: Choose **Regenerate title** from a chat's menu, or customize title style in **Settings → Agent defaults → Text generation → Chat title instructions** (global or per-project).

### Working section (beta)

Enabled by default (**Settings → General → Working section**, per device). Unpinned chats that are actively running—or waiting on subagents, side chats, watched PRs, or monitors—collapse into a **Working** section below Active, and return to the top of Active when they finish, fail, or need input. Chats in a group (beta) stay with their group in Active or Pinned.

On web and desktop, drag a chat in **Active** to change its position. When a chat returns from **Working**, it goes to the top of **Active**. The other chats keep their order.

### Chat groups (beta)

Enable **Settings → Labs → Chat groups** for each computer. The setting belongs to the computer, so web, desktop, and mobile all follow it. A group keeps chats with a shared goal together in the sidebar. Its chats can be in different projects and on different computers.

**Add to group** and **Move to group** hide a group once all its chats are done. Reopen a chat to list the group again. Typing a listed group's name joins it. Typing the name of a group whose chats are done creates a separate group.

- **Add chats** (web/desktop): Open a chat's sidebar menu and choose **Add to group…**. When the menu has more organize actions, it is under **Organize**. In the dialog, pick a group, or type a name and click **Create group**. **Remove from group** takes a chat out.
- **Add chats** (mobile): Long press a chat and open **More** (iOS) or **More → Organize** (Android). **Add to group** lists the groups to join and **New group…**, which asks for a name. When there is no group to join, **Add to group…** asks for a name right away. For a chat already in a group, **More → Group** (iOS) lists the other groups, **New group…**, and **Remove from group**; on Android, **Move to group** and **Remove from group** show.
- **Add several chats** (web/desktop): Select the chats and right-click one of them. Choose **Add to group**, then pick a group or **New group…**. When there is no group to join, **Add to group…** opens the same dialog. In both menus, **Add** becomes **Move** when the chat, or any selected chat, is already in a group.
- **Start a chat in a group**: Choose **New chat in group** in the group's **⋯** menu. It opens a draft that joins the group when you send it. When the group's chats are in more than one project or on more than one computer, pick where the chat starts. The draft is separate from the project's normal new-chat draft.
- **Drag** (web/desktop): In **Pinned** and **Active**, drop a chat on a group's heading or between its chats to add it. Drag a chat out of the group to remove it. Drag the heading to move the whole group. In **Active**, groups list above ungrouped chats.
- **Chats an agent starts**: When a chat starts another chat, the new chat joins its group. If the first chat has no group, both join a new group named after it. This also applies to a chat started on a linked computer when both computers have the setting on. A fork joins the group of the chat you forked, and a chat with no group joins a new group with its first fork. Subagents, side chats, delegated tasks, and workflow steps do not join groups, and a chat one of them starts gets no new group. A chat you take out of a group stays out. If you take the first chat out, the next chat it starts joins a new group with it.
- **Ask an agent**: Agents can read each chat's group and add or remove chats, on this computer and on linked computers. Ask one to organize your chats, or schedule a task that keeps them organized. Agents can also choose an icon for a group.
- **What each row shows**: On web and desktop, grouped rows follow your sidebar row settings and show the provider icon without the model name. On mobile, rows show only the details that differ between the group's chats.
- **Collapse a group**: Click or tap its heading. Groups in **Snoozed** and **Done** start collapsed. On web and desktop, a collapsed group shows its most urgent chat status in place of the count. Mobile shows a status dot. Working and waiting chats take priority over unread results. The chat you have open stays visible. Each device remembers which groups you opened or closed.
- **Act on the group**: Right-click the group's heading or open its **⋯** menu (web/desktop), or long press the heading or tap its **⋯** (mobile). It ungroups the group's chats, or opens **Edit group** to change its name and icon. Pin, mark done, reopen, snooze, and wake act on the chats under that heading. **Unpin group** in **Pinned** unpins every pinned chat in the group, also chats in other projects and snoozed chats. Snoozed chats stay snoozed. A group with chats in more than one section has a heading in each. Each chat still has its own menu and hover controls. **Done** lists a large group one page at a time: a count such as **10+** means more of the group's settled chats are below **Show more**.
- **Order**: A group stays in place while its chats run, ask for input, or finish, also with the **Working** section on. The first chat in the group lists first, and new chats join below the others. Snoozed and done chats stay in their sections.
- **Snoozed groups**: A chat you add to a group whose open chats on that computer are all snoozed is snoozed with them, until the latest wake time set when it joins. Done and archived chats do not count, and a chat that waits on you stays awake.

While the setting is off for a computer, its chats list as normal chats on every device, and its agents cannot see or change groups. The chats keep their groups, which show again when you turn the setting on. A group with chats on several computers shows only the chats from computers that have it on.

Mobile cannot drag chats or add several selected chats to a group; use web or desktop for those. Chats on a computer with an older server cannot join a group until you update it. Rename and ungroup do not reach archived chats, or older done chats this device has not loaded.

### Organize the chat list

Choose the **View** button beside the search field, or **Settings → General → Sidebar**. The command palette has the same choices: type `group by date` or `sort by name`. Each device keeps its own choice (web and desktop).

- **Organize by**: **Status**, **Project**, **Date** or **One list**. Date uses the last activity, in the time zone of your device: Today, Yesterday, Last 7 days, Older.
- **Sort by**: **Last activity**, **Created**, **Name** or **By hand**. The menu lists only the orders that fit. Each way to organize keeps its own order. **By hand** lets you drag projects, or chats in one list. Dragging a project sets it, unless you chose another order.
- **Show**: finished chats, helper agents, projects without chats, and two lines per chat. The menu lists only the switches that change something.
- **Reset to default** shows once something was changed. The default is Status.

Chats that need you are always in **Needs you** at the top. Pinned chats stay above it, whichever way you organize the list. Folded sections are remembered for each way to organize. Finished chats stay in **Done**, also when it is hidden; Search still finds them.

### Status

This list shows at a glance which agent needs you. A new Fox starts with it. If you had Fox before, your own list stays. Chats from all your projects and computers go into four sections:

- **Needs you**: an agent waits for your approval or answer, has a plan ready, or stopped with an error. The second line says what it wants and how long it has waited, such as `Wants to run pnpm db:migrate  12m`. The longest wait is first.
- **New results**: finished, and you have not looked yet. The open chat stays here until you leave it.
- **Working**: running now. The second line is the newest real line from the agent: command output, the command, a thought, or the file it edits. It updates about once a second. Open a chat to list its active subagents under it, unless **Helper agents** is off.
- **Idle**: everything else. This section starts folded.

Pinned chats stay on top, and **Snoozed** and **Done** stay below. Rows keep their place while you move the mouse over the list. A usage limit that Fox will continue from by itself stays in **Working**.

When a worker asks, the chat that started it is in **Needs you** once, with the worker's name in front of the reason. That chat does not count as finished until the worker has its answer. The computer's name shows only while more than one computer is connected. The list, the alerts, the number on the app icon, `mod+;` and the bar at the top of a phone all follow the same rule. A snoozed chat stays out until its time, unless something new is asked there. If the computer of the first chat is away, the worker that asks is listed itself.

If the setup script of a new worktree fails, your message stays in the chat. Choose **Retry** in the setup card to run the script again. Fox then sends the message once.

Press `mod+;` to open the next agent that needs you, in any layout. It covers every project, also those the sidebar filter hides.

To answer without leaving your page, point at a row and choose the eye button, or press `mod+shift+;`. The chat opens over the right side with its chat, approvals, and composer. While the agent works, its newest line shows at the top. **Next** goes to the next agent that needs you, **Open** shows the chat as a page, and `Esc` closes it.

This list replaces project folders, chat groups, and your own order while it is on. Switch back to get them unchanged. The phone apps do not have it yet. The newest line needs an up-to-date Fox on the computer that runs the agent.

### Project

Active chats are in a folder for each project; Snoozed and Done stay below. The Working section and dragging chats to a new place are off. You can still drag a chat onto the composer (web/desktop), or onto another project's folder to open **Move to project…** with that project first. Pinned projects stay above unpinned projects.

On mobile, turn this on in **Settings → Labs**.

## Mark done, snooze, and archive

| Action        | When to use          | Effect                                                                                                                                                |
| ------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mark done** | Task is done for now | Moves to **Done**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).             |
| **Snooze**    | Defer until later    | Hides until wake time (chat keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                           |
| **Archive**   | Out of the way       | Leaves sidebar and search; lives in **Settings → Archived chats**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a chat, mark it done instead of archiving—archiving causes scheduled runs to fail.

### When chats become done

- **Chats become done by themselves**, even while your apps are closed. By default, the server marks a chat as done after 7 days of inactivity or when [its PR](#link-a-pull-request) merges or closes. Active work, pending questions or approvals, and background work the agent is waiting for prevent that. Configure rules in **Settings → Agent defaults** (per computer or **All computers**), including **Keep chats with a PR**. When an agent merges a PR or is woken by its merge or close, it can keep the chat open if work or a question for you is left.
- **Per-chat override**: Click the chat's title above the chat → **When a chat is done by itself → Never** to exempt a single chat.
- **Mark several done** (web/desktop): Press and drag down/up from a chat's **Mark done**, **Not done**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline**: Done and snooze wait on this device (**Pending** or **Waiting to sync**) and sync on reconnect; remote changes take precedence if the chat changed in the meantime.
- **Clean up when done**: Enable **Run in the chat's folder copy when the chat is done** on a project action (or `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in folder copiess.

![Dragging down from one chat's Mark done button selects the chats below it; releasing marks all of them as done and the Done count goes up](./images/drag-to-settle.webp)

### Snooze options

Customize presets in **Settings → Agent defaults → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a chat snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake chat** to bring a chat back early.

## Link a pull request

The server automatically links open PRs matching an unsettled chat's branch. On web/desktop, right-click any PR link in a chat and choose **Link to chat** or **Unlink from chat** to override it.

Merging or closing a PR can mark the chat as done if you opened it there, checked it out there, or linked it yourself. This also applies to other PRs in the same stack. While any linked PR is open, merging or closing another PR cannot settle the chat.

An agent can also designate a PR for review when it launches a dedicated chat. That PR can mark the review chat as done even in a separate folder copy. A fork keeps the PR link but loses the review designation. Asking for a review in an existing chat or having the agent link a PR for context doesn’t give it that designation.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches chats across connected computers by title, branch, PR, project, and message contents (use `"exact phrase"` for exact matches). On mobile, use the chat list search (or `Cmd+K` on iPad with a keyboard).
- **Copy reference**: Copies the linked PR URL if one exists, otherwise a chat link that pastes into any composer as a chat chip. Use **Copy link** in the chat menu (or **Copy chat** on mobile) to force a chat link, or **Copy other → Chat ID** for scripts and the `fox-app` CLI.

## Usage limits, subagents, and chat details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Agent defaults** (**Resume after usage limits** / **Snooze until limits reset**). If the provider refuses a scheduled resume without giving a new reset time, Fox retries after 2, 5, and 15 minutes. Choose **Cancel auto-resume** or stop the chat to cancel the next retry.
- **Subagents**: Follow delegated work in the conversation or tap the agent count beside the collapsed work duration on mobile. On web and desktop, you can also use **Agents in this chat** or the right panel's **Subagents** tab. With proactive panels enabled, the tab opens automatically when a new subagent starts. After you dismiss it, it stays closed until another subagent starts or you reopen it. Stopping a parent chat also stops its delegated subagents. Subagents started internally by the provider are read-only. Message the parent chat instead.
- **Running dev servers** (web/desktop): The chat details card lists local servers started by the chat's terminals or Claude agent with their ports. Click one to open it in the browser panel, or **Stop** to end it (macOS/Linux only).
- **Customize chat details**: Right-click the chat details card or open **Settings → Appearance → Chat details** to show or hide rows. [Git actions](./source-control.md#show-git-actions) is hidden by default on web and desktop.

## Open a chat beside the one you are in

On web and desktop, subagents, side chats, and [chats on linked computers](./remote-access.md#read-a-linked-computers-chats) open as a tab in the right panel by default so your main chat stays visible.

![The right panel, highlighted, open beside a chat. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Chat → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.
- On mobile, they open in the inspector where available, or full screen otherwise.

## Pop a chat out into its own window (beta)

In the desktop app, enable **Settings → Labs → Chat pop-out windows**. Then choose **Pop out into window** from the chat's title menu, its right-click menu in the sidebar, or the command palette. You can also bind a key to `thread.popout`. The chat opens in its own window, so you can keep it on another screen while you work in the main window.

- A pop-out shows one chat with its chat details, terminal, and right panel. Files, diffs, pull requests, and commands you open or run there stay in that window. It has no chat list.
- To bring a chat back, choose **Return to main window** from the pop-out's title menu, or **Bring back here** in the main window. Closing the pop-out also returns the chat, and leaves the main window where it is. A running turn and open terminals continue.
- When you follow a link to another chat from a pop-out, its own window comes forward if it has one. Otherwise, the chat opens in the main window. A quote takes you to the quoted text in the window that shows it.
- New chats, Settings, and the command palette open in the main window. The pop-out stays open.
- A browser tab that the desktop app hosts stays in the main window. Its tab in the pop-out offers **Return to main window to view browser**. Side chats and other chats opened as right-panel tabs show again when the chat returns.
- Pop-outs close with the main window.

## Side chats

Ask a quick side question about a chat without polluting its history. A side chat starts with the parent chat's context, folder, model, and permissions while the parent keeps working.

- **Start** (web/desktop): Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- **Ask about a passage** (web/desktop): Select text in an assistant message or an HTML preview in the chat and click **Ask in side chat**. A new side chat opens with the selection quoted in its composer. Nothing is sent until you send it, and the parent chat's draft stays as it is. The action shows once the chat's folder copy is set up, and needs a server that supports side chats.
- Side chats stay in their original project. To continue in another project, choose **Fork from this response** under a reply, then move the new chat. On web and desktop, **Context from** links back to the chat that supplied the side chat's context.
- **Find later**: Listed under **Side chats** in chat details (web/desktop) or above the composer (mobile); hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer (not readable by external OpenCode servers).
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent chat deletes or archives its side chats.
