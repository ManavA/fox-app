# Testing computer control on a Mac

The Mac needs Xcode. It needs no Rust and no Node. Nothing is installed: everything stays in one folder, here `~/fox-computer-test`. Everything acts only on **Fox Test Window**, a small app that the kit builds and starts.

## Who does what

A person has to do one thing, once: step 3, granting two permissions. Everything else works over SSH, as long as that user is logged in on the Mac's screen.

## 1. Build here

From `native/computer-control`, on any system with Rust and the `aarch64-apple-darwin` target:

```sh
cargo rustc --lib --release --features c-entry,any-parent --target aarch64-apple-darwin --crate-type staticlib
```

`any-parent` is for this kit. A helper that goes into Fox.app must be built without it, so that it works only when the app around it started it.

## 2. Copy, link and build the test apps

```sh
MAC=user@mac
ssh $MAC mkdir -p fox-computer-test
scp target/aarch64-apple-darwin/release/libt3_computer_control.a \
  mac/entry.c mac/link.sh mac/build.sh mac/launcher.c mac/TestApp.swift mac/drive.py \
  $MAC:fox-computer-test/
ssh $MAC 'cd fox-computer-test && ./link.sh && ./build.sh'
```

`build.sh` builds **Fox Computer Test.app** only when it is missing. macOS ties the permissions to that build, so rebuilding, signing or moving it loses them. The helper itself can be linked again as often as needed.

## 3. A person grants the permissions at the Mac

Open **System Settings → Privacy & Security** and add `Fox Computer Test.app` from the test folder with **+** in both places:

1. The permission to control the Mac. Its name depends on the version:
   - up to macOS 26: **Accessibility**
   - 27.0 to 27.2: **Device Control and Data Access**
   - 27.3 and later: **System & App Protection Override**, then **Override System Protections**
2. **Screen Recording**

Nothing may answer these requests for the person.

## 4. Run

```sh
ssh $MAC 'cd fox-computer-test && open -g -W "Fox Computer Test.app"; cat results.json'
```

Start it with `open`. macOS counts permissions for the app that starts the helper, so running `drive.py` directly over SSH has none.

- `checks` must all have `"passed": true`. A check also fails if the test window came to the front.
- `comparison` holds the same task done from the element list and from screenshots with coordinates. The picture runs already know where everything is, so they show the least a screenshot loop can cost, without any time for a model.
- An empty file named `allow-foreground` in the folder adds picture runs that raise the window and move the real pointer. Use it only on a Mac that nobody is using.

## 5. Real agents (optional)

One run each of Claude Code and Codex, which must be installed in `~/.local/bin` and logged in. This uses the account's allowance.

```sh
scp mac/agents/bridge.py mac/agents/tools.json $MAC:fox-computer-test/
scp mac/agents/run.py $MAC:fox-computer-test/drive.py
ssh $MAC 'cd fox-computer-test && open -g -W "Fox Computer Test.app"; cat agents.json'
scp mac/drive.py $MAC:fox-computer-test/
```

`bridge.py` offers the definitions in `tools.json`, which a server test keeps equal to Fox's own, and sends the models nothing but the test window. No configuration is changed.

## 6. Compare Fox with Claude Code's own computer use (optional)

```sh
scp mac/tasks.py $MAC:fox-computer-test/
```

A person at the Mac then runs, in Terminal in `~/fox-computer-test`:

1. `python3 tasks.py fox`, with a new Claude chat in Fox for each of the three prompts.
2. `python3 tasks.py claude-code`, with `claude` in a second Terminal window for each prompt. Computer use must be turned on there with `/mcp`. It works in the foreground, so leave the pointer alone.

Use the same model and effort in both. The clock includes the time the model thinks. Claude Code's number of calls is in its own output.

## 7. The permission card

Needs a signed Fox in `/Applications`, because macOS keeps permissions for the app that starts the helper.

1. What macOS allows Fox now, and the program it counts for. `subject` must be the one in `Fox.app/Contents/MacOS`: start Fox with `open`, never over SSH, then read the log for "counts Fox's permissions for another program".
2. In System Settings, remove Fox and any `t3-computer-control` entry from Accessibility, Screen & System Audio Recording and Full Disk Access.
3. In Fox, open Settings, Computer control and press **Grant**. The card must stand beside System Settings and follow it, also to a second display.
4. Drag the icon into the list. The screen must go dark except the card and the list, and turn bright on the drop. **Granted** must show within half a second of the password.
5. Repeat with Reduce Motion on, with System Settings closed during a drag, and with the card moved by hand.

