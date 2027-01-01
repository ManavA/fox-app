import type { ClaudeSettings } from "@t3tools/contracts/settings";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import type { resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ClaudeAgentSdkQueryRunnerError } from "./ClaudeAdapterSupport.ts";

/** Hooks that need a prompt, so none runs while a process only starts. */
const PROMPT_HOOKS = new Set([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
  "PermissionRequest",
  "PermissionDenied",
  "TaskCreated",
  "TaskCompleted",
]);

const decodeSettings = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

const isEmpty = (value: unknown) => Array.isArray(value) && value.length === 0;

function settingsMayRunStartHooks(settings: Readonly<Record<string, unknown>>): boolean {
  const { hooks, enabledPlugins, agent, policyHelper, env } = settings;
  if (agent !== undefined || policyHelper !== undefined) return true;
  if (Option.exists(decodeRecord(env), (values) => "CLAUDE_CODE_PLUGIN_DIRS" in values)) {
    return true;
  }
  if (
    hooks !== undefined &&
    Option.match(decodeRecord(hooks), {
      onNone: () => true,
      onSome: (events) =>
        Object.entries(events).some(
          ([event, matchers]) => !PROMPT_HOOKS.has(event) && !isEmpty(matchers),
        ),
    })
  ) {
    return true;
  }
  return (
    enabledPlugins !== undefined &&
    Option.match(decodeRecord(enabledPlugins), {
      onNone: () => true,
      onSome: (plugins) => Object.values(plugins).some((enabled) => enabled !== false),
    })
  );
}

/**
 * Whether starting Claude can run a command of the person, the project, a plugin or the
 * organization. Such a command can change files, so it must wait for the folder snapshot. True when
 * a source cannot be read or a plugin is enabled, whatever the plugin holds.
 */
export const mayRunStartHooks = Effect.fn("ClaudeAdapter.mayRunStartHooks")(
  function* (input: {
    readonly settings: ClaudeSettings;
    readonly environment: NodeJS.ProcessEnv;
    readonly launchArgSettings: object | undefined;
    readonly homePath: string;
    readonly settingsFiles: ReadonlyArray<string>;
    readonly cwd: string | null;
    readonly resolveSettings: typeof resolveSettings;
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
  }) {
    const { fileSystem, path, homePath, cwd } = input;
    if (input.environment.CLAUDE_CODE_PLUGIN_DIRS) return true;
    if (tokenizeCliArgs(input.settings.launchArgs).some((arg) => /^--(plugin|agent)/.test(arg))) {
      return true;
    }
    if (settingsMayRunStartHooks({ ...input.launchArgSettings })) return true;

    for (const file of [...input.settingsFiles, path.join(homePath, "remote-settings.json")]) {
      const text = yield* fileSystem.readFileString(file).pipe(
        Effect.asSome,
        Effect.catchReason("PlatformError", "NotFound", () =>
          Effect.succeed(Option.none<string>()),
        ),
      );
      if (Option.isNone(text)) continue;
      const settings = decodeSettings(text.value);
      if (Option.isNone(settings) || settingsMayRunStartHooks(settings.value)) return true;
    }

    const exists = (file: string) =>
      fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false));
    if (yield* exists(path.join(homePath, "plugins", "synced"))) return true;
    for (const directory of [homePath, ...(cwd === null ? [] : [path.join(cwd, ".claude")])]) {
      const skills = path.join(directory, "skills");
      const names = yield* fileSystem
        .readDirectory(skills)
        .pipe(Effect.orElseSucceed((): string[] => []));
      const plugins = yield* Effect.filter(
        names,
        (name) => exists(path.join(skills, name, ".claude-plugin")),
        { concurrency: 16 },
      );
      if (plugins.length > 0) return true;
    }

    // The organization's settings can also come from a device profile, which only the SDK reads.
    const resolved = yield* Effect.tryPromise({
      try: () => input.resolveSettings({ ...(cwd === null ? {} : { cwd }), settingSources: [] }),
      catch: (cause) => new ClaudeAgentSdkQueryRunnerError({ cause, method: "resolveSettings" }),
    });
    return (
      Boolean(resolved.machinePolicy?.didNotLoad) ||
      [resolved.effective, ...resolved.sources.map(({ settings }) => settings)].some((settings) =>
        settingsMayRunStartHooks({ ...settings }),
      )
    );
  },
  Effect.orElseSucceed(() => true),
);
