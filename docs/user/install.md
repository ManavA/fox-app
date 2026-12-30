# Install Fox

Fox 2 beta requires an Apple silicon Mac with macOS 13 or later.

1. Download [Fox-2.0.0-beta.5-arm64.dmg](https://github.com/ManavA/fox-app/releases/download/v2.0.0-beta.5/Fox-2.0.0-beta.5-arm64.dmg).
2. Open the disk image, drag Fox to Applications and open it there.
3. Set up an agent on the [Welcome page](./welcome-page.md). For computer control, choose **Grant** and follow the card in System Settings.

The public beta includes the Mac app. To build Fox yourself, see the [README](../../README.md#development). For another device, see [Remote access](./remote-access.md).

## Command line

The Mac app sets up `fox-app` on first launch. Its installer is also in Settings. See the [CLI reference](./cli.md).

## Fox and T3 Code on one computer

Fox and T3 Code can be installed side by side. Fox keeps its chats and settings in `~/.fox` and its window profile in a folder named `Fox`. It never opens, copies or moves T3 Code's `~/.t3`, so Fox starts empty even when T3 Code has chats. Earlier Fox builds for Linux used `~/.t3`; their chats are still there.

To use an existing T3 Code folder on purpose, set `T3CODE_HOME` before you start Fox:

```bash
T3CODE_HOME=~/.t3 fox-app serve
```

> **Warning:** A newer version upgrades the database, and that cannot be undone. An older T3 Code may then refuse to open its own chats. Close T3 Code and copy `~/.t3/userdata` first, or point `T3CODE_HOME` at the copy.

- **Links:** Fox opens `fox-app://` links and T3 Code opens `t3code://` links. A pairing link or browser sign-in started in Fox returns to Fox. An earlier Fox could open `t3code://` links too; on Linux and Windows, Fox gives them back when it starts.
- **T3 Connect:** T3 Code's sign-in service returns GitHub and Google sign-in only to T3 Code. If your build uses that service, sign in to T3 Connect with email in the Fox desktop app, or connect devices with a pairing link.
- **Commands:** Fox's command is `fox-app` and T3 Code's is `t3`. Fox never changes a `t3` that T3 Code installed. Earlier Fox builds called their own command `t3`; Fox adds `fox-app` next to it, and removes its old `t3` once it finds T3 Code on the computer. In terminals and agents inside Fox, both `fox-app` and `t3` run Fox.
- **Window snapshots on GNOME and KDE:** both apps use the same helper, so removing it in one app also removes it for the other.
- **Port:** both use port 3773 first, and take the next free port when it is in use.

## Fox folders on an external drive

You can move `caches`, `tools` or `worktrees` from `~/.fox`, or all of `~/.foxdb`, to an external drive and leave a link in its place. If the drive is not connected when Fox starts, Fox names the drive and waits: connect it and choose **Try again**. If only the FoxDB folder is missing, Fox starts with FoxDB off and turns it on when the drive is back.

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**. The upstream mobile app lists each account once for all your environments: tap one, then an environment, to turn it on, sign in, or change its settings and environment variables. **Add provider** adds another account or provider to the environments you choose. If Codex, Claude or Antigravity is missing on an environment, you can install it there as you sign in. The same page updates a provider that is behind, or shows the command to run when Fox can't update that installation.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | **Sign in** on the Welcome page or in Settings, or set `CURSOR_API_KEY`.                                                                | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

- **Command**: If a CLI isn't on the server's `PATH` (common with version managers), set **Command** in the provider's settings.
- **Updates**: Select an outdated provider and click **Update** (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during Fox's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 fox-app serve
```

| Provider       | Environment variable                   |
| -------------- | -------------------------------------- |
| Codex          | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude         | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build     | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity    | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro           | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx             | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi             | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code      | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode       | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| GitHub Copilot | `T3CODE_COPILOT_PROBE_TIMEOUT_MS`      |
| ACP Registry   | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how Fox works.
- [Working with chats](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating Fox](./updating.md): keep apps, servers, and providers up to date.