## 8. Kept approvals

Needs a signed Fox in `/Applications`, at the Mac, with Super agent mode off.

1. Turn on Super agent mode. After Fox's question, macOS must ask for Touch ID or the password. Press **Cancel** there: the mode must stay off. Repeat and confirm: it must be on. Repeat on a Mac without Touch ID.
2. In Keychain Access, `Fox super-agent` must exist, and `security find-generic-password -s "Fox approval" -a super-agent -w` must make macOS ask before it shows anything.
3. Quit and open Fox. The mode must be on, without a question.
4. Copy `super-agent-approval.bin` from Fox's state folder, turn the mode off, put the copy back and restart. The mode must be off, and the keychain item gone.
5. Repeat 3 and 4 with computer control. macOS must not ask there.
6. Install a newer build with the same certificate. Both must still be on.

## 9. Agents survive updates and restarts

Needs two signed test builds, an older and a newer one, with a data folder of their own. Never use the Fox that the person works in.

1. Install the older build, set **When you quit Fox** to **Keep working**, quit and open it. In a terminal run `while true; do date; sleep 1; done`. Open a Codex pane and a Claude pane from **New tab** and send each a message. Start a chat with a long task.
2. Install the newer build. The counter and all agents must go on, and **Settings → About** must say what the update waits for. Stop the counter and let the agents finish. The switch must happen by itself.
3. Repeat, and press **Update now** while they work. Fox must first list what stops. Afterwards both panes must resume and the chat must continue.
4. Repeat 2 with **Stop everything**, so that the app runs its own server.
5. In a terminal, `cd` to a folder with a space in its name and run `pnpm dev`. Type `codex` in a second terminal. Open Codex and Claude panes from the menu and send each a message. End the server and Fox with `kill -9` and the process ids from Activity Monitor, then open Fox. The terminal must be in the same folder and say that `pnpm dev` was running, and nothing may have started. Both panes must show the same conversation as before. The second terminal must be a shell that says that `codex` was running.
6. Repeat 5 within a second of opening the Codex pane, before it has a message. Codex must simply start afresh in the pane, without a question. It must never be a shell. Do the same with a Claude pane, and once in a window about 900 pixels wide: the agent must fill the tab there too.
7. In 5, a chat that worked must continue or say "Fox restarted while this was running." with one button.
8. Repeat 5 with a restart of the Mac.
9. Turn computer control on, start a task and close the window with the red button. The task must go on, and **Stop** must work. Start another task, close the window and quit. Fox must open its window and ask. Cancel: the task must go on. Quit, then open Fox: computer control must still be allowed, without a question from macOS.
10. With **Keep working** and computer control on, quit while a chat works, then open Fox. **Settings → Computer control** must say that it waits, and be ready once the chat has ended.
11. After each step, look in Activity Monitor for `codex`, `claude` and `node` processes that stayed behind.

## 10. Teach a task

Tests on Linux cover the analysis and the runs. Only a person at the Mac can test the listener, because it needs the **Accessibility** permission. Use a Fox with its own data folder and apps without private data.

1. In **Settings → Providers**, choose **Teach a task**. The sign is on the screen and in the menu bar before the first click counts. It must also show over a full screen app and on another space.
2. In TextEdit, make a file, type a text with a date and save it with **Command+S** under a name with today's date. Press **Stop** in the menu bar. The steps name the menu or key, the text and the file name, and the date stands under **Changes each time**.
3. Record again and pause. What you do while paused is not in the steps. Stop with **Ctrl+Shift+Esc**.
4. Record a sign-in on a page with a made-up password, then copy a text from a password manager. The steps say only that you fill the field in. Look in the saved `task.json` for the password: it must not be there.
5. Use a terminal and a password manager while recording. Both stand after **Not recorded**.
6. Record three rows of a table with a button in each row. The steps show one loop. Sort the table the other way and run it. Then try a table with more than 200 rows and scroll in it: Fox reads the rows that the app shows and asks before it goes on.
7. Record a menu choice, a double-click, a drag in Finder, a pop-up button and a sheet. Note each step that is missing or named wrongly.
8. Press **Try it**, go through all steps, save, then **Run** with another value. Change the window's size, close the app's window and run again: it stops and says which window is not open.
9. Record a step that presses **Send** or **Delete**. The run waits there. Answer it once at the Mac and once from the browser of a phone.
10. While you record, ask an agent to use the computer. It is told that someone is showing Fox a task.
11. Ask Claude, Codex and OpenCode in one chat each to run the task. Then make a scheduled task that runs it, once with the Mac unlocked and once locked.
12. Record for 15 minutes. Typing and scrolling must stay smooth. Note the processor use of the helper in Activity Monitor.
13. End the helper in Activity Monitor while you record. The sign goes away, and the steps so far are there.

