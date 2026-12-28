# Welcome page

The Welcome page sets up Fox in a few short steps on a fresh local installation. You can skip every step. Only a ready agent matters for chatting.

1. **Welcome**: Start setup, or choose **Skip for now**.
2. Use **Look** to choose light, dark, or system mode and decide how much of the agent's work a chat shows.
3. Use **Colors** to try themes in a live preview of chat, code, changes, and the terminal. Basic is selected on a fresh install. The terminal can match the theme or use its own colors. [Appearance and themes](./appearance.md)
4. **Your work**: Import projects and chats, take over your Ghostty look, and index a project with FoxDB. Shown when an agent is ready or this computer has a Ghostty config.
5. **Agents and permissions**: Install and sign in to an agent. In the desktop app on a Mac, also give Fox the permissions agents need to use your apps.
6. **Phone and tablet**: Pair a phone or tablet by scanning a code. Shown on the computer that runs Fox, unless a policy keeps other devices out.
7. **Ready**: Three of your keyboard shortcuts and a button that starts a new thread. Without a project, **Add a project first** goes back to your work. Without an agent, **Set up an agent** goes back to the agents.

The round arrow goes back, **Continue** goes on, and **Skip this step** is below it. Click the progress bar at the top to jump to a step. On the keyboard, **Enter** presses the main button, **Escape** skips the step, and the left and right arrows move between steps, or between choices inside a group. If you close or restart Fox, setup opens at the same step.

- On a fresh desktop install, it first offers an optional sign-in to T3 Connect. Signing in opens T3 Connect setup, where you choose what to share. **Skip for now** goes straight to agent setup, and you can sign in later from the bottom of the Settings sidebar.
- Reopen it anytime: open the command palette and choose **Open setup** (searching for "tour" or "import" finds it too), or use **Settings → About → Welcome page → Open**.
- To import more projects later, or chats from the ChatGPT and Claude websites, see [Import projects and chats](./import-chats.md).
- Hosted `app.t3.codes` skips this page and prompts you to sign in to T3 Connect and run `fox-app connect` on your computer instead.

## Agents

Claude Code, Codex, Antigravity, and Grok Build are always listed first. Antigravity runs Gemini models with your Google account. Grok Build needs a paid plan and has nothing to install, so its button is **Sign in**. Other agents on the computer follow, then **Add more agents** for everything else.

**Set up** opens one agent and walks you through numbered steps. Only one agent is open at a time.

1. **Install**: Installs the official CLI with the vendor's own installer. **Show command** shows what runs. Skipped when the CLI is already installed. If your Antigravity CLI is too old, T3 Code installs a newer copy next to it.
2. **Sign in**: Press **Open** to open the vendor's sign-in page in a new tab. Nothing opens until you press it.
3. **Paste the code**: When the page shows a code, paste it and press **Finish**. On the same computer the page finishes the sign-in by itself, so there is no third step.

Codex on another device shows a code instead: copy it, then enter it on the page that **Open** shows. **Other ways to sign in** lists other methods, such as an API key, and a terminal. **Cancel** stops the agent's install or sign-in.

- **Set up all**: Installs every agent that is not ready at the same time, then opens them one by one. When one is ready, the next one opens.
- **Older servers**: When the computer cannot install or sign in for you, the step opens a terminal with the command typed in.
- **Outdated or other agents**: **Update** or selecting the agent opens its page in **Settings → Providers**. **Browse** opens the ACP Registry.
- **Desktop CLI**: Click **Add to PATH** if the `fox-app` command isn't yet on your shell `PATH`.
- **From a chat**: When an agent is not installed or not signed in, its banner offers **Set up**, which opens this page with that agent's setup started.

Installs and sign-ins go on while you look at other steps. **Continue** works once one agent is ready. **Skip this step** goes on without one.

## Permissions of this Mac

In the desktop app on a Mac, a tile beside the agents counts the permissions Fox has. **Grant** opens System Settings with a small Fox card next to it, which leads you through what is missing. It is optional, and you find it again in **Settings → Computer control**. On Linux, computer control is set up there too. See [Computer control](./computer-control.md).

## Phone and tablet

Press **Pair a phone or tablet**. Fox opens in the phone's browser, so there is nothing to install and no account to make.

1. **Connection**: Choose how the phone reaches this computer. Fox starts with a way that already works.
   - **Same network**: The phone is on the same Wi-Fi. Until you allow it, only this computer can open Fox. **Allow and restart Fox** changes that, then brings you back to this page. The restart stops running agents.
   - **Tailscale, from anywhere**: Works away from home too. If Tailscale is installed but signed out, **Sign in to Tailscale** opens its page in your browser and waits for you. The phone needs the Tailscale app, signed in to the same account.
2. **Scan the code**: Point the phone's camera at it. When the phone joins, Fox shows its name.

The code works once, for five minutes, and stops working when you go back or close the dialog. Remove a phone at any time in **Settings → Sharing & access**.

Signing in never changes Tailscale settings you made. If Tailscale refuses because of them, sign in with Tailscale itself.

**Use the T3 Code app instead** appears when T3 Connect is available. Scan the QR code for iOS or Android, then sign in to T3 Connect on both devices.

## Your work

Press **Find my projects** to look through your agent history. Nothing is read before that. **Import** brings in the checked projects and moves on to the next step. If you quit during an import, setup opens here again with the same projects checked. This part needs a ready agent.

In the desktop app, if this computer has a Ghostty config, **Use my Ghostty look** takes its colors, font and cursor. **Undo** puts your own back.

Under **FoxDB**, enter a project folder and press **Open and index**.

### What is found

T3 Code scans directories used by Claude Code, Codex, and Pi (turn on Pi under **Add more agents** to include Pi sessions).

- Git repositories active in the last 30 days with at least three conversations are pre-selected (excluding already-added projects). Use **Review all** to customize the selection.
- Your home directory, the system temporary directory, and `Downloads` are never offered on their own. Add one as a project first, for example `fox-app project add ~`, and it appears in **Review all** with its conversations.
- Codex chats kept in its scratch folder count toward their Codex project.
- Conversations active in the last 30 days are imported so you can continue them in T3 Code.

### Import limits

Conversation import is best-effort:

- Keeps the first user prompt and the most recent visible user/assistant messages (up to 200 messages total), omitting tool activity and attachments.
- Skips malformed/empty sessions, files over 4 GiB, sessions over 32 MiB of kept text/metadata, or sessions with over 100,000 records.
- Each import pass reads up to 100 conversations and 4 GiB per project. To import more, or conversations older than 30 days, use [Import](./import-chats.md); already-imported conversations are skipped.
