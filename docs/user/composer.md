# Messages and context

Use the composer to send prompts, attach files, reference chats or pull requests, invoke skills, and steer or queue follow-ups.

## Limits and large pastes

- **Message length**: Up to 120,000 characters.
- **Large pastes**: Pasting 32 KiB+ of text (or any paste that would exceed the message limit) turns it into a text-file attachment so it doesn't bloat the prompt. Use `Cmd+Shift+V` (Apple) or `Ctrl+Shift+V` (Windows/Linux) to paste inline instead.

## Formatting

The composer renders Markdown live as you type and reveals raw markers when your cursor enters styled text. The agent receives the exact Markdown you typed.

- Disable live styling, list continuation and nesting, and wrapping of selected text in **Settings → Chat → Rich text composer**.
- Standard Markdown triggers (`- `, `1. `, `- [ ] `, `> `, `# `, `---`, and ` ``` ` + Enter) create lists, quotes, headings, rules, and code blocks.
- In lists/quotes, `Shift+Enter` continues (or exits on an empty line), and `Tab` / `Shift+Tab` indents or outdents.
- In code blocks, `Enter` keeps indentation, `Tab` / `Shift+Tab` indents selected lines, and closing ` ``` ` + Enter (or two blank lines) exits the block.

## Attach files

Attach up to **100 files** per message:

- **Images**: Up to 10 MiB each, 80 MiB total per message. HEIC/HEIF photos are converted to JPEG, and oversized photos are resized automatically.
- **Other files (including videos)**: Up to 50 MiB each (subject to computer limits). On web and desktop, you can attach files up to 2 GiB each on this computer or over a direct LAN or Tailscale connection. Video attachments pass a file path. Only [Antigravity](./providers-antigravity.md#skills-and-attachments) sends supported videos natively to Gemini models.

Files upload to the computer as soon as you attach them, and all uploads must finish before sending. Provider and model limits still apply.

- **Web and desktop**: Drag, paste, or pick files. Reloading before an upload finishes requires re-attaching.
- **Mobile**: Pick files, share into Fox via the system share sheet, or drag images in Android split screen.

In the desktop app, when the chat runs on this computer, drag a
folder onto the composer or choose **Folder…** from the attach button to add its
path. Nothing is uploaded, so there is no size limit; the agent reads the folder
in place.

See [images and videos](#images-and-videos-in-messages) for previewing and saving media.

## Send while the agent is working

Choose your default follow-up behavior in **Settings → Chat → Follow-up behavior** (per client):

- **Queue**: Holds the message on the server for the next turn.
- **Steer**: Injects the message into the running turn (when supported by the agent).

Shortcuts while a turn is running:

- **Opposite action**: `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) uses the non-default action. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`. On mobile, long-press the send button or use `Cmd/Ctrl+Return` on a hardware keyboard.
- **Send oldest queued message now**: `Ctrl+Enter` sends the first queued message immediately outside the terminal and other text inputs (including while typing in the composer on macOS, or when the composer is empty on Windows/Linux). `Cmd+Shift+Enter` (macOS) or `Ctrl+Shift+Enter` (Windows/Linux) works from anywhere outside the terminal, including while typing in the composer. Remap `thread.steerQueuedMessage` in **Settings → Keyboard shortcuts**.

- **Edit most recently queued message**: `Option+Up` (macOS) or `Alt+Up` (Windows/Linux) at the start of the composer (`thread.editQueuedMessage`).

Slash commands (such as `/compact` or `/context`) wait for the current turn to finish rather than steering into it. [Goal](#goals) commands are the exception.

## Queue messages offline on mobile

Mobile keeps local copies of draft attachments so you can preview them and queue messages offline. Uploads resume on reconnect, and drafts/queued messages survive app restarts and T3 Connect sign-out (restored when signing back into the same account).

## Custom models and defaults

- **New chat model**: New chats use the project's default model, or the computer's if the project has none or its provider is turned off. Set either in **Settings → Agent defaults** on web or desktop. With no default set, web and desktop reuse the current chat's model or your last pick, and mobile reuses the last model you picked for a new chat. If there is nothing to reuse, Fox chooses a model automatically.
- **Remembered options**: Fox remembers the options you last used with a model. Leaving reasoning level or service tier unset uses the provider's default.
- **Custom models**: Add unlisted models under **Models** on a provider's page in **Settings → Agents & accounts** (not supported for Antigravity, which uses its account catalog).
- **Rename a built-in model across all clients**: Add an entry in the server's `userdata/settings.json`:

```json
{
  "providerInstances": {
    "codex": {
      "driver": "codex",
      "config": { "customModels": [{ "slug": "gpt-5.5", "name": "Team GPT" }] }
    }
  }
}
```

## Quote an assistant response

- **Web and desktop**: Select text in an assistant message, an HTML preview in the chat or an expanded proposed plan and click **Cite** in the toolbar next to the selection. Click the pencil on the chip to add or edit a comment; click the chip to jump back to the source.
- **Mobile**: Long-press an assistant response or proposed plan, select text, and tap **Cite**. In an HTML preview in the chat, select text and tap the **Cite** button that appears. Tap a quote chip to edit its comment, remove it, or jump to the source.

Quoted text and comments count toward the message length limit and are preserved across copy/paste and [stashed prompts](#prompt-stash).

## Recall a sent prompt

On web and desktop, press `ArrowUp` in an empty composer to recall earlier prompts in the chat. Older prompts load as you reach them. Press `ArrowDown` to move forward. Recall restores prompt text along with chat and computer mentions. Editing a recalled prompt turns it into a normal draft.

## Suggested next prompt

After a turn completes, the empty composer shows a predicted next message (tab complete) for providers that support it. It is on by default. Turn it off in **Settings → Agent defaults → Suggest next prompt** (web and desktop). Each computer keeps its own setting.

- Press `Tab` or `Right Arrow` to accept or `Escape` to dismiss. On mobile, type a space in the empty composer to accept.
- Each suggestion uses one cached request against your plan's usage. Predictions never run tools.
- Open chats may need a restart to pick up a change to the setting. Codex needs CLI version 0.165+ (update in **Settings → Agents & accounts**).

## Edit an earlier prompt

On web and desktop, select **Edit from here** under a sent message to rewind the conversation to before that message and return it to the composer:

- **Revert and keep changes**: Rewinds the conversation only.
- **Revert files too**: Restores workspace files to the checkpoint before that message (including your own edits). Fox keeps the files as they were for 7 days: **Undo** above the message box puts them back and removes what changed since; **Revert files again** brings those changes back. Undo is there only while the chat works in the same folder. It does not bring back messages, or files that Git ignores. Only available for a chat in a folder copy when no other chat or active session shares that directory.

If an agent left a program running that can change these files, such as a dev server, Fox shows you every such program with its command, its chat and when it started. Fox stops them only after you agree, and never stops a program it did not show you. You may be using one of them yourself, such as a terminal that the agent opened, so read the list first. Fox leaves out programs that everything on your computer shares, such as `ssh-agent`. Switching branches, pulling, checking out a pull request in the project folder, and keeping or undoing a race work the same way, except in a folder where every agent had full access: there Fox goes on without a list. Fox also waits while another chat works in the same folder.

Fox cannot find every program. It misses one that left Fox's control, such as a browser or a service that the agent started, one that hides where it came from, and all programs on Windows. If you are not sure, stop them yourself before you rewind.

Rewinding removes later messages from the active chat and provider history (requires provider rewind support), but cannot undo external actions or separate provider memory.

## Saved prompts

Keep a message you send often. Choose **Save as prompt** under a sent message, or type `/save-prompt` in the message field. Give it a name, and choose whether it belongs to this project or to all projects.

- Type `/` and its name to put it into your message. Each row says where the prompt comes from. If one name is there twice, the prompt of this project comes first. On web and desktop, the search field finds it too.
- Write a blank as a name in braces, such as `{file}`. Fox asks for it each time. A blank you leave empty stays as written.
- **In the project's files** saves it as `.fox/prompts/<name>.md`. Commit that file to share the prompt with everyone who works on the project.
- To use, change or remove prompts on web and desktop, open the attach menu and choose **Saved prompts**.
- On a phone, touch and hold the copy button under a sent message to save it.

## Prompt stash

On web and desktop, press `Cmd+S` (macOS) or `Ctrl+S` (Windows/Linux) to stash the current draft and its attachments (wait for uploads to finish first). Press the same shortcut in an empty composer to restore the stash (or open the stash menu if you have multiple).

- Holds up to 100 prompts in browser storage; stashes are never auto-deleted.
- Stashes with uploaded files must be restored in their original computer. Uploads expire after 24 hours; use **Attach again** or remove expired files before sending.

## Read replies aloud

Choose a speech provider in **Settings → Voice → Read aloud**, then use **Read aloud**
beside a completed assistant reply. Select it again to stop playback. Leaving the
chat stops it; on mobile, screens opened over the chat, such as a file preview, keep it
reading. Code blocks are skipped by default.

The paragraph and the word being read are highlighted, and the chat scrolls along until
you scroll away. ElevenLabs reports when each word is spoken. For Grok TTS, OpenRouter and local
models, the highlighted word is an estimate unless you download **Word timing** (about 200 MB) in
**Settings → Voice → Read aloud**. With it, your computer lines the reply's words up with the
audio, and reading picked up at a word starts right on it rather than at its sentence. Words not
written in the Latin alphabet are still estimated.

While a reply is read, a small player above the composer pauses, stops, and changes the speed,
and brings you back to the word being read after you scroll away. Click or tap any word in the
reply to continue reading from it. You can also select text in a reply and choose **Read from
here**.

System voices run on your device. Grok TTS, OpenRouter, and ElevenLabs send the reply text
through your selected computer and use API billing. They share the API keys saved for dictation. Choose a model and
voice, then use the preview to try it. For OpenRouter, you can choose **Sign in with OpenRouter**
instead of pasting a key: OpenRouter creates a key for your computer after you approve it. If
your computer isn't reachable over HTTPS or on this computer, OpenRouter shows a code to paste
back into Fox instead.

**Local model** reads replies on your selected computer, so the text never leaves it.
Download a model once from the same settings page. After a Fox update, the first playback
may need an internet connection to update the speech engine. It reuses your downloaded models.
The list starts filtered to your language, so clear the filter to see every model.
Kokoro (about 220 MB) is the default, with natural English voices plus Spanish, French, Hindi,
Italian, and Portuguese. Qwen3-TTS 1.7B (about 2.8 GB) sounds the most natural and reads numbers
and units best in ten languages, but needs a GPU and about 7 GB of memory; Qwen3-TTS 0.6B (about
2 GB) is close behind and lighter. Tiny models such as Kale TTS, Piper, Kitten TTS Mini, and
Pocket TTS stay fast without a GPU, while the largest need a GPU and several gigabytes of memory.
Models with recorded voices imitate speakers from LibriTTS-R audiobook recordings. A few models
are licensed for non-commercial use only, and their descriptions say so. Like dictation models,
they reuse a copy already in the Hugging Face cache, and on web or desktop you can paste the path
of a copy elsewhere and choose **Use existing**. Local models use the GPU through Metal on Apple silicon Macs and Vulkan on Windows
and Linux, and run on macOS, Windows, and Linux with glibc 2.28 or newer.

On mobile, **Background playback** allows speech to continue while the app is in the background.

## Voice input

Dictate into the composer with the microphone button or `mod+shift+d` (web and desktop). Audio stays on-device or goes only to a computer/provider you explicitly choose in **Settings → Voice**. See [Voice input](./voice-input.md) for setup, mobile dictation, and microphone priority.

## Queued messages

Queued messages appear at the end of the chat (web/desktop) or above the composer (mobile). From a queued message you can:

- **Send now**: Injects it immediately into a running turn (or moves a slash command to the front of the queue).
- **Edit**: Opens the message and its attachments in the composer without losing your existing draft.
- **Remove**: Cancels the queued message.
- **Change the order**: Drag the handle, or focus it and press the arrow keys. On a phone, drag the handle or use the message's menu.
- **Send all as one**: With two or more waiting messages, joins them into one in order, with all files and references. Commands, messages for another model and messages from others stay on their own. A joined message that would be too long or hold too many files continues in the next one. **Undo** brings the messages back until the agent starts or you edit the joined message.

To stop every chat at once, search for **Stop everything** or use the **File** menu of the desktop app. Fox asks first and names the chats. **Continue everything that I stopped** goes on with those chats, each with its waiting messages. A chat you worked in since then stays as it is.

Above a paused queue you see why it waits, such as **Paused because you stopped the agent**, with **Resume**.

If you stop the agent, the server restarts, or you use **Edit from here** on a turn that hit a usage limit, queued messages pause in order. Click **Resume** in an empty composer (or send a new message) to continue. When the provider supports native continuation, **Resume** continues without sending a new prompt.

If a restart interrupts `/compact` and [**Continue chats after restarts**](./updating.md#continue-chats-after-restarts) is on, Fox retries the compaction. Once it succeeds, messages that were waiting for it send in order. Messages you had already paused stay paused.

## Commands and skills

Type `/` for commands or `$` for skills from the selected computer and provider.

Type `:skill-name` to use the same skill picker as a text expander on web, desktop, or mobile. Choosing a local skill inserts its instructions into your draft, without the YAML metadata. Edit or remove the text before sending; the skill file stays available for reuse. Unreadable or truncated files leave your draft unchanged. Remote-only skills still use `$` invocation.

- Skills also appear in the `/` menu unless you disable **Settings → Chat → Show skills in slash menu** (under Advanced).
- Provider commands must start the message. `/model` and `$` skills work on any line.
- `/fork` opens a new chat with the conversation through the last completed agent reply.
- `/compact` reduces context usage when supported by the provider.
- `/clear` starts a fresh provider session in the same chat (earlier messages and diffs stay visible above a **New session** divider).
- After adding or changing skills, plugins, or MCP servers, run **Restart agent session** from the command palette so your next message picks up the new config.
- Turn on **Settings → Appearance → Chat details → Context window** to view reported context usage. For automatic idle compaction on Claude, see [compact long conversations](./providers-claude.md#compact-long-conversations).

## Goals

A goal keeps an agent working until checks pass. Fox runs the checks, so the agent's word does not count.

1. Type `/goal` and what must be true, or choose **Until it is done** in the **More composer controls** menu or the command palette.
2. Fox lists the test, type check, build and lint commands of the project. Keep, edit or remove them, or add a **Command** or a **Page** that must show a text.
3. Set the limits for minutes, turns and tokens. An empty limit is no limit. Tokens count only when the provider reports them.
4. Select **Start**.

After each turn Fox runs every check in the chat's folder. When one fails, the agent gets its output and goes on. When all pass, another agent looks at the change once without editing it. If no other agent or model is ready, the same model looks in a new chat and the result says **same model**.

- **The line above the message field** shows the goal, how it stands, the checks that passed and the time. Select it for outputs, exit codes, limits and turns.
- **Pause** and **Stop** also end the running turn and the helpers that the chat's agent started for this goal. A race or helpers that you started yourself go on; Fox then says that a race is still running. **Edit** changes the goal, checks and limits. The agent cannot change them.
- **Tests were changed** lists test files and check settings that differ from the start of the goal.
- **Without checks** another agent decides alone.
- **No progress**: when the same failure returns twice, the agent is asked for one other approach. With **Another agent may take over** a different ready agent goes on. After that Fox stops and lists what is missing.
- **Usage limits**: with **Another agent may take over** the goal moves to another ready agent. Otherwise it waits for the reset.
- **Changed since** means files changed after the checks ran. Select **Check again** to run them on the files as they are now. The checks of a turn carry the same mark.
- The goal goes on after a restart of Fox. The time paused, asleep, or waiting for your answer does not count.

`/goal pause`, `/goal resume` and `/goal clear` act on the goal of the chat.

A chat that already has a goal kept by Codex, Claude or OpenCode keeps it. `/goal` still controls that one until you clear it.

## Context in your message

Attached context—files, terminal excerpts, diff/file review comments, preview annotations, pull requests, and chats—appears as inline chips at your cursor. Click a chip to inspect or open its source; copy/paste and [Prompt stash](#prompt-stash) preserve chips across drafts.

- **Pull requests (`#`)**: On web and desktop, type `#` to browse recent PRs in the current repository (linked PRs appear first), type digits to match by number, or type a word to search by text.
- **Chats (`@`)**: Type `@` and part of a chat title to reference a chat on the same server (or on a linked computer when Linked computers is enabled). You can also drag chats from the sidebar onto the composer, or paste a copied chat link. The prompt carries only a reference—the agent reads the chat on demand. Dropping a chat from an unlinked computer attaches a snapshot transcript file instead.
- **Projects (`@`)**: Type `@` and part of a project name to insert its folder path. Projects on the chat's computer appear with their full paths, even outside the current workspace. This references the project folder without changing the chat's workspace; the agent's file access permissions still apply.
- **Models (`@`)**: Type `@` and part of a model or provider name (e.g. `@opus` or `@opus:opencode`) to reference a model in your prompt (such as for delegation) without changing the chat's model.
- **Images vs. files**: Images keep a thumbnail shelf above the composer plus optional inline chips; files live only as inline chips (deleting the last chip removes the file).

## Attached files

Select any file chip in a draft or sent message to preview it (syntax-highlighted code/JSON, rendered/raw Markdown/HTML/CSV/TSV, audio playback, and ZIP folder browsing). Select **Load anyway** when a remote attachment exceeds the preview download limit.

When a preview asks for a file password, enter it and select **Unlock**. Fox uses the password on your device. Web and desktop can unlock supported PDF, ZIP, Office, and OpenDocument files. The mobile app can unlock ZIP attachments, and Android can unlock PDFs. Ebooks protected by DRM need a compatible reader.

## Images and videos in messages

Select an image or video attachment or link to preview it.

- **Web and desktop**: Right-click media to save it or copy its path/URL.
- **Desktop**: Right-click media or any file link and choose **Copy file** to paste the file itself into Finder, Explorer, or another app. A file on a remote computer is downloaded first. On Linux with Wayland, return to Fox if you switched away during the download; the copy finishes then.
- **Mobile**: Long-press a thumbnail and choose **Save or share**.

File links point to the file on that computer, so moving or deleting the original breaks the preview—save a copy if you need to keep it.

## Files outside the workspace

Following an agent's file link to a file outside the workspace opens it read-only. External HTML files cannot load neighboring scripts, styles, or images.

## HTML and PDF files in the file viewer

On web and desktop, HTML and PDF files open rendered (HTML previews are sandboxed from your Fox session; line-specific HTML links open source view). On mobile, PDFs open in the native iOS viewer or an installed Android viewer.

## Choose the speed of the model

The model picker has a **Speed** line under the thinking steps. It lists what the chosen model offers, such as **Standard**, **Fast** and **Ultrafast**. Standard is the default. When the agent reports what a faster speed costs, the text stands below the choice. A model with one speed says **Speed: Standard only**. For Claude, Claude Code itself reports which models have Fast, which can cost extra. Each chat keeps its own choice, and the model button shows **Fast** or **Ultrafast** while it is on. To get there by keyboard, press `Cmd/Ctrl+K` and type "speed".
