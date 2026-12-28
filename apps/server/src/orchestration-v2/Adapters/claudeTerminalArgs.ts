import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { parseCliArgs } from "@t3tools/shared/cliArgs";

import {
  claudeLaunchArgDirectories,
  claudeLaunchArgParseOptions,
  claudeLaunchArgPluginDirectories,
} from "../../provider/Drivers/ClaudeSkills.ts";

// Fox sets these itself, or they would open another session or a non-interactive one.
const REPLACED_LAUNCH_FLAGS = new Set([
  "add-dir",
  "plugin-dir",
  "permission-mode",
  "model",
  "effort",
  "dangerously-skip-permissions",
  "allow-dangerously-skip-permissions",
  "resume",
  "resume-session-at",
  "continue",
  "session-id",
  "fork-session",
  "no-session-persistence",
  "from-pr",
  "background",
  "bg",
  "cloud",
  "worktree",
  "tmux",
  "print",
  "input-format",
  "output-format",
]);

/** Arguments that continue a saved conversation in an interactive Claude Code. */
export function claudeTerminalArgs(input: {
  readonly nativeThreadId: string;
  readonly launchArgs: string;
  readonly permissionMode: PermissionMode;
  readonly model: string;
  readonly effort?: string | undefined;
  readonly settings?: Readonly<Record<string, boolean>>;
  readonly directories: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  const { flags } = parseCliArgs(input.launchArgs, claudeLaunchArgParseOptions);
  const launchMode = flags["permission-mode"] ?? undefined;
  // Launch arguments may tighten the thread's permission level, never lift it to skipping them.
  const permissionMode =
    launchMode === undefined || launchMode === "bypassPermissions"
      ? input.permissionMode
      : launchMode;
  return [
    "--resume",
    input.nativeThreadId,
    "--model",
    input.model,
    ...(input.effort === undefined ? [] : ["--effort", input.effort]),
    ...(flags.settings !== undefined ||
    input.settings === undefined ||
    Object.keys(input.settings).length === 0
      ? []
      : ["--settings", JSON.stringify(input.settings)]),
    ...[...input.directories, ...claudeLaunchArgDirectories(input.launchArgs)].map(
      (directory) => `--add-dir=${directory}`,
    ),
    ...claudeLaunchArgPluginDirectories(input.launchArgs).map(
      (directory) => `--plugin-dir=${directory}`,
    ),
    ...Object.entries(flags).flatMap(([name, value]) =>
      REPLACED_LAUNCH_FLAGS.has(name) ? [] : [value === null ? `--${name}` : `--${name}=${value}`],
    ),
    "--permission-mode",
    permissionMode,
  ];
}
