# Claude

Fox drives your Claude Code installation, login, skills, and plugins.

## Set up Claude Code

Click **Set up** next to Claude Code on the Welcome page, or open Claude Code in **Settings → Agents & accounts**. Fox installs Claude Code with Anthropic's installer if it is missing, then starts Claude Code's own sign-in.

- Sign-in happens at claude.ai in your browser. Fox never asks for your Claude password.
- **Another device**: claude.ai shows a code after you sign in. Paste it into Fox.
- **Sign-in method**: Choose **Claude subscription** or **Anthropic Console**.
- You can still run `claude auth login` yourself, or choose **Do it in a terminal instead**. See [provider setup](./install.md#providers).

## Multiple accounts and presets

Isolate separate Claude accounts or router presets with distinct `CLAUDE_CONFIG_DIR` directories:

```bash
mkdir -p ~/.claude_personal
CLAUDE_CONFIG_DIR=~/.claude_personal claude auth login
```

Add a second Claude instance with **Add provider** in **Settings → Agents & accounts**, pointing **Config folder** to `~/.claude_personal` (leave empty for the default directory). Always use `CLAUDE_CONFIG_DIR` rather than `HOME` so system keychain paths stay intact.

- Existing chats can only switch between Claude instances sharing the same config directory.
- Put API keys and endpoint overrides in **Environment variables** (not **Launch arguments**).
- Paths in `--settings` and `--append-system-prompt-file` expand `~` to the server's home directory; other relative paths resolve from the chat's workspace.

## Compact long conversations

- **Auto-compact threshold**: Set **Auto-compact after** (`100000`–`1000000` tokens) in the Claude instance settings to trigger summarization earlier without changing the model's context window.
- **Background compaction** in **Settings → Labs** lets T3 prepare a summary on a copy of the conversation. Each summary [counts toward Claude usage](https://code.claude.com/docs/en/settings-reference#precomputecompactionenabled), even if you never use it. Set `"precomputeCompactionEnabled": false` in Claude's settings to skip background summaries while keeping automatic and manual compaction. While a server the agent started is running, such as a dev server or a database, Claude compacts the conversation in place, because switching to the copy would stop that server.
- **Manual compaction**: Send `/compact` in chat.
- **Idle compaction (>200k tokens)**: Configure **Settings → Agents & accounts → Advanced → Compact idle chats** (overridable per instance):
  - **When you return** (default): Shows a **Compact** chip next to Send once Claude's prompt cache expires (~1 hour on subscriptions, 5 min on API/Bedrock/Vertex). Click it to switch to **Keep** if you want full history.
  - **Before the cache expires (beta)**: Automatically sends `/compact` shortly before the cache expires while history is still cached (falls back to **When you return** if missed).
  - **Never**: Disables idle compaction prompts.
  - **Scheduled tasks**: After a task continues a chat, Fox sends `/compact` right away when the next scheduled run in the same conversation comes after the cache expires. Runs started by a webhook do not trigger this. **Never** turns this off.

## Steering, usage limits, and tasks

- **Steering**: When you steer, T3 immediately asks Claude to move eligible shell commands and subagents to the background. Claude can then read your message while the work continues. The chat keeps waiting for the moved work. Other tools may need to finish first. If Claude exits or drops the message, T3 queues it for the next turn.
- **Usage limits**: Mid-turn limit hits display the window and reset time; Claude holds the turn until reset, or you can stop and resume later.
- **Task lists**: Add `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` in the instance's **Environment variables** to show Claude's task list progress in web and desktop chats.
- **Auto mode**: Uses Claude Code's native auto mode (disabled if `disableAutoMode` is set in Claude's managed, user, or project settings). See [Permission modes](./permission-modes.md).

## Skills and MCP sign-in

- **Skills**: Loaded from `<CLAUDE_CONFIG_DIR>/skills`, the project's `.claude/skills` (config dir wins on name collisions), and enabled Claude plugins (e.g. `plugin:review`). Invoke via `$`. Send `disable-model-invocation` skills one per message.
- **MCP OAuth**: When a Claude MCP server needs sign-in, open **Settings → Tools**, select **Sign in** next to the server, approve in your browser, and paste the final redirect URL into Fox (**Finish sign-in**). Connectors added on `claude.ai` authenticate there instead.

## Claude in Chrome

When the [Claude in Chrome extension](https://code.claude.com/docs/en/chrome) is installed in a common Chrome, Edge, Brave, or other Chromium browser profile on the computer that runs Claude, new Claude sessions start with Claude in Chrome on. Ask Claude to use your browser when a task needs your signed-in sites. Claude still uses Fox's own browser for normal preview work.

- You need a direct Anthropic `/login` plan. The extension must be on and signed in to the same Claude account. Claude Code keeps Chrome off for API keys, `setup-token`, Bedrock/Vertex, WSL, and organizations that block it. The first connection can ask you to restart your browser.
- Fox looks for the extension only on the computer that runs Claude. Claude Code picks the browser it connects to.
- If Fox does not find your browser profile, add `--chrome` to **Launch arguments**.
- To turn it off, add `--no-chrome` to **Launch arguments**. You can also set `CLAUDE_CODE_ENABLE_CFC=0` in the instance's **Environment variables** or in your user or managed Claude settings. Or turn off **Enabled by default** in Claude Code's `/chrome` menu.
- Turning off **Settings → Browser & devices → Agent browser access** only stops Fox from turning it on automatically. Your explicit Claude in Chrome settings still apply. Project settings cannot turn it on.
- Claude acts on sites under your normal Claude permissions. Your permission mode and rules decide when it asks first.

## OpenRouter and DeepSeek

Use other companies' models with your own key, billed by them as you go. They run in Claude Code, so tools, permission modes and Stop work as they do with Claude. Your Claude account is not used, and you don't need one. For DeepSeek's own agent, see [DeepSeek Harness (dsh)](./providers-acp.md#deepseek-harness-dsh).

1. Open **Settings → Agents & accounts → Add provider** and choose **OpenRouter** or **DeepSeek**. On the Welcome page, both are under **Add more agents**.
2. Paste your key. For OpenRouter you can choose **Sign in with OpenRouter** instead. Fox checks the key and tells you if it is wrong or the account has no credit.
3. Pick the models you want. For OpenRouter, search the list; it shows only models that can use tools. Each row shows how much the model can read, and its price where the vendor lists one.
4. Start a chat and choose one of those models. The first one you picked starts new chats.

To change the key or the models later, open the provider in **Settings → Agents & accounts** and choose **Change** next to **Key and models**.

- Claude Code must be installed on the computer that runs the chat. If it is missing, the provider's page offers to install it.
- The key is stored with your other provider keys and sent only to OpenRouter or DeepSeek. Keys and endpoints in your environment, your Claude settings or a project's Claude settings are ignored for these providers, and your own Claude provider never sees this key.
- Each provider has its own Claude config folder, so skills and plugins from `~/.claude` don't load there. A project's `.claude/skills` do.
- They need Claude Code 2.1.222 or newer. Fox starts nothing on an older one and asks you to update.
- Fox writes titles, branch names and commit messages with your other providers. It uses OpenRouter or DeepSeek for this only when you choose one in Settings, or for a chat that runs on one when no other provider can. It then uses the cheapest model you picked. Suggested next messages are off for these chats, because each one would cost you a request.
- Claude Code also does small jobs of its own, such as naming things. With OpenRouter these use the cheapest model you picked. With DeepSeek these and subagents use DeepSeek Flash.
- Prices and sizes are the ones listed when you last saved. Choose **Change**, then **Save**, to read them again. Your bill is on the vendor's site.
- OpenRouter says Claude Code is only guaranteed to work with Anthropic's own models there. If a model stops early or misuses tools, try another one.
- You can use the phone app to chat with these providers, but add them on the computer or in the browser.

## Local routers

Create a separate Claude instance with its own **Config folder** and set the router's address and key in **Environment variables**: `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (mark it Sensitive), and `ANTHROPIC_API_KEY` left empty. Add its models with **Add custom model**. See [Claude Code Router](https://github.com/musistudio/claude-code-router).

**CLIProxyAPI**: To keep Claude's prompt cache working through a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) hub:

1. Add `t3-code` to `upstream.claude.header-defaults.native-entrypoints` in the hub's config. Without it, the hub rewrites Fox's requests, and a chat can write most of its conversation to the cache again.
2. Then add `ENABLE_PROMPT_CACHING_1H=1` to the Claude instance's **Environment variables**. Without it, the cache lasts 5 minutes instead of 1 hour.
