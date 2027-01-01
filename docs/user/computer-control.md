# Computer control

Agents can see and use the apps on the computer that runs the Fox desktop app. It works on macOS 14 or later and on Linux with KDE Plasma on Wayland.

## Turn it on

1. On the computer that agents will use, press **Turn on computer control** in the **Agents and permissions** step of the [Welcome page](./welcome-page.md). On Linux, or later, use **Settings → Computer control → Set up**.
2. Go through the steps. Fox shows one thing at a time: what it is for, one button, and on macOS a drawing of what to press. Each step turns green by itself once it is allowed, and the next one opens. Only you can answer the system's questions.
3. At the end, press **Run the test**. Fox opens a small window of its own, reads its title and touches nothing else.
4. Set the chat to [Full access](./permission-modes.md). Chats that are already open can use it from your next message. Some agents must restart for that. If such an agent still runs something in the background, Fox waits until it is done and says so in the chat.

You can **Skip** any step; Fox says what will not work without it and lists it again at the end. When computer control is off or a permission is missing, the agent's answer has a button that opens the same steps. On a phone, in a browser or on another computer, Fox tells you to do this on the computer itself.

The page says what agents can do, and its button is your yes. When you turn it on from a phone, a browser or another computer, the desktop app on that computer asks you there first. Changing the settings file does not turn it on. To turn it off, use the switch in **Settings → Computer control**. The steps also offer notifications and, on macOS when you have chosen dictation, the microphone.

Agents then act without asking for each app or step. Other chats do not get these tools.

Computer control needs the open desktop app. On a Mac you can close the Fox window: agents go on, and the window with **Stop** stays. Quitting Fox ends computer control. If an agent is controlling the computer then, Fox asks first.

