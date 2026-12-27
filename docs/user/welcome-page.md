# Welcome page

The Welcome page sets up Fox in a few short steps on a fresh local installation. You can skip every step. Only a ready agent matters for chatting.

1. **Welcome**: Start setup or skip it.
2. **Look**: Light or dark, theme, code colors, and how much of the agent's work a chat shows. Each choice changes Fox right away. In the desktop app, if this computer has a Ghostty config, **Use my Ghostty look** takes its colors, font and cursor, and **Undo** puts your own back.
3. **Agents**: Install and sign in to an agent.
4. **Your Mac**: Let agents use your apps. Only in the desktop app on a Mac.
5. **Your work**: Import projects and chats, and index a project with FoxDB.
6. **Phone**: Connect the mobile app. Only when T3 Connect is available.
7. **Ready**: See what is set up and what you skipped, with a button back to each step, and a few of your keyboard shortcuts.

**Back**, **Skip this step** and **Continue** are always at the bottom. Click the progress bar at the top to jump to a step. On the keyboard, **Enter** presses the main button, **Escape** skips the step, and the left and right arrows move between steps, or between choices inside a group. If you close or restart Fox, setup opens at the same step.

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

## Your Mac

In the desktop app on a Mac, this step lists each permission and shows when it is allowed. **Set up** leads you through the permissions that let agents use your apps, one at a time, then brings you back. It is optional, and you find it again, also on Linux, in **Settings → Computer control**. See [Computer control](./computer-control.md).

## Phone

Scan the QR code for iOS or Android, then sign in to T3 Connect on both devices. If T3 Connect is unavailable or disabled by policy, pair with a code from **Settings → Sharing & access**.

## Your work

Press **Find my projects** to look through your agent history. Nothing is read before that. **Import** brings in the checked projects and moves on to the next step. If you quit during an import, setup opens here again with the same projects checked. This part needs a ready agent.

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
