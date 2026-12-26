# Computer control

Agents can see and use the apps on the computer that runs the Fox desktop app. It works on macOS 14 or later and on Linux with KDE Plasma on Wayland.

## Turn it on

1. Open **Settings → Computer control** and turn on **Computer control**. It is off by default.
2. Under **Permissions**, use the button on each row that says **Not allowed yet**. It opens the right system page or request. Only you can answer it.
3. Set the thread to [Full access](./permission-modes.md) and start a new agent session.

Agents then act without asking for each app or step. Other threads do not get these tools.

## While an agent is in control

- A window with the thread's title and a **Stop** button stays on the screen. **Ctrl+Shift+Esc** does the same.
- After you stop it, no agent gets control back until you send a new message.
- One thread controls the computer at a time. It gives control up after a minute without use.
- Where an app allows it, agents read and press its controls directly, so your pointer and keyboard stay yours. Some steps need the real pointer. The agent is told when that happens.

## macOS

- The permission that lets agents read windows and click is called **Accessibility** up to macOS 26, **Device Control and Data Access** in macOS 27.0 to 27.2, and **System & App Protection Override** from 27.3. There, press **+**, add the app, then press **Override System Protections**. The settings page shows the name for your version.
- Codex has a Computer Use plugin of its own. In threads with Full access it stays off while computer control is on, so that one Stop button covers every agent. Your Codex settings do not change.
- Some commands, such as Copy and Paste, reach an app only while it is in front. The agent is told when a step had no visible effect.

## Limits

- Agents cannot use Fox's own windows, System Settings, password prompts or permission requests. They cannot see text in password fields.
- Text on the screen reaches the agent marked as data. An agent can still be misled by what it reads, so close what it should not see.
- Fox opened in a normal browser is not recognized as Fox.
- Apps that do not describe their controls to the system can be used only through pictures and the pointer.

## Linux

- **Read apps** turns on the desktop's accessibility service. Restart apps that were already open.
- **Take pictures of windows** installs the same capture helper as [SnapShots](./snap-shot.md).
- **Use the pointer and keyboard** makes KDE ask for remote control. KDE remembers the answer, and you can withdraw it in System Settings.
