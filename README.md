# Fox

Fox is a desktop and web app for coding agents. It runs agents on your project host and brings the FoxDB code graph, shared memory, and handoffs into the workspace.

- **Code graph.** Open the graph from the chat header to find callers proven by the index and inspect the impact of changing a symbol. The graph labels confidence and links to source files and lines.
- **Shared memory and handoffs.** Open Project Settings to browse the project's read-only memory feed and handoff board. Filter the results and open individual handoff packets.
- **Preinstalled fox-dev skills.** Fox bundles the fox-dev plugin for Claude Code. You can opt out in provider settings.
- **Automatic FoxDB MCP registration.** Fox registers FoxDB for native Claude Code and Codex sessions when it finds `fox` on the project host's PATH or in `$FOXDB_HOME/bin` (defaults to `~/.foxdb/bin`). An explicit MCP configuration named `foxdb` takes precedence.

**Fox is an unofficial fork of T3 Code.** T3 Tools, Inc. has no affiliation with Fox and does not endorse or maintain it.

## Install

Fox is an early preview. The manually triggered [Fox Linux release workflow](https://github.com/ManavA/fox-app/actions/workflows/fox-release.yml) builds x86-64 AppImage and Debian packages and uploads them as a workflow artifact named `fox-linux-x64`. Download and extract that artifact from a successful run when one is available.

For the AppImage, make it executable and launch it. For the Debian package, install it with APT and launch Fox from your application menu.

```sh
chmod +x Fox-*.AppImage
./Fox-*.AppImage
```

```sh
sudo apt install ./Fox-*.deb
```

Install [FoxDB](https://github.com/ManavA/fox-db) on the machine hosting your project. The welcome flow checks for both `fox` and `foxd` in the locations above before indexing your project. For threads in a separate Git worktree, run `fox index .` from that worktree on the project host.

For Codex, choose **Connect with ChatGPT** in **Settings → Providers**. Fox manages the Codex runtime and sign-in for you. To use your own CLI, run `codex login` and choose **Configure manually** in the provider settings. For Claude Code and other providers, see the [provider setup guide](./docs/user/install.md#providers).

## Build from source

Install [Vite+](https://viteplus.dev/guide/) to use the repository's pinned Node and pnpm toolchain. Then clone Fox and install its dependencies.

```sh
git clone https://github.com/ManavA/fox-app.git
cd fox-app
vp i
```

Run `vp run dev` for the web client and open the pairing URL printed by the dev runner. For Electron development, run `vp run dev:desktop`.

To build the desktop app and server, run `vp run build:desktop`. On Linux, install Rust stable and the [Linux build prerequisites](./docs/operations/00_development.md#linux-appimage-prerequisites), plus `patchelf` as in the release workflow. Build both Linux packages locally with this command.

```sh
vp run dist:desktop:linux --output-dir release/fox-linux
```

The [development runbook](./docs/operations/00_development.md) covers dev servers, state, and checks. The [architecture overview](./docs/internals/01_architecture.md) explains how the app fits together.

## The fox package

| Project | What it provides |
| --- | --- |
| [fox-db](https://github.com/ManavA/fox-db) | The code index, callers and impact queries, shared memory, and handoff storage. |
| [fox-dev](https://github.com/ManavA/fox-dev) | Workflow skills for coding agents. Fox bundles the Claude Code plugin. |

## Attribution and license

Fox is based on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. The upstream code and Fox changes are licensed under the [MIT License](./LICENSE). See [NOTICE](./NOTICE) for attribution and [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark policy.
