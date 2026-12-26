# Fox implementation plan

Fox is an independent desktop and web application derived from T3 Code. It runs coding agents on the machine that owns the project and brings foxdb's code index, shared memory, and handoffs into that workflow. The first milestone works with an existing foxdb installation and keeps the upstream provider protocols.

## T3 Code architecture

- [Server](apps/server) owns workspaces, provider processes, terminals, Git, checkpoints, and SQLite state. The [orchestrator](apps/server/src/orchestration-v2/Orchestrator.ts) decides events, [EventSink](apps/server/src/orchestration-v2/EventSink.ts) records events and projections with outbox work, and [EffectWorker](apps/server/src/orchestration-v2/EffectWorker.ts) runs side effects after commit.
- [Web](apps/web) renders the React/Vite client. [Desktop](apps/desktop) runs it in Electron alongside a bundled server. [Mobile](apps/mobile) is a separate React Native client, and [marketing](apps/marketing) is a separate site.
- [Contracts](packages/contracts) define the authenticated RPC wire shapes. [Client runtime](packages/client-runtime) shares connection and state logic across clients. Remote actions run on the selected environment, whose server owns the files, credentials, and databases.
- Claude's Agent SDK and Codex's app-server have native adapters in [orchestration-v2](apps/server/src/orchestration-v2/Adapters). [Provider core](packages/provider-core) defines the host and adapter interfaces. Other providers use their own packages or the shared [ACP runtime](packages/provider-acp).

## foxdb MCP

The [session manager](apps/server/src/orchestration-v2/ProviderSessionManager.ts) prepares tool configuration for opens and attachments. [Tool resolution](apps/server/src/mcp/resolveAgentTools.ts) already merges environment settings, project overrides, and thread switches. Claude passes the resulting stdio server map to the SDK. Codex applies each server as a named thread configuration entry, including when several threads share one app-server.

For M1, look up an executable named `fox` on the environment server's PATH with the existing executable resolver. Add an in-memory stdio default named `foxdb` with the resolved executable and `["mcp"]` as its arguments for native Claude Code and Codex sessions. Let an explicit Fox environment or project setting for that name take priority. Skip the default if lookup fails, and retain existing tool settings and provider approval behavior. Register through the existing session tool configuration and let the provider own the stdio process lifecycle. Exercise that interface with deterministic executable resolution in the session manager's tests.

The M1 default is session-only. To manage it in the existing Tools menu, add a `foxdb` entry in the environment settings. For packaged builds, show the detected default in Tools when the selected provider supports it.

For packaged builds, pin foxdb artifacts per supported target, verify their checksums, and include their license and any required companion binaries. Resolve the packaged binary from the server's installation resources with the same PATH fallback used in M1. Keep the store on the host, respecting `FOXDB_HOME`, and keep multiple installations from starting separate indexes unintentionally. Extend automatic registration to OpenCode through its runtime MCP API and to ACP through its advertised session transports. Smoke-test new, resumed, and switched sessions by provider. Record a capability gap when a provider cannot inject stdio at runtime. Keep status probes passive.

## Code graph panel

Add a project action and a panel in the existing web workspace layout, available in Electron through the same web UI. Reuse workspace/file navigation for a result's path and line. Start with a symbol input, a Callers or Impact selector, and a list of resolved edges with load, empty, stale-index, and error states. Include the backend confidence and pagination data where available.

A Fox server Effect service should run `fox code <symbol> --rel callers|impact --json` in the authenticated project's worktree with structured argv, a deadline, and bounded output. Validate the result with a versioned schema, expose it through [contracts](packages/contracts) and authorized RPC, and wire shared queries through client runtime. The checked foxdb CLI parses the generic `--json` flag, but its current `code` handler returns rendered text. Land and fixture-test structured graph output in foxdb before the panel depends on it, including ambiguity, no matches, paths and line numbers, and pagination. Keep graph indexing and refresh under the server's workspace boundary.

## Shared memory and handoffs

Expose read models for foxdb's memory feed and handoff packets through the same server boundary. Add a project-scoped board with filters, stable `h:N` links, packet lineage, and claim/report state where foxdb provides it. Use cursor-based reads so refreshing one client or thread does not move another thread's view. Codex threads may share a provider-process identity, so assign explicit board identities or cursors before using per-agent read state.

