# CLI reference (`fox-app`)

The `fox-app` command runs and manages Fox servers, background services, remote access, threads, workflows, and diagnostics. Run `fox-app --help` or `fox-app <command> --help` for full flags.

See [Install Fox](./install.md#command-line) for installation. The desktop app brings `fox-app` with it. The Mac beta ships without standalone server archives, so `fox-app update` and `fox-app service install` stop with a message.

## Running and connecting

| Command                            | Description                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `fox-app [path]` / `fox-app start` | Start a foreground server and open the web app (optionally in a project directory).                                              |
| `fox-app serve`                    | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                     |
| `fox-app app [path]`               | Open a directory as a project/thread in the running desktop app.                                                                 |
| `fox-app up`                       | Interactive setup for remote access (T3 Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `fox-app connect`                  | Manage T3 Connect (`fox-app connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                |
| `fox-app status`                   | Show how other devices can reach this host (`--json`).                                                                           |
| `fox-app pair`                     | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                    |

## Background service and updates

| Command                    | Description                                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fox-app service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `fox-app update [version]` | Update `fox-app` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                               |
| `fox-app install`          | Install this version as the `fox-app` command. To install the background service, run `fox-app service install`.                                    |
| `fox-app uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.fox/userdata` and `service.env`).                                       |

## Threads, projects, and workflows

| Command            | Description                                                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fox-app thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-t3-thread). |
| `fox-app project`  | Manage projects on the host (e.g. `fox-app project add <path> --track <folder>`).                                                                                                                                                                |
| `fox-app swarm`    | Start and follow groups of agents (`start`, `list`, `wait`, `send`, `read`, `stop`). See [Agent groups](./subagents.md#agent-groups).                                                                                                            |
| `fox-app workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                           |

## Environments, auth, themes, and policy

| Command               | Description                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fox-app environment` | Name this environment on every device (`fox-app environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `fox-app auth`        | Manage pairing codes, sessions, and T3 Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                     |
| `fox-app theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                        |
| `fox-app policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                    |

## Diagnostics and maintenance

| Command                 | Description                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `fox-app doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `fox-app browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `fox-app browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `fox-app trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `fox-app triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the T3 triage playbook.                    |
| `fox-app feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