## 11. Remove it

Take `Fox Computer Test.app` out of both permission lists, then delete the folder.

# Testing paired computers on two Macs

This needs two Macs on one Wi-Fi and a third device. Give each Fox its own data folder. Do not use one that you work with.

1. Turn Tailscale off. On Mac A choose **Settings → Environments → Pair a computer → Show a code**. On Mac B choose **Enter a code**. A must be in the list. macOS asks for Local Network at most once.
2. Type the code, choose **Memory only** and pair. Both show the same number, and then each other as **On**.
3. Show a new code on A. Type a wrong one on B five times. The right code no longer works.
4. Show a code, pair, and use the same code again. It is refused.
5. On a third device, run `curl -k https://<address of A>:37730/mcp -d '{}'`. It says `not_paired`. Remove the pair on both Macs and run it again. Nothing listens.
6. Say no once on A and once on B. Neither lists the other.
7. Turn Wi-Fi off on B, and Tailscale on for both. A shows B as **On** again within a minute, without a new code.
8. Quit Fox on B, then choose **Remove** on A. A says that B is off. Start B. It says that A no longer knows it.
9. With the background service on, restart both Macs and open no window. The other Mac must show each as **On**. If not, note whether Local Network lists the service.
10. Pair with **Memory and workers**. Open the same Git project on both. On A ask for a group of four workers. Some run on B, and their results come back to A. The other way round works too.
11. Start a long worker on B from A, then set A to **Memory only** on B. B appears on A as unlinked within a minute, and new workers stay on A.
12. Set it back to **Memory and workers**. A links again without a code. Start a long worker again and set A to **Full access** on B: it goes on. Set it back to **Memory and workers**: it goes on, but one that A started under **Full access** stops. Remove A on B: all stop.
13. Turn one Git project on under **Choose projects** on both. Save a note on A as a person, then choose **Sync now**. B has it, and `fox mem list` on B names A as its author. Delete it on B and sync: it is gone on A.
14. Quit Fox on B and choose **Sync now** on A. A says that B is off. Start B. The next note arrives without a click.
15. Pair with **Memory only**. On B give A **Full access**. A still sends no work to B until **My work may go there** is on at A.
16. Let B sleep for ten minutes while A shows a code. After waking, the old code is refused.
17. In a group on A choose **Run workers on**: B, and quit Fox on B. New workers wait and say that B is off. Start B. They start there.
18. Turn Wi-Fi off and on again on B. A shows it as **On** within about ten seconds.
19. Start Fox from an agent's terminal and turn a project on. Fox says that an agent started it.

The next steps need the relay, an invite word for each Mac, and a phone hotspot. Turn Tailscale off.

20. Pair A and B on one Wi-Fi with **Memory and workers**, then turn **Reach my computers from anywhere** on at A. Fox asks for an invite word. Enter a wrong one: Fox says that it was refused. Enter the right one: Fox says that the other computer is off or has this switched off.
21. Turn it on at B with its own word. Both say **Connected**. Leave both on one Wi-Fi for an hour: the relay's metrics show almost no messages.
22. Put B on the hotspot. A shows B as **On** within a minute. Start a worker on B from A, follow its chat live and sync a note.
23. Put B back on the Wi-Fi. Within two minutes new requests take the direct way: the relay's messages stop rising.
24. With B on the hotspot, close its lid for ten minutes. A shows it as **Off**. Open the lid: A shows it as **On** within about ten seconds.
25. Turn the switch off at B. A shows it as **Off**. Turn it on again.
26. With B on the hotspot, choose **Remove** on A. B no longer lists A. Pair again on one Wi-Fi: the relay works again without a new word.
27. Quit Fox on B and choose **Remove** on A. Start B on the hotspot. It says that the other computer ended the pair.
28. Look for the invite word in the logs of both Macs. It must not be there.