Keep foxdb authoritative for board data and Fox orchestration authoritative for conversation state. Use existing portable context transfers to carry a handoff reference when switching providers so the whole packet does not repeat the conversation. Start read-only, then add post and claim operations with separate permissions once project scope and cross-environment isolation are verified. Show unavailable and unindexed states on remote hosts.

## Preinstalled fox-dev skills

Pin a fox-dev release and stage its Claude and Codex plugin layouts, MIT license, and dependency notices as Fox resources. Install from those resources through each provider's supported plugin mechanism in a Fox-managed provider profile, with idempotent detection of existing installs and a per-profile opt-out. Reuse upstream skill scans and disabled-skill controls for discovery and toggles. Test first run offline, upgrading over a user-installed version, disabling a skill, and two profiles on one host. Add other providers only after confirming their discovery and activation mechanisms.

## Branding, build, and release

- M1 changes the desktop and web product identity and credits the original T3 Code project in [NOTICE](NOTICE). Keep the original [MIT license](LICENSE) and identify upstream downloads and docs as upstream. Treat package names, storage keys, service names, and provider protocol identifiers as compatibility decisions.
- Before distributing Fox, complete the asset and copy audit across channels, replace upstream icons and wordmarks in shipped resources, and give Fox its own package, installer and app IDs, release feeds, signing credentials, and hosted origins. Provide an explicit migration path for upstream state before changing the data directory. Keep external mobile and relay releases out of the first Fox distribution.
- Follow the [development runbook](docs/operations/00_development.md) for the pinned Node, pnpm and Vite+ toolchain. Use `vp i`, `vp run typecheck`, `vp run lint`, and `vp run test`. Run `vp run build:desktop` and the platform artifact scripts for local candidates. Use the existing [release runbook](docs/operations/03_release.md) as a template for separate Fox workflows and credentials. Ship signed desktop artifacts and checksum-verified server archives first, then publish any launcher and hosted web client that depend on those exact server builds.

## Milestones

The five milestone branches are integrated in `fox/main` from upstream merge-base `66cc44d75b`.

| Branch   | Integrated feature                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fox/m1` | Fox desktop and web branding with automatic foxdb MCP registration in native Claude Code and Codex sessions. Explicit Fox MCP settings take precedence. |
| `fox/m2` | The chat header opens the project host's callers and impact graph. Results link to workspace files and lines.                                           |
| `fox/m3` | Project Settings opens the read-only memory feed and handoff board with filtering, pagination, and packet links.                                        |
| `fox/m4` | Welcome checks and indexes FoxDB on the selected host. Fox ships the fox-dev plugin for Claude Code with a per-provider opt-out.                        |
| `fox/m5` | Linux packaging targets and a manually triggered workflow build Fox AppImage and Debian artifacts.                                                      |

Setup, the graph, memory reads, and MCP registration use the same host executable lookup. The web
and Electron clients use the same navigation and translation catalogs. Indexing the project root
enables the graph for threads in that root. For a worktree thread, run `fox index .` from the worktree
on the project host to create its own index.

Pinned foxdb binaries, additional provider integrations, board writes, and distribution smoke tests
remain follow-up work.

## Integration checks

- Offline install with pnpm 12.14.0, recursive typecheck, lint, and translation catalog validation
  passed. Contracts, client runtime, and desktop suites passed.
- Scripts had one failure on both revisions in the installer test that checks launcher replacement
  and PATH output. The Fox Linux artifact configuration test passed.
- The web suite reproduced two upstream failures in thread retention and attachment scroll
  restoration. Fifteen additional browser failures passed in single-worker reruns. Focused reruns
  also passed after fixing FoxDB onboarding and updating the MCP app tests to use the app name.
- Server verification covered all 579 files, with 10,819 tests passing and 17 skipped. An ACP
  idle-error test that failed in the initial run passed when rerun on both revisions. Focused Fox
  checks covered graph queries, setup, memory and handoff reads, MCP registration, and WebSocket
  negotiation.

## Next candidates

- Python environments per worktree: let Fox create and reuse a uv-managed environment for each worktree, so agents run project tests with the right interpreter and dependencies.
- Caller evidence in the diff view: show certain callers and impact next to each changed function, within a token budget.
- File search through a warm fox-db socket for indexed worktrees, after recall and freshness checks against the current search engine.
