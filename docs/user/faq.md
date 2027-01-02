# FAQ

## Is Fox a harness?

No. A harness turns an LLM into an agent (tools, execution loop, and results)—like Claude Code's Agent SDK or Codex App Server. Fox drives those harnesses through one fast interface; it does not work without at least one installed agent.

Bring your own: Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, or any [ACP agent](./providers-acp.md). See [Provider setup](./install.md#providers). (Longer read: [What is a harness?](https://t3.gg/blog/post/what-is-a-harness))

## Why use Fox instead of Claude Code or the Codex app?

- **Bring your own subscription**: Use Claude, Codex, and every other agent you already have installed in one place.
- **Remote-first**: Run `fox-app up` on any box and drive it from anywhere.
- **Native mobile app**: Approve steps, review PRs, and steer chats from iOS and Android.
- **Open source (MIT)**: Fork the source code under your own branding if you ever want something different.

## Can I use Fox with my Claude Code subscription?

Yes.

## How much does Fox cost?

Nothing. You pay your own model/agent providers. T3 Connect is free for up to 3 connected host computers per account (phones and browsers don't count). You can also self-host or use LAN/Tailscale.

## Can I fork or redistribute Fox?

Yes, for the source code. The [MIT License](https://github.com/pingdotgg/t3code/blob/main/LICENSE) covers source code only—not upstream T3 Code trademarks, name, wordmark, logos, or icons. Any public fork or build must use its own branding and clearly state that it is unofficial and not affiliated with T3 Tools, Inc. See [TRADEMARK.md](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md).

## Can I connect more than 3 computers with T3 Connect?

Yes. Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat**: T3 Chat Pro raises the limit to 10 computers, and Premier raises it to 100. See [More computers with T3 Chat](./remote-access.md#more-computers-with-t3-chat).

## Why is my Claude 5-hour limit draining so fast?

Since v0.1.7, Claude in Fox drains your 5-hour limit at the same rate as Claude Code directly (an earlier Anthropic Agent SDK discrepancy has been resolved). If you still see it, [update Fox](./updating.md) on the computer running your agents.

## How do I use Fox remotely?

Your agents run wherever the Fox server runs (desktop, server, or VPS). Run `fox-app up` on that computer and connect via T3 Connect, LAN, Tailscale, or [app.t3.codes](https://app.t3.codes). See [Remote access](./remote-access.md).

## How do I use Fox on my phone?

Install the [iOS](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Android](https://play.google.com/store/apps/details?id=com.t3tools.t3code) app and connect it to your computer with T3 Connect or a pairing link. The phone is a remote control—your host computer runs the agents and must stay on. See [Mobile app](./install.md) and [Remote access](./remote-access.md).

## Why does T3 Connect keep disconnecting?

Open **Settings → Computers**, select the computer, and choose **Details**—the first failed check identifies the cause. See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md). Tailscale also works great as a direct fallback.

## Will I get banned for using my subscription?

No. Fox stays within the TOS of Claude Code, Codex, Google Antigravity, Grok Build, and official ACP bindings.

## Can I add a bunch of accounts for one provider?

Fox intentionally does not include an automatic multi-account switcher to avoid risking provider TOS bans. At a usage limit, **Continue with another agent** never offers another account of the same provider. Adding a separate work/personal account is supported ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). For larger pools managed externally (e.g. via [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)), Fox can display pooled limits under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. In **Settings → Agents & accounts → Add provider**, choose **OpenRouter** or **DeepSeek** and paste your key (your subscription setup stays untouched). For another endpoint, add a provider with its own environment variables. See [OpenRouter and DeepSeek](./providers-claude.md#openrouter-and-deepseek) and [Providers](./install.md#providers).

## Does Fox support local models?

Yes, for some work. Speech can run on your computer, and [text generation](./text-generation.md) can use Ollama or LM Studio for titles, commit messages and pull request text. The coding agents themselves use the models of their providers.

## Does my code go to T3 servers?

No. Code and prompts go directly from your computer to your chosen provider. With T3 Connect, traffic travels over a Cloudflare tunnel (`cloudflared` on your computer); T3's relay coordinates the link without proxying your HTTP/WebSocket sessions.

Fox has no bundled usage-data collector. See [Product usage data](./telemetry.md).

## Folder copies are eating my disk. How do I clean them up?

Enable automatic cleanup in **Settings → Folder copies → Cleanup**, or run **Delete now** in **Settings → Maintenance → Cleanup**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Is there voice input?

Yes—on-device speech on iOS, Android, and macOS 26+ desktop, or via a paired computer on web/desktop/mobile. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

Yes, all three (desktop app and CLI). Note: there is no standalone `fox-app` binary for Intel Macs (use the desktop app there), and Windows users can also run agents inside WSL. See [Install](./install.md).

## Why is my provider not showing up?

Usually the provider CLI is not installed, not signed in, or not on the `PATH` of the **server computer** (especially with version managers). Authenticate on the server computer first (e.g. `codex login` or `claude auth login`) and set **Command** in **Settings → Agents & accounts** if needed.
