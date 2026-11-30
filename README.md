# Fox

Fox is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), an open-source interface for coding agents. T3 Tools, Inc. has no affiliation with Fox and does not endorse or maintain it. See [NOTICE](./NOTICE) for attribution.

Fox runs the coding agents on your machine and gives them one interface for working with threads, reviewing changes, and running commands. It works with Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and [ACP](./docs/user/providers-acp.md) agents.

## Build Fox from source

Follow the [development runbook](./docs/operations/00_development.md#first-checkout). Fox keeps the existing `t3` command. To use a provider, install and sign in to its CLI. For example, run `claude auth login` for Claude Code or `codex login` for Codex. See [provider setup](./docs/user/install.md#providers) for details.

## Upstream T3 Code downloads

The [T3 Code desktop downloads](https://t3.codes/download), [GitHub releases](https://github.com/pingdotgg/t3code/releases), [iOS app](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824), [Android app](https://play.google.com/store/apps/details?id=com.t3tools.t3code), [hosted web app](https://app.t3.codes), and [npm package](https://www.npmjs.com/package/t3) are official upstream distributions.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Upstream contributions

T3 Code maintainers prioritize small, focused fixes. Upstream features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks

T3 Code trademarks and branding belong to T3 Tools, Inc. See the [upstream trademark policy](./TRADEMARK.md).
