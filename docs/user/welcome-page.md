# Welcome page

The Welcome page sets up Fox in four short screens on a fresh local installation. You can skip every one of them. Only a ready agent matters for chatting.

1. **Look**: Choose light, dark, or system mode and a color theme. Point at a theme to see all of Fox in it, and click to keep it. If this computer has a Ghostty config, **Use my Ghostty look** takes its colors, font and cursor, and **Undo** puts your own back. [Appearance and themes](./appearance.md)
2. **Agents and permissions**: Install and sign in to an agent, and choose how much agents may do. In the desktop app on a Mac, also give Fox the permissions agents need to use your apps. Each agent has a line that says which account or plan it needs. **Try a sample first, no account needed** opens the sample project at once, and **Skip this step** goes on without an agent.
3. **Sample project**: Try Fox on a small made-up project, open your own, or choose **Not now**. [Sample project](#sample-project)
4. **Open a folder**: Choose a recent folder, look for another one, type its path, or clone a repository. **Start without a folder** gives the chat an empty folder of its own. You can also import projects and chats from Codex and Claude Code.

**Skip setup** on the first screen goes straight to the app. The line below it says what agents may do then. The round arrow goes back, and a click on the progress bar at the top jumps to a screen. On the keyboard, **Enter** presses the main button, **Escape** goes to the next screen, and the left and right arrows move between screens, or between choices inside a group. If you close or restart Fox, setup opens at the same screen.

- Reopen it anytime: open the command palette and choose **Open setup** (searching for "tour" or "import" finds it too), or use **Settings → About → Welcome page → Open**.
- Everything in it is also in Settings: **Appearance**, **Agents & accounts**, **Computer control**, **Projects** for imports, and **Sharing & access** for a phone. [Connect to T3 Connect](./remote-access.md) from the bottom of the Settings sidebar.
- To import more projects later, or chats from the ChatGPT and Claude websites, see [Import projects and chats](./import-chats.md).
- Hosted `app.t3.codes` skips this page and prompts you to sign in to T3 Connect and run `fox-app connect` on your computer instead.

## Sample project

**Try the sample project** makes a small web page with one error in `~/projects/fox-sample`, or in the folder you choose with **Change**. Fox downloads nothing. A short walkthrough of about one minute then shows you the real buttons: ask an agent, look at its change, and find anything. Each step lights the button it is about and dims the rest. A card beside the button says what to do. Everything stays usable, the dimmed part too.

- **Your agent account**: The walkthrough sends nothing by itself. When a step uses your agent, the card says so before you press send. Without a ready agent, a recorded run answers. It is marked "Example" and costs nothing. It cannot answer your own questions. If you ask one, the chat says so and offers **Connect an agent**.
- **Skip**: **Skip** is on every step, and **Escape** does the same. A skipped walkthrough does not come back by itself. Open it again with **Show the walkthrough** in **Help**, in the command palette, or in **Settings → About**. On the keyboard, **Return** presses the blue button of the card, the arrow keys go back and on, and **F6** moves to the card.
- **Steps that cannot work here**: Without Git, and in the Classic layout, the step about changes is left out.
- **Remove it**: **Remove the sample**, on the last card, in **Help**, in the menu of the sample project or in the command palette, deletes the sample projects, their chats, the sample plan and the files that Fox made. Files that you added stay. So does a copy of a project with changes or commits of yours, together with its Git history. Fox tells you which folders stay. Notes that you saved stay in **Memory**.

## See what else Fox can do

This page has one card for each part of Fox, with a picture. Open it from the last card of the walkthrough, **Help**, the command palette or **Settings → About**.

- **Show me** opens the real place in Fox, lights the button and says what it does. **Skip** or **Escape** goes back to the list. In a terminal, **Escape** goes to the terminal. Take the cards in any order. A check mark shows what you have seen to the end.
- **Without an agent, a phone or a permission** you can still look. The card uses a recorded example or only explains. The list says what your own work needs.
- **Cards that cannot work here**: The cards about the split view, the changes, terminals and web pages need tabs. In the Classic layout they say so and open the setting. A card that needs a computer says so when this app has none of its own. Without FoxDB, the card about shared memory starts with what is missing, then shows a recorded example.
- **A message first**: Some cards need a chat with an answer, or one that changed a file. Until there is one, the card opens a chat with the message ready. If the error in the sample is fixed already, Fox asks before it puts it back.
- **Commander** makes two more small projects, `fox-sample-prices` and `fox-sample-shop`, and a plan between them. Turn on Workflows if they are off, try the plan once, turn it on and change the prices. A recorded agent does the work in a copy of the shop. Fox runs the check itself. Only you can turn a plan on. If one of the two projects is gone when you open the card again, Fox makes only that one again and leaves the other as it is. **Change the prices** stops when `prices.js` has changes that you did not commit, or when another branch than `main` is open. See [Plans](./plans.md).
- **Bots** shows where a Bot is made. Nothing is made until you press **Make**, and its routine stays off until you turn it on. Making one needs a project and an agent. See [Bots](./bots.md).
- **Super agent mode** is only explained. The walkthrough never turns it on.
- **After an update**, cards for new parts say **New**. No window opens by itself.

## Agents

Claude Code, Codex, Antigravity, and Grok Build are always listed first. Antigravity runs Gemini models with your Google account. Grok Build needs a paid plan and has nothing to install, so its button is **Sign in**. Other agents on the computer follow, then **Add more agents** for everything else. While no agent is ready, OpenCode is in the list too: it has free models with a limit and needs no account. Press **Set up**: Fox turns it on and runs OpenCode's own installer, which puts it in `~/.opencode/bin` and leaves your shell profile alone. **Show command** shows what runs. On Windows, install it from its own page with **Get OpenCode**, then press **Turn on**. The list of free models is OpenCode's and changes. Some free models may learn from what you send, so do not use them for private code.

**Set up** opens one agent and walks you through numbered steps. Only one agent is open at a time.

1. **Install**: Installs the official CLI with the vendor's own installer. **Show command** shows what runs. Skipped when the CLI is already installed. If your Antigravity CLI is too old, Fox installs a newer copy next to it.
2. **Sign in**: Press **Open** to open the vendor's sign-in page in a new tab. Nothing opens until you press it.
3. **Paste the code**: When the page shows a code, paste it and press **Finish**. On the same computer the page finishes the sign-in by itself, so there is no third step.

Codex on another device shows a code instead: copy it, then enter it on the page that **Open** shows. **Other ways to sign in** lists other methods, such as an API key, and a terminal. **Cancel** stops the agent's install or sign-in.

- **Older servers**: When the computer cannot install or sign in for you, the step opens a terminal with the command typed in.
- **Outdated or other agents**: **Update** or selecting the agent opens its page in **Settings → Agents & accounts**. **Browse** opens the ACP Registry.
- **Desktop CLI**: Click **Add to PATH** if the `fox-app` command isn't yet on your shell `PATH`.
- **From a chat**: Without a ready agent, the message box says **Connect an agent first**, and **Connect an agent** opens this page. When an agent is not signed in, **Open agent settings** opens that agent in **Agents & accounts**.

After sign-in, the same agent stays open. Check the account, then choose **Continue** or, after **Set up all**, **Next agent**. Use **Switch account** or **Sign out** if you used the wrong account. Fox asks first because signing out may also affect the agent’s command line on this computer. You can manage the same accounts in **Settings → Agents & accounts**. **Skip this step** goes on without an agent.

Every supported agent gets FoxDB and the Fox skills by itself, with no question and no change to the agent's own configuration files. This also holds after **Skip setup**. If FoxDB is not on this computer, **Install FoxDB** installs it. If Fox could not save its skills, **Settings → Agents & accounts** says so and tells you what to do. Turn either off in **Settings → Agents & accounts**.

## Permissions of this Mac

In the desktop app on a Mac, a tile beside the agents counts the permissions Fox has. **Grant** opens System Settings with a small Fox card next to it, which leads you through what is missing. It is optional, and you find it again in **Settings → Computer control**. If you chose **Skip setup**, Fox offers it once at a later start. On Linux, computer control is set up there too. See [Computer control](./computer-control.md).

## Phone and tablet

Press **Pair a phone or tablet** in **Settings → Sharing & access → Phone or tablet**. Fox opens in the phone's browser, so there is nothing to install and no account to make.

1. **Connection**: Choose how the phone reaches this computer. Fox starts with a way that already works.
   - **Same network**: The phone is on the same Wi-Fi. Until you allow it, only this computer can open Fox. **Allow and restart Fox** changes that, then brings you back to this page. Supported active chats can resume after the restart if [Continue chats after restarts](./updating.md#continue-chats-after-restarts) is on.
   - **Tailscale, from anywhere**: Works away from home too. If Tailscale is installed but signed out, **Sign in to Tailscale** opens its page in your browser and waits for you. The phone needs the Tailscale app, signed in to the same account.
2. **Scan the code**: Point the phone's camera at it. When the phone joins, Fox shows its name.

The code works once, for five minutes, and stops working when you go back or close the dialog. Remove a phone at any time in **Settings → Sharing & access**.

Signing in never changes Tailscale settings you made. If Tailscale refuses because of them, sign in with Tailscale itself.

## Import your work

Press **Import projects and chats**. Fox reads your agent history, imports the recent projects with their chats of the last 30 days, and tells you what came over: the number of chats for each project, what could not be imported, and how many other projects it found. Nothing is read before you press a button.

**Choose projects** shows the list first, so that you pick the projects yourself. If you quit during an import, setup opens here again with the same projects checked. This works without a ready agent too.

### What is found

Fox scans directories used by Claude Code, Codex, and Pi (turn on Pi under **Add more agents** to include Pi sessions).

- Git repositories active in the last 30 days with at least three conversations are pre-selected (excluding already-added projects). Use **Choose projects** to pick others.
- Your home directory, the system temporary directory, and `Downloads` are never offered on their own. Add one as a project first, for example `fox-app project add ~`, and it appears under **Choose projects** with its conversations.
- Codex chats kept in its scratch folder count toward their Codex project.
- Conversations active in the last 30 days are imported so you can continue them in Fox.

### Import limits

Conversation import is best-effort:

- Keeps the first user prompt and the most recent visible user/assistant messages (up to 200 messages total), omitting tool activity and attachments.
- Skips malformed/empty sessions, files over 4 GiB, sessions over 32 MiB of kept text/metadata, or sessions with over 100,000 records.
- Each import pass reads up to 100 conversations and 4 GiB per project. To import more, or conversations older than 30 days, use [Import](./import-chats.md); already-imported conversations are skipped.

- **Outside agents** opens Sharing & access, where you can copy the setup command or open the read-only dashboard. See [Outside agents](./outside-agents.md).