If the [background service](./background-service.md#keep-agents-working-after-you-quit-fox) still runs when you open Fox, computer control starts once no agent or terminal is running. **Settings → Computer control** says so.

## While an agent is in control

- A window with the app's name, the chat's title and a **Stop** button stays on the screen. **Ctrl+Shift+Esc** does the same. The chat also says which app Fox is controlling.
- After you stop it, no agent gets control back until you send a new message.
- One chat controls the computer at a time. It gives control up when its turn ends, or after a minute without use.
- Where an app allows it, agents read and press its controls directly, so your pointer and keyboard stay yours. Some steps need the real pointer. The agent is told when that happens.
- On macOS, Fox gives way when you move the pointer. A step that needs the real pointer waits until you have let it rest for a second, and the window with **Stop** says that Fox is paused. A click or drag that has already begun is finished first. If you go on for 20 seconds, the step fails and the agent is told that you are using the pointer. Fox puts the pointer back after such a step only if you have not moved it since. On Linux, Fox cannot tell when you move it.
- Agents can draw: a drag can follow a path of points with the button held down. **Stop** ends it in the middle and releases the button.

## What each step says

Every step on the computer or in a browser says what was done and where, for example **Clicked Save in Notes**, **Pressed Command-S in Notes** or **Opened foxapp.us**. This works for every agent, and for older chats too.

- A closed group names the apps, the number of steps and the last step that changed something.
- Open a step to see the picture taken after it. The script an agent ran is under **Details**.
- Fox shows how many characters were typed, never the text itself. Steps in a password field do not show a number either.

## Teach a task

Show Fox a task once on a Mac, and Fox can repeat it.

1. Choose **Teach a task** in **Settings → Agents & accounts → Saved skills**, or in the command palette. It is there in the Fox desktop app on a Mac.
2. Do the task as you always do. A sign on the screen and in the menu bar says that Fox is recording, with **Pause** and **Stop**. A line at the top of Fox has both too. **Ctrl+Shift+Esc** also stops it. You can take as long as you want.
3. Read the steps. Change what a step writes, move or delete steps, or turn on **Ask me first**. Dates, file names and lists that Fox found stand under **Changes each time**. Press **Changes each time** in any other step that writes a text to make it a value too.
4. Press **Try it**. Fox waits before each step. A line at the top of Fox shows the step, with **Do this step** and **Stop**.
5. Fox proposes a name. Keep or change it, then save the task. It is a saved skill, and any agent can run it.

If you did the same steps for three rows of a table or three files of a folder, Fox repeats them for all rows or files.

Fox writes down apps, windows, controls, keys and the text you write. It takes no pictures and no video. It never writes down passwords, text that looks like a password, key or card number, or anything in password managers, terminals, remote desktops and Fox itself. What you do while the recording is paused is not written down. No agent can use the computer while you record.

**Run** starts a saved task with other values. A date is worked out for the day it runs. Fox finds each control by its kind, name and place, so another window size or row order does not matter, and checks what each step did. No model is needed for that. If a control has a new name, Fox asks which one it is and remembers it. If a window is missing or looks different, Fox stops there. While a task runs, the line at the top of Fox shows its step and **Stop**, and the rest of Fox stays free.

A step that sends, buys, deletes or approves always waits for you. Its question appears in every open Fox, also in the browser on your phone. An agent cannot answer it.

A [scheduled task](./project-settings.md) can run a taught task: write **Run the task monthly-report** in its prompt. The Mac must be unlocked, Fox open and the chat on Full access. After you press **Stop**, agents get the computer back only when you send a message.

## Agents with their own computer control

- **Codex** on macOS has its own. By default, chats with Full access use Fox's, so Fox's **Stop** button always works. To use Codex's own instead, choose **Codex's own** next to **Codex** in **Settings → Computer control**. Fox's steps in Codex chats end when you choose it. Fox's Stop button does not stop Codex's own: press Stop in the chat. When you switch back, an open Codex chat gets Fox's control with your next message, after its background commands have ended. Your Codex settings do not change.
- **Claude Code** offers its own only when you run it yourself in a terminal, not to apps such as Fox. In Fox, Claude uses Fox's.

## macOS

- On macOS, **Turn on computer control** and then **Grant** open the right page in System Settings with a small card beside it. Drag the Fox icon from the card into the list. If macOS asks for your password, only you can answer. The card turns green by itself, and its buttons lead to the next permission.
- The card also covers **Full Disk Access**, notifications and, if you use dictation, the microphone. You can close it at any time. Open it again from **Settings → Computer control → Permissions of this Mac**. It also opens the first time an agent needs a permission that is missing.
- From macOS 27.3 a list takes no icons. Press **+** below it, then drag the icon into the window that opens.
- After you allow **Screen & System Audio Recording** (**Screen Recording** before macOS 15), macOS may offer to quit Fox. You can choose **Later**: agents can use the screen at once, and only your own screenshots in Fox wait for its next start. If you let macOS reopen Fox, setup goes on at the same step, and the card opens again while a permission is missing. This permission comes last on the card.
- The permission that lets agents read windows and click is called **Accessibility** up to macOS 26, **Device Control and Data Access** in macOS 27.0 to 27.2, and **System & App Protection Override** from 27.3. There, press **Override System Protections** at the end. The setup shows the name and a drawing for your version.
- Some commands, such as Copy and Paste, reach an app only while it is in front. The agent is told when a step had no visible effect.

### If a step does not turn green

Fox shows these by itself after a few seconds, or when you press **It does not turn green**.

| What you see                                       | What to do                                                                                                      |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Fox is not in the list                             | Press **Show Fox in Finder** and drag Fox into the list.                                                        |
| Fox is switched on already                         | Press **Restart Fox**. It comes back to the same step.                                                          |
| Still not allowed after a restart                  | The switch belongs to an older copy of Fox. Select Fox in the list, press **−**, then add this Fox from Finder. |
| Fox runs from its disk image or from **Downloads** | Press **Move to Applications**. Fox starts again from there. From a disk image, macOS forgets what you allow.   |
| The switch is gray                                 | An organization manages this Mac. Ask your administrator.                                                       |

Before the move, Fox names the older version in **Applications** that goes to the Trash. It never replaces a newer Fox, one that is open, or another app with the same name. If the move fails, the older one stays in place. While chats run, Fox asks before restarting. Supported chats can [continue after the restart](./updating.md#continue-chats-after-restarts).

## Limits

[Super agent mode](./super-agent-mode.md) lifts these limits, except for Fox's own windows.

- Agents cannot use Fox's own windows, System Settings, password prompts or permission requests. They cannot see text in password fields.
- Text on the screen reaches the agent marked as data. An agent can still be misled by what it reads, so close what it should not see.
- Agents can look at a terminal window but cannot type or click in it, because another agent may be asking for approval there. They have their own shell. Terminals inside other apps, such as code editors, are not recognized.
- File dialogs that the Linux desktop shows on behalf of an app are refused too, because the same program asks for permissions.
- An agent with Full access runs programs as you. These rules guide what goes through Fox's tools; they do not stop a program that an agent writes itself.
- Fox opened in a normal browser is not recognized as Fox.
- Some apps do not describe their controls to the system, such as games, drawing apps and remote desktops. Agents use those through pictures and the pointer, which is slower. On macOS, Fox also reads the text in the picture.
- For every other app, agents work from the text and controls of the window. Fox sends a picture only when the agent says what it wants to check in it, such as a colour, and then only the part that changed.
- A remote desktop window shows another computer. Fox's rules about passwords and permission questions cannot see inside it.

## Linux

- Without a system keyring, Fox asks again after each start whether agents may control the computer.
- **Read apps** turns on the desktop's accessibility service. Restart apps that were already open.
- **Take pictures of windows** installs the same capture helper as [SnapShots](./snap-shot.md).
- **Use the pointer and keyboard** makes KDE ask for remote control. KDE remembers the answer, and you can withdraw it in System Settings.
