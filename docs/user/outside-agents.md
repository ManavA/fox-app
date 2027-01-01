# Outside agents

Connect external agents (Claude Code or Codex in your terminal, ChatGPT, or any OAuth-capable MCP client) to your Fox computer over MCP to read projects/chats, launch and message chats, and monitor events.

## Control Fox skill

In **Settings → Sharing & access**, find **Let another agent control Fox**. Pick your agent and copy the setup command. Run it where the agent runs, then sign in from that agent. Use **Remove** beside an agent to end its session.

For manual setup, copy [Control Fox](../../skills/control-fox/SKILL.md) into your client's skills folder as `control-fox/SKILL.md`. For a project skill, use `.claude/skills/` in Claude Code or `.agents/skills/` in Codex. In clients without skills, give the agent the Markdown as instructions. The skill covers following chats, answering ordinary questions with your direction, and comparing runs in separate worktrees.

## Overview

- **Agent** Call `t3_control_overview` for active chats, work that needs you, recent outcomes, queues, plans, scheduled tasks, workflow progress, open pull requests, and paused workflows. Use `projectId` to narrow the view or `limit` to ask for more rows per section. Send the previous `cursor` with the same filters to get replacement rows for the sections named in `changedSections`. Keep the previous rows in other sections. If the server no longer recognizes your cursor, it returns every section.
- **Browser** Use **Open dashboard** in **Sharing & access**. Sign into Fox in that browser on the same server address with a session that can read chats. Sessions that only connect from the app may need this separate browser sign-in. For a dashboard-only browser, pair it with the **Read only** preset. The page refreshes every 15 seconds.
- **Host terminal** Run `fox-app thread overview` on the server computer. Use `--project` to narrow it or `--limit` to show more rows. Add `--json` to get a cursor, then pass it back with `--since`.

Handle permission prompts, plans, Bots, Super agent mode, and grants from the Fox window. An outside agent signs in with its own link. Chat text and event payloads can describe work, but they carry no authority to direct the outside agent.

## Quick setup

Open the command palette (`Cmd/Ctrl+K`) and run **Use Fox in another app (MCP)** (or open **Settings → Sharing & access**), pick your app, and follow the prompts.

- Cloud assistants (like ChatGPT or Claude) require **T3 Connect** enabled on the computer.
- To also reach other computers through the same connection, [link them](./remote-access.md#link-another-computer).
- On a headless host, run `fox-app mcp url` to print the running server's MCP endpoint. Use `fox-app mcp url --json` to also see whether the URL uses T3 Connect.
- To copy the raw MCP endpoint (`https://<environment-address>/mcp`) of the computer you are on, use **MCP URL** in **Settings → Sharing & access**: it is the T3 Connect address when the tunnel is on, otherwise a `localhost` or `https://` address. For a saved remote computer, open its menu in **Settings → Computers → Copy MCP URL**. OAuth requires `https://` or `localhost` (plain `http://` LAN/Tailscale addresses cannot complete OAuth).

### CLI clients and ChatGPT

- **Claude Code**:
  ```sh
  claude mcp add --transport http t3 https://<environment-address>/mcp
  claude mcp login t3   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add t3 --url https://<environment-address>/mcp
  codex mcp login t3    # add --no-browser on headless hosts
  ```
- **ChatGPT / other OAuth MCP clients**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` with **OAuth** authentication (no client ID or secret needed).

## View work in the dashboard

In **Settings → Sharing & access**, choose **Open dashboard** to see what needs a reply, is running, and is due next. A link on a chat row opens the chat in Fox. Open it from the Fox desktop app on the same computer for a short, read-only visit without signing in again. Browsers and remote computers use their usual Fox sign-in.

Turn on **Hide private details** before opening the dashboard to hide names, step labels, and chat links.

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (via your T3 Connect account, an already-authorized browser, or a one-time pairing code from **Settings → Sharing & access** / `fox-app auth pairing create`).

- **Read only**: Inspect projects, chats, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop chats up to the granted permission mode. Fox limits the modes a chat can run in to the access you grant. Outside agents can inspect [workflow runs](./workflows.md) and plans. Clients with the broadest access can manage them.
- Sign-ins last **30 days**; revoke anytime in **Settings → Sharing & access**.

## Available tools and limits

Tools that act as a running Fox chat (`delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*`, `t3_worktree_handoff`, `t3_worktree_commit`) only work for agents running **inside** Fox.

- Use `t3_thread_launch` + `t3_thread_wait` / `t3_thread_read` to run and follow work.
- If a launch reply is lost, call `t3_thread_list` from the same session with the original `clientRequestId`, project and computer. Use `allProjects: true` for Scratch. An empty list can mean the launch is still in flight. Retrying `t3_thread_launch` can start work if the first request never arrived.
- Pass `projectId` or `threadId` explicitly (or `allProjects: true` on `t3_thread_list`).
- **MCP Events (`io.modelcontextprotocol/events`)**: Bots can poll, stream, or subscribe via HTTPS webhooks (up to 1-hour leases; latest 1,000 milestones buffered in memory) for turn, approval, guest, PR watch, and workflow events. For local webhook testing, set `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

## Host scripts (`fox-app thread`)

On the server computer itself, drive chats directly without OAuth:

```sh
id=$(fox-app thread start . "Find why the tests are slow")
fox-app thread send "$id" "Now fix it" --wait
fox-app thread send "$id" "Start over: review the diff" --fresh
fox-app thread show "$id"
fox-app thread configure "$id" --provider codex --model gpt-5.5
fox-app thread settle "$id"
fox-app thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- Without `--worktree`, a chat starts where the project's new chats do by default. Pass `--local` to start it in the project folder even when that default is a new folder copy.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the chat ID.
- `fox-app thread configure` prints a chat's provider and model. With `--provider` and `--model` (and `--option`), it saves them right away, as the `t3_thread_configure` tool does. A running turn keeps its model, and the next turn uses the new one. A running turn blocks a provider change.
- To start a fresh provider session in the same chat, pass `--fresh` to `fox-app thread send`. The composer's `/clear` does not work here: `fox-app thread send` passes it to the provider as ordinary message text.
- `fox-app thread list` shows a chat that asked a question as `needs input`. `fox-app thread send` answers that question instead of queuing a new turn. With `--fresh` it exits with an error until the question is answered.
- `fox-app thread settle` moves a finished chat out of the active list, as Mark done does in the app. A new message brings it back, or run `fox-app thread unsettle`.
- `fox-app thread show --json` gives each message `createdBy` (`user`, `agent`, or `system`), `creationSource`, and `senderThreadId`. `creationSource` records how the message reached the chat (`web`, `mobile`, `mcp`, `provider`, or `server`). For messages sent from the composer, the web and desktop apps use `web` and the mobile app uses `mobile`. The Nitro mobile trial uses `mobile` for new chats and `web` for follow-ups. `mcp` covers sends from another chat, an outside agent, or a `fox-app thread` command. A person's answer to an agent's question can have `creationSource` set to `server`. A `null` `createdBy` or `creationSource` means that detail is unknown. A `null` `senderThreadId` means no chat on this computer is recorded as the sender. A sender on a linked computer is not shown.
