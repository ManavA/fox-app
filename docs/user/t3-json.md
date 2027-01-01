# Project configuration (`t3.json`) and actions

Check a `t3.json` file into your repository root to share project actions (setup, dev, test, and cleanup scripts), folder copy defaults, icons, and multi-repo settings with everyone opening the repo in Fox.

## Inheritance order

Settings that `t3.json` can declare resolve in this order (first non-inherited value wins):

1. **Project override** in Settings
2. **Computer setting** in Settings
3. **`t3.json`** in the repository
4. **Built-in default**

## Schema reference

Add `"$schema": "https://t3.codes/schema/t3.json"` for editor autocomplete and validation:

```json
{
  "$schema": "https://t3.codes/schema/t3.json",
  "iconPath": "assets/logo.svg",
  "defaultThreadEnvMode": "worktree",
  "worktreeSubmodules": "top-level",
  "worktreeSparsePatternsPath": ".t3/sparse-checkout",
  "ignoreRepositories": ["vendor/big"],
  "scripts": [
    {
      "name": "Setup",
      "command": "pnpm install",
      "icon": "configure",
      "runOnWorktreeCreate": true,
      "async": false
    },
    {
      "name": "Dev",
      "command": "pnpm dev",
      "icon": "play",
      "previewUrl": "http://localhost:3000",
      "autoOpenPreview": true,
      "stopOnSettle": true
    },
    {
      "name": "Clean",
      "command": "cargo clean",
      "icon": "build",
      "runOnSettle": true
    }
  ]
}
```

### Top-level fields

| Field                        | Values / Description                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iconPath`                   | Workspace-relative path to a project icon (checked before auto-detected icons).                                                                                                                         |
| `defaultThreadEnvMode`       | `"local"` or `"worktree"` — default workspace mode for new chats.                                                                                                                                       |
| `worktreeSubmodules`         | `"recursive"` (default), `"top-level"`, or `"none"`.                                                                                                                                                    |
| `worktreeSparsePatternsPath` | Repo-relative path to a Git sparse-checkout pattern file (non-cone syntax; Git 2.35+).                                                                                                                  |
| `ignoreRepositories`         | Repo-relative paths to exclude in [multi-repo projects](./multi-repo-projects.md).                                                                                                                      |
| `worktreeLayout`             | Custom `{ "create": "...", "remove": "..." }` commands for multi-repo or custom folder copies (requires approval; see [Custom folder copy layout](./multi-repo-projects.md#custom-folder-copy-layout)). |
| `scripts`                    | Up to 50 project actions (see below).                                                                                                                                                                   |

## Project actions (`scripts`)

Import `t3.json` scripts or define local actions in **Settings → Projects → Actions** (run them from the chat details panel, command palette, or [keybindings](./keybindings.md) via `script.<id>.run`).

| Field                 | Description                                                                                                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                | Display name in the actions menu.                                                                                                                                                              |
| `command`             | Shell command run in a T3 terminal at the project root.                                                                                                                                        |
| `icon`                | `"play"` (default), `"test"`, `"lint"`, `"configure"`, `"build"`, or `"debug"`.                                                                                                                |
| `runOnWorktreeCreate` | Runs automatically when a new folder copy is created. Skipped for agent-initiated folder copies below **Full access**.                                                                         |
| `async`               | For `runOnWorktreeCreate` only: `true` (default) starts the agent immediately; `false` waits for the script to finish first.                                                                   |
| `stopOnSettle`        | Stops this action's terminal and child processes when its chat becomes done.                                                                                                                   |
| `runOnSettle`         | Runs in the chat's folder copy whenever the chat becomes done (skipped in main folders). These scripts run one at a time across the server. Terminal closes on success, stays open on failure. |
| `previewUrl`          | Opens this URL in the in-app browser when the script runs (desktop only).                                                                                                                      |
| `autoOpenPreview`     | Automatically opens the browser panel at `previewUrl` on script start.                                                                                                                         |

A project can have one `runOnWorktreeCreate` action and one `runOnSettle` action. Saving or importing another one in Settings moves the role to it. To run several commands at either point, combine them in one action.

> Note: In multi-repo projects, only the project folder's `t3.json` is read—nested repo `t3.json` files are ignored.
