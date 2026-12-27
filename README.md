<p align="center">
  <img src="./docs/images/fox-logo.png" width="128" height="128" alt="Fox logo: a fox face">
</p>

<h1 align="center">Fox</h1>

<p align="center">A desktop and web app for coding agents, with a code graph that shows what a change breaks.</p>

![Fox on a Mac: a Claude chat about fox-db on the left, the source file it cites on the right](./docs/images/fox-chat-mac.webp)

Fox is a desktop and web app for coding agents. It runs agents on your project host and shows, from the FoxDB index and Git, whether their work can land together.

- **Fox tab.** Open it from the radar button in the chat header, the panel's launcher or the command palette. It shows what an agent's work needs before it can land. It needs FoxDB 0.4 or later.
  - **Ready** gives a verdict for the branch: Ready, Blocked or Not proven. It lists callers the change missed, conflicts with work in other checkouts and the thread behind them, the tests that reach the change, and notes that went stale. **Ask the agent** puts the list into the composer for you to send. **Run them** runs only the tests that reach the change, in the thread's terminal. The verdict does not cover reviews or CI.
  - **Code** finds callers proven by the index, traces the impact of changing a symbol, and shows the commits, sessions and notes behind it. It marks guesses and links to files and lines.
  - **Memory** shows the project's read-only memory feed and handoff board. Project settings open the same view.
- **FoxDB for every agent.** The desktop app brings FoxDB and gives it to each agent session, with nothing to install and without changing the agent's own files. A project is indexed in the background the first time you chat in it. An agent that already has FoxDB keeps its own.
- **Fox skills.** Claude Code, Codex, DeepSeek Harness (dsh) and OpenCode 1 get the bundled [fox-dev](https://github.com/ManavA/fox-dev) skills. If an agent already uses another skill pack, such as superpowers, Fox leaves its own out until you choose.
- **What each agent gets.** **Settings → Providers → Fox in your agents** has a switch for each and a line per agent with the reason when something is off. See [Fox in your agents](./docs/user/tools.md#fox-in-your-agents).

**Fox is an unofficial fork of T3 Code.** T3 Tools, Inc. has no affiliation with Fox and does not endorse or maintain it.

## Screenshots

**Ready** checks a change by an agent: missed callers, other work, tests and notes.

![Fox on a Mac: a Codex chat with its change, and the Ready check beside it](./docs/images/fox-ready-mac.webp)

The setup guide asks for each Mac permission, one step at a time.

![Fox on a Mac: the first step of the guide that lets agents control the Mac](./docs/images/fox-setup-mac.webp)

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

Fox does not update itself yet. To get a newer version, install a newer package the same way.

The desktop app brings [FoxDB](https://github.com/ManavA/fox-db) with it and runs it from inside the app. On a computer without FoxDB, its index and notes are in Fox's own data folder and nothing is written to `~/.foxdb`. To use the `fox` command in your own terminal, choose **Install the fox command** in the FoxDB section of the project settings. Fox updates a copy that it installed and keeps the last two sets of old files in `~/.foxdb/backup`. A FoxDB you installed yourself stays as it is: Fox uses the newer of the two and offers to update an older one. On a server without the desktop app, install FoxDB yourself; the welcome flow shows the command. For threads in a separate Git worktree, run `fox index .` from that worktree on the project host.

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
vp run dist:desktop:linux --foxdb-dir <folder> --output-dir release/fox-linux
```

Every Fox package includes FoxDB. `<folder>` holds `fox` and `foxd` built for the package's platform, and `LICENSE` and `skill/` from the FoxDB source.

For Apple silicon, run `scripts/fox-mac/build.sh` on Linux with ssh access to a Mac that has Xcode. The script needs the Rust target `aarch64-apple-darwin` and `llvm-ar`, and leaves an unsigned `Fox.app` on the Mac. Sign it there in a terminal:

```sh
./sign.sh Fox.app "<signing identity>"
```

Without an identity the signature is ad hoc. macOS then forgets Accessibility and Screen Recording permissions at every new build.

The [development runbook](./docs/operations/00_development.md) covers dev servers, state, and checks. The [architecture overview](./docs/internals/01_architecture.md) explains how the app fits together.

## The fox package

| Project                                      | What it provides                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| [fox-db](https://github.com/ManavA/fox-db)   | The code index, callers and impact queries, shared memory, and handoff storage. |
| [fox-dev](https://github.com/ManavA/fox-dev) | Workflow skills for coding agents. Fox bundles them for the agents it runs.     |

## Attribution and license

Fox is based on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. The upstream code and Fox changes are licensed under the [MIT License](./LICENSE). See [NOTICE](./NOTICE) for attribution and [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark policy.
