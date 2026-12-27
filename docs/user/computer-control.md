# Computer control

Agents can see and use the apps on the computer that runs the Fox desktop app. It works on macOS 14 or later and on Linux with KDE Plasma on Wayland.

## Turn it on

1. Open **Settings → Computer control** and turn on **Computer control**. It is off by default. The desktop app then asks you in a window of its own; click **Turn on computer control** there. Changing the settings file does not turn it on.
2. Fox then asks for each permission that is missing, one after the other, and shows which step you are on. Only you can answer the system's questions. When everything is allowed, the page says **All set**.
3. Set the thread to [Full access](./permission-modes.md). Chats that are already open can use it from your next message. Some agents must restart for that. If such an agent still runs something in the background, Fox waits until it is done and says so in the chat.

If you leave the page before the end, press **Set up** there to go on. When computer control is off or a permission is missing, the agent's answer has a button that opens the same page.

Agents then act without asking for each app or step. Other threads do not get these tools.

## While an agent is in control

- A window with the app's name, the thread's title and a **Stop** button stays on the screen. **Ctrl+Shift+Esc** does the same. The chat also says which app Fox is controlling.
- After you stop it, no agent gets control back until you send a new message.
- One thread controls the computer at a time. It gives control up when its turn ends, or after a minute without use.
- Where an app allows it, agents read and press its controls directly, so your pointer and keyboard stay yours. Some steps need the real pointer. The agent is told when that happens.

## Agents with their own computer control

- **Codex** on macOS has its own. By default, threads with Full access use Fox's, so Fox's **Stop** button always works. To use Codex's own instead, choose **Codex's own** next to **Codex** in **Settings → Computer control**. Fox's steps in Codex chats end when you choose it. Fox's Stop button does not stop Codex's own: press Stop in the chat. When you switch back, an open Codex chat gets Fox's control with your next message, after its background commands have ended. Your Codex settings do not change.
- **Claude Code** offers its own only when you run it yourself in a terminal, not to apps such as Fox. In Fox, Claude uses Fox's.

## macOS

- macOS shows its own question for a permission only once. After that Fox opens the right page in System Settings instead; switch on **Fox** in the list there. If Fox is not in the list, press **Show Fox in Finder** and drag it in.
- After you allow **Screen & System Audio Recording** (**Screen Recording** before macOS 15), macOS may offer to quit Fox. The setup goes on when Fox opens again. **Restart Fox** on the page does the same.
- The permission that lets agents read windows and click is called **Accessibility** up to macOS 26, **Device Control and Data Access** in macOS 27.0 to 27.2, and **System & App Protection Override** from 27.3. There, press **+**, add the app, then press **Override System Protections**. The settings page shows the name for your version.
- Some commands, such as Copy and Paste, reach an app only while it is in front. The agent is told when a step had no visible effect.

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
