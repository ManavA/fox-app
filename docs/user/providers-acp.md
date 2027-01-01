# ACP providers

Fox can run any coding agent from the official [ACP Registry](https://agentclientprotocol.com/get-started/registry) or any local ACP-compatible command. Enable built-in providers such as Codex, Claude, Grok Build, OpenCode, Pi, GitHub Copilot, and Antigravity directly in **Settings → Agents & accounts**.

Fox negotiates ACP v2 preview when supported and falls back to ACP v1 automatically. For `claude-agent-acp`, set `CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=0` in the instance's computer overrides if you need ACP v1.

## Add an agent

- **From the ACP Registry**: Open **Settings → Agents & accounts → Add provider**, search under **More agents** for an agent compatible with your server, click **Choose**, then **Add provider**. Fox then opens its settings, where you sign in. Registry agents are third-party code—review an agent's source and license before adding it. On mobile, choose **Add provider → ACP Registry**; the agent is downloaded onto each computer you chose when you add it.
- **Local ACP command**: Choose **Add provider → Set up manually → Run a local command**, then enter the command, its literal arguments (one per row—no shell expansion), and a display name. On mobile, choose **Add provider → Enter manually** and set **Agent source** to **Local command**.

## DeepSeek Harness (dsh)

dsh is DeepSeek's own agent. To use DeepSeek models in Claude Code instead, choose [**DeepSeek**](./providers-claude.md#openrouter-and-deepseek).

1. Open **Settings → Agents & accounts → Add provider** and choose **DeepSeek Harness (dsh)**. On the Welcome page it is under **Add more agents**.
2. If dsh isn't installed, choose **Install**. Fox opens a terminal with `npm install -g @deepseek-ai/dsh` typed in, and runs it only after you press Enter. dsh needs Node.js 24.22.3 or newer, but not version 25, and about 1.2 GB of space, part of it for npm's download cache.
3. Run `dsh web` on the computer running dsh and sign in to your DeepSeek account. In Fox, choose **Check again**, then **Add**. You can also add dsh with an API key. Fox checks any key you enter before saving it.

To change the key, open dsh in **Settings → Agents & accounts** and choose **Change** next to **DeepSeek API key**. If you added dsh earlier as a local command, Fox sets that one up instead of adding another. Its old chats open too, and now follow the permission mode you choose in Fox.

- The model picker groups models under **DeepSeek account** and **API key**. When your account is available, DeepSeek-V4.1-Flash on the account route is the default.
- **Supervised** asks before every command, file change, web request and MCP tool. Reading and searching files, FoxDB and looking up Fox's own tools don't ask.
- **Auto-accept edits** lets dsh change files in the project and use Fox's own tools without asking. It asks before everything else, including every command and any change outside the project, temporary folders included. **Auto** does the same, because dsh has no automatic review that Fox can use.
- **Full access** never asks.
- A plugin in your own dsh setup that allows a command doesn't skip Fox's question. One that answers dsh's approval requests does.
- An approved command can reach the network, because dsh's sandbox limits only which files it can change.
- dsh's subagents can't ask you. Outside **Full access**, what would need your approval is refused for them.
- dsh's models read text only, so they can't see screenshots from the browser or computer control.
- dsh opens no chat while one of your MCP servers fails to start. The message names the server and can take a minute to appear; turn it off in **Settings → Tools**.
- Fox's checks and titles don't show up in dsh's own history. Your chats do.
- You can use the phone app to chat with dsh, but add it on the computer or in the browser.

### Install dsh on another drive

1. Run this yourself in a terminal, with your drive's path: `npm install -g @deepseek-ai/dsh --prefix "/Volumes/Drive/dsh" --cache "/Volumes/Drive/npm-cache"`.
2. In Fox, choose **Settings → Agents & accounts → Add provider → Set up manually → Run a local command**. Enter `/Volumes/Drive/dsh/bin/dsh` as the command and `acp` as its argument.
3. Open the new provider and choose **Change** next to **DeepSeek API key**.

On Windows the command is `dsh.cmd` in the folder you gave as the prefix. dsh keeps its chats and settings in `.dsh` in your home folder. To move those too, set `DSH_HOME` in the provider's **Environment variables**. While the drive isn't connected, dsh can't start. On a Mac, use a drive formatted as APFS or Mac OS Extended; npm needs links that exFAT doesn't have.

## Installation and updates

Registry agents run on your Fox server (including when accessed remotely) and install under `<t3-home>/tools/<agent-id>/<version>/` with SHA-256 verification when provided. Fox checks for Registry updates in the background and installs them on the next provider refresh. Set **Executable override** to use your own local binary instead.

## Sign in

Open the agent's account section in **Settings → Agents & accounts** and click **Sign in** (choose an auth method if multiple are offered).

- **Browser sign-in**: Opens the auth URL on your device while the agent runs on the server.
- **Terminal sign-in**: Runs in an in-app terminal on the server (or uses a response field on mobile).
- **API keys**: Add required variables in the instance's **Environment variables**.

Credentials stay in the agent's own store; changing a shared login stops running chats for that agent on the server while keeping history.

## Models, commands, and native sessions

- **Models & options**: Reported automatically by the agent in the model picker. Add unlisted model IDs under **Custom models**.
- **Commands & skills**: Agent slash commands appear under **Provider** in `/`; `$`-prefixed commands appear in the `$` skill menu.
- **Native sessions**: When supported by the agent, select it in **Settings → Agents & accounts**, choose a project, and select **List sessions** to import existing sessions into Fox chats. On mobile, open the agent in **Settings → Providers** and tap **Native sessions**.
- **Text generation**: Select an ACP model in **Settings → Agent defaults → Text generation model** to generate titles, commit messages, and PR descriptions.

## Permissions and terminals

Generic ACP agents offer **Full access**. Fox can answer the approval requests they send, but it can't guarantee they ask before running a command or editing a file. To review these actions in Fox, choose an agent that offers **Supervised**. DeepSeek Harness has a dedicated permission integration described above.

ACP agents enforce their own sandbox rules. Devin can run commands in Fox terminals. Other agents can report output from their own terminals.

- **Supervised**: Shows approval requests in chat.
- **Auto-accept edits**: Auto-approves edits inside the chat's folders; asks for everything else.
- **Auto** and **Full access**: Approves automatically, risky actions included. DeepSeek Harness (dsh) still asks in **Auto**.

File reads and searches never wait for approval. Devin runs commands in Fox terminals; other agents run their own terminals and report output/exit status.

## Token usage

Fox records per-turn token usage from any ACP agent that returns standard `PromptResponse.usage` counters (leaving turns as unavailable when an agent omits `usage`). Older agents that report cumulative session totals instead of per-turn counters can inflate recorded turn totals until fixed upstream.

## Checkpoints

Checkpoint rollback restores workspace files as usual. Because ACP agents cannot rewind their own conversation, the next turn starts a fresh session with the kept conversation history.
