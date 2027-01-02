---
# Publishes this page at t3.codes/docs.
slug: index
---

# Fox User Guide

Welcome to Fox. This guide explains how Fox works, what you need before starting, what to expect, and where to find documentation for every feature.

## How Fox works

Tell an agent what to change in your code. See every change, keep it or undo it. An agent is a program that reads and changes your code when you ask.

Fox is open source. It gives the coding agents already installed on your computer (or server) one fast, unified interface across **desktop**, **web** (`app.t3.codes` or local), and **mobile** (using the upstream T3 Code client).

![Desktop, web, and phone clients connect to the Fox server on your host, which drives the coding agents installed there; agents talk directly to your provider](./images/how-it-works.svg)

### Core concepts

- **Computers and clients**: A Fox **server** runs on the computer that holds your code and provider CLIs (your laptop, desktop, workstation, or VPS). Your desktop app, browser, and phone are **clients** connected to one or more computers.
- **Fox is not a harness on its own**: It drives the agent harnesses you already have—Claude Code, Codex, Grok Build, Google Antigravity, OpenCode, Kiro, Pi, Muse Code, fx, or any [ACP](./providers-acp.md) agent. You can switch providers or models mid-chat and even let one agent delegate tasks to another.
- **Projects**: A project points to a folder on a computer (a single Git repo, a [multi-repo folder](./multi-repo-projects.md), or a plain folder). You can also start scratch chats [without a project](./thread-sidebar.md#start-without-a-project).
- **Chats & Folder copies**: Each task gets its own **chat**. Run a chat in the project's main folder, or choose **New folder copy** to give it an isolated Git branch and working directory so multiple agents can work in parallel without stepping on each other.
- **Permission modes**: Control per chat whether an agent asks before acting (**Supervised**), auto-approves file edits (**Auto-accept edits**), uses provider auto-review (**Auto**), or runs without prompts (**Full access**).

## Prerequisites and expectations

- **Bring your own subscription or API keys**: Fox does not resell tokens. You need at least **one installed, authenticated provider** on the host computer before starting a chat (Codex via ChatGPT and Google Antigravity can install and sign in directly from Fox).
- **Code stays on your computer**: Your code and prompts go directly from your host computer to your chosen provider—never through Fox servers.
- **Your host must stay awake**: Your phone and `app.t3.codes` are remote controls. If the host computer sleeps or shuts down, agents pause until it wakes. Use the [background service](./background-service.md) for always-on hosts.
- **Git is optional but unlocks the best features**: Branching, isolated folder copies, turn diffs, and one-click PRs require a Git repository (and a signed-in host CLI or token for PRs/issues).
- **Local models for supporting work**: Speech can run on your computer, and OpenAI-compatible local endpoints such as Ollama can write [titles and commit messages](./text-generation.md). The coding agents use the models of their providers.
- **Device vs. server settings**: Appearance, keybinding preferences, and saved PR views live per device; provider configs, chat rules, worktree cleanup, and scheduled tasks live on each server environment (with per-project overrides).

## Quickstart

1. **Install Fox** on the computer where your agents will run ([Install Fox](./install.md)).
2. **Set up at least one agent** via the [Welcome page](./welcome-page.md) or **Settings → Agents & accounts** (for example, `claude auth login` or `codex login`).
3. **Open or clone a project** and start a chat ([Working with chats](./thread-sidebar.md)).
4. **Optional — connect your phone or another computer**: Run `fox-app up` on the host or enable **T3 Connect** in **Settings → Sharing & access** ([Remote access](./remote-access.md)).

---

## Documentation index

### Getting started

- [Install Fox](./install.md) — Mac app and provider setup.
- [Welcome page](./welcome-page.md) — First-run setup and importing existing Claude, Codex, and Pi sessions.
- [Import projects and chats](./import-chats.md) — Bring in chats from Codex, Claude Code, ChatGPT, and Claude.
- [FAQ](./faq.md) — Common questions on pricing, subscriptions, privacy, limits, and troubleshooting.
- [Chats from older Fox versions](./thread-migration.md) — V1 → V2 database migration and recovery backups.

### Everyday workflow

- [Working with chats](./thread-sidebar.md) — Starting chats, scratch chats, pinning, marking done, snoozing, archiving, and side chats.
- [Messages and context](./composer.md) — Composer formatting, attachments, queueing/steering, `@` chats/models, `#` PRs, `/goal`, stash, and rewind.
- [Permission modes](./permission-modes.md) — Supervised, Auto-accept edits, Auto, Full access, push-hook prompts, and provider differences.
- [Go through the steps](./steps.md) — See the files after each command or edit, start again from one, and find the one that broke it.
- [Diffs and workspace files](./diffs.md) — What a chat changed, adding a result to the project, turn diffs, branch comparisons, commits view, file editor, and inline review comments.
- [Source control](./source-control.md) — GitHub, GitLab, Forgejo/Gitea, Bitbucket (Cloud and Data Center), Azure DevOps, GitCafe, Cursor Origin, Linear and Jira issues, PR review guides, stacks, and PR watching.
- [Memory](./memory.md) — Notes that agents in later chats can read.
- [Scheduled tasks](./scheduled-tasks.md) — Prompts that run at the times you choose.
- [Activity log](./activity-log.md) — Inspecting tool calls, hiding work logs / Zen mode, and screen reader announcements.
- [Subagents and delegation](./subagents.md) — Parallel T3-delegated and provider-native subagents.
- [Context in portable handoffs](./portable-handoffs.md) — How conversation context transfers across provider switches and forks.
- [Files in question answers](./question-attachments.md) — Attaching files and images when answering agent questions.
- [Terminal](./terminal.md) — Integrated host terminals, scrollback limits, custom shells, and fish config.

### Workspace tools & media

- [Built-in browser](./browser.md) — Preview tabs, profiles, viewports, element picker, annotations, recordings, and agent browser access.
- [Import browser sessions](./browser-import.md) — Copying cookies from Chrome, Safari, Firefox, Zen, or Helium into the desktop preview browser.
- [Use Fox as your default browser](./default-browser.md) — Opening links and HTML files in Fox on macOS.
- [Devices](./devices.md) — Live iOS Simulators, Android Emulators, physical Android devices, SSH device hosts, and Simlock pools.
- [Computer control](./computer-control.md) — Let agents see and use the apps on your Mac or Linux computer.
- [Super agent mode](./super-agent-mode.md) — One switch that gives every agent all permissions.
- [Visual replies and MCP apps](./html-renders.md) — Inline HTML charts/diagrams/mockups and interactive MCP Apps.
- [SnapShots](./snap-shot.md) — Desktop window capture with accessibility text attached to drafts.
- [Voice input](./voice-input.md) — On-device, computer, and cloud speech-to-text dictation and transcript cleanup.
- [Prompt links](./prompt-links.md) — Shareable prefilled draft links and chat links.

### Projects, automation & customization

- [Settings and project overrides](./project-settings.md) — Scope inheritance, pinning/archiving projects, folder copy cleanup, scheduled tasks, and webhooks.
- [Project configuration (`t3.json`) and actions](./t3-json.md) — Checked-in repo config, setup, dev and done scripts, and schema reference.
- [Projects with several repositories](./multi-repo-projects.md) — Multi-repo folders, external folders, submodules, and custom folder copy layouts.
- [Bots](./bots.md) — Saved helpers with a role, a permission, notes and routines of their own.
- [Commander and plans](./plans.md) — Let several agents work for you, or carry a change of one project into others, each checked in its own copy.
- [Workflows](./workflows.md) — Durable multi-stage TypeScript workflows (Labs) with schedules, webhooks, and approvals.
- [Text generation models](./text-generation.md) — Fast/cheap API models for titles, commits, PR descriptions, and voice cleanup.
- [Decision engine](./decision-engine.md) — Small choices that Fox can make on your computer.
- [Local models](./local-models.md) — Run a model on your own computer.
- [MCP servers and skills](./tools.md) — Adding MCP servers to agent sessions and hiding skills, in `settings.json`.
- [Appearance and themes](./appearance.md) — Built-in themes, custom palettes/CSS, background images, LaTeX math, and computer themes.
- [Custom frontends on desktop](./custom-frontends.md) — Hot reload a folder copy or use your own build with your existing computers.
- [Find and do anything](./search.md): one field for settings, chats, code, notes, and tasks.
- [Keybindings](./keybindings.md) — Shortcuts, `keybindings.json` syntax, `when` conditions, and hardware keyboards.
- [Keyboard focus](./keyboard-focus.md) — Full keyboard workspace navigation (`F6`, sidebar, and settings).

### Agents & accounts

- [Codex](./providers-codex.md) — ChatGPT sign-in, multiple CLI accounts, image generation, async questions, Daybreak.
- [Claude](./providers-claude.md) — Multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, OpenRouter, DeepSeek models.
- [Grok Build](./providers-grok.md) — SDK sign-in, existing chats, MCP/plugins, and permissions.
- [Antigravity](./providers-antigravity.md) — Managed runtime, Google/Vertex sign-in methods, skills, and quotas.
- [OpenCode](./providers-opencode.md) — OpenCode 1.x/2.x, local vs. external servers, compaction, and approvals.
- [Kiro](./providers-kiro.md) — Kiro CLI V3, custom agents, and permissions.
- [Pi](./providers-pi.md) — Pi setup, extensions, thinking/speed tiers, and folder trust.
- [Muse Code](./providers-muse.md) — Muse CLI, `META_API_KEY`, and limitations.
- [fx](./providers-fx.md) — fx backends, effort, skills, and permissions.
- [GitHub Copilot](./providers-copilot.md) — Copilot CLI sign-in, context window, permissions, and moving from ACP.
- [ACP providers](./providers-acp.md) — ACP Registry agents, DeepSeek Harness (dsh), and local ACP commands.

### Remote, mobile & integrations

- [Remote access](./remote-access.md) — T3 Connect, LAN/Tailscale pairing, desktop SSH, multi-route failover, load balancing, and linked computers.
- [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) — Diagnosing tunnel, port 7844, DNS, clock, and account errors.
- [Mobile notifications](./mobile-notifications.md) — Push alerts, iOS Live Activities/widgets, and Android Live Updates.
- [Home Screen widgets](./home-screen-widgets.md) — Phone widgets that agents build from your data, refreshed by scheduled tasks.
- [Guest links](./guest-links.md) — Sharing a live chat with a teammate in their browser (no account needed).
- [Outside agents](./outside-agents.md) — Connecting Claude Code, Codex, ChatGPT, or bots to Fox over MCP, plus `fox-app thread` host scripting.
- [Secrets](./secrets.md) — 1Password CLI references and private in-chat agent secret cards.
- [1Password service account](./secrets-1password-service-account.md) — Headless 1Password setup with a service account token.
- [1Password Connect](./secrets-1password-connect.md) — Headless 1Password setup with a Connect server.

### Operations, monitoring & admin

- [Running Fox in the background](./background-service.md) — Background user service, `service.env`, Linux OOM protection, and `fox-app doctor`.
- [Updating Fox](./updating.md) — Updating desktop, servers, providers, Stable/Nightly tracks, and restart continuation.
- [Usage and limits](./usage.md) — Token/cost tracking, custom model pricing, pooled subscription quotas, CLIProxyAPI hubs, and HTTP quota sources.
- [Maintenance, power, and diagnostics](./diagnostics.md) — Background activity profiles, keep awake, Diagnostics UI, and `fox-app trace`.
- [CLI reference (`fox-app`)](./cli.md) — Complete overview of `fox-app` subcommands.
- [Product usage data and diagnostics](./telemetry.md) — Telemetry opt-outs, agent feedback, mobile diagnostics, and OTLP export.
- [Triage an issue](./triage.md) — Letting an agent investigate a Fox bug and draft an issue.
- [Managed policy](./managed-policy.md) — Machine-wide enterprise configuration via JSON, macOS profiles, and Windows GPO/registry.
- [Open source licenses](./open-source-licenses.md) — Viewing third-party license notices in the app.
