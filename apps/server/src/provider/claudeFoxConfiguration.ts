import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { claudeLocalSettingsDirectory } from "./Drivers/ClaudeHome.ts";
import { claudeAccountConfigPath } from "./claudeResetCredits.ts";

import { readFoxConfigurationFile } from "./foxConfigurationFile.ts";
import { inspectSkillFolders, pluginSkillPacks } from "./skillPacks.ts";

const decodeConfig = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);

function hasEntry(value: unknown, name: string): boolean {
  return value !== null && typeof value === "object" && Object.hasOwn(value, name);
}

function entryAt(value: unknown, name: string): unknown {
  return hasEntry(value, name) ? (value as Record<string, unknown>)[name] : undefined;
}

function includesName(value: unknown, name: string): boolean {
  return Array.isArray(value) && value.includes(name);
}

export const readClaudeFoxConfiguration = Effect.fn("readClaudeFoxConfiguration")(
  function* (input: {
    readonly configDir: string | undefined;
    readonly cwd: string | null;
    /** Whether the agent server list found foxdb in `.claude.json`. */
    readonly listed: boolean;
  }) {
    const path = yield* Path.Path;
    const configDir = input.configDir ?? path.join(yield* HostProcess.HomeDirectory, ".claude");
    const accountPath = yield* claudeAccountConfigPath(input.configDir);
    const checkout = input.cwd === null ? null : yield* claudeLocalSettingsDirectory(input.cwd);
    const emptyConfig: Record<string, unknown> = {};
    const read = (filename: string) =>
      readFoxConfigurationFile(filename).pipe(
        Effect.flatMap((content) =>
          content === undefined ? Effect.succeed(emptyConfig) : decodeConfig(content),
        ),
        Effect.orElseSucceed(() => emptyConfig),
      );
    const [account, settings, projectMcp, localSettings, projectSettings] = yield* Effect.all(
      [
        read(accountPath),
        read(path.join(configDir, "settings.json")),
        input.cwd === null ? Effect.undefined : read(path.join(input.cwd, ".mcp.json")),
        checkout === null
          ? Effect.undefined
          : read(path.join(checkout, ".claude", "settings.local.json")),
        input.cwd === null
          ? Effect.undefined
          : read(path.join(input.cwd, ".claude", "settings.json")),
      ],
      { concurrency: "unbounded" },
    );
    const localAccount = input.cwd === null ? undefined : entryAt(account.projects, input.cwd);
    const settingsLayers = [settings, projectSettings, localSettings];
    const pluginSetting = (name: string) =>
      settingsLayers.reduce<unknown>((previous, layer) => {
        const current = entryAt(layer?.enabledPlugins, name);
        return typeof current === "boolean" || Array.isArray(current) ? current : previous;
      }, undefined);
    const plugins = new Set(
      settingsLayers.flatMap((layer) =>
        layer?.enabledPlugins !== null && typeof layer?.enabledPlugins === "object"
          ? Object.keys(layer.enabledPlugins)
          : [],
      ),
    );
    const folders = yield* inspectSkillFolders([
      path.join(configDir, "skills"),
      ...(input.cwd === null ? [] : [path.join(input.cwd, ".claude", "skills")]),
      ...(checkout === null ? [] : [path.join(checkout, ".claude", "skills")]),
    ]);
    const skillPacks = [
      ...pluginSkillPacks([...plugins].filter((name) => pluginSetting(name) !== false)),
      ...folders.skillPacks,
    ];
    const foxdbPlugin = pluginSetting("foxdb@foxdb");
    const foxDevPlugin = pluginSetting("fox-dev@fox-dev");
    // The agent server list leaves out .mcp.json.
    const directFoxdb =
      input.listed ||
      hasEntry(account.mcpServers, "foxdb") ||
      hasEntry(entryAt(localAccount, "mcpServers"), "foxdb") ||
      hasEntry(projectMcp?.mcpServers, "foxdb");
    const projectFoxdbDisabled =
      includesName(entryAt(localAccount, "disabledMcpjsonServers"), "foxdb") ||
      settingsLayers.some((layer) => includesName(layer?.disabledMcpjsonServers, "foxdb"));
    return {
      foxdb: directFoxdb || projectFoxdbDisabled || foxdbPlugin !== undefined,
      foxdbDisabled: projectFoxdbDisabled || (!directFoxdb && foxdbPlugin === false),
      foxDev: foxDevPlugin !== undefined || folders.foxDev,
      foxDevDisabled: foxDevPlugin === false,
      skillPacks,
    };
  },
);
