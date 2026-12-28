import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { parse } from "smol-toml";
import { readFoxConfigurationFile } from "./foxConfigurationFile.ts";
import { pluginSkillPacks } from "./skillPacks.ts";

function entryAt(value: unknown, name: string): unknown {
  return value !== null && typeof value === "object" && Object.hasOwn(value, name)
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/** Reads plugins and the selected profile, which the agent server list leaves out, without loading provider-side layers. */
export const readCodexFoxConfiguration = Effect.fn("readCodexFoxConfiguration")(function* (input: {
  readonly homeDirectory: string;
  readonly profile?: string | undefined;
  /** Whether the agent server list has foxdb on or off in `config.toml`; undefined without it. */
  readonly listed: boolean | undefined;
}) {
  const path = yield* Path.Path;
  const read = (filename: string) =>
    readFoxConfigurationFile(path.join(input.homeDirectory, filename)).pipe(
      Effect.flatMap((content) =>
        content === undefined
          ? Effect.undefined
          : Effect.try({ try: () => parse(content), catch: () => undefined }).pipe(
              Effect.orElseSucceed(() => undefined),
            ),
      ),
    );
  const config = yield* read("config.toml");
  const defaultProfile = config?.profile;
  const profile =
    input.profile ?? (typeof defaultProfile === "string" ? defaultProfile : undefined);
  const legacyProfile = profile === undefined ? undefined : entryAt(config?.profiles, profile);
  const selectedProfile =
    profile !== undefined && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(profile)
      ? yield* read(`${profile}.config.toml`)
      : undefined;
  const profileConfig = selectedProfile ?? legacyProfile;
  const readEntry = (table: string, name: string) => {
    const root = entryAt(entryAt(config, table), name);
    const override = entryAt(entryAt(profileConfig, table), name);
    return {
      configured: root !== undefined || override !== undefined,
      disabled: (entryAt(override, "enabled") ?? entryAt(root, "enabled")) === false,
    };
  };
  const rootServer = entryAt(entryAt(config, "mcp_servers"), "foxdb");
  const profileServer = entryAt(entryAt(profileConfig, "mcp_servers"), "foxdb");
  const direct = {
    configured:
      input.listed !== undefined || profileServer !== undefined || rootServer !== undefined,
    disabled:
      (entryAt(profileServer, "enabled") ?? entryAt(rootServer, "enabled") ?? input.listed) ===
      false,
  };
  const foxdbPlugin = readEntry("plugins", "foxdb@foxdb");
  const foxDev = readEntry("plugins", "fox-dev@fox-dev");
  const pluginNames = [config?.plugins, entryAt(profileConfig, "plugins")].flatMap((table) =>
    table !== null && typeof table === "object" ? Object.keys(table) : [],
  );
  const skillPacks = pluginSkillPacks(
    pluginNames.filter((name) => !readEntry("plugins", name).disabled),
  );
  return {
    foxdb: direct.configured || foxdbPlugin.configured,
    foxdbDisabled: direct.configured ? direct.disabled : foxdbPlugin.disabled,
    foxDev: foxDev.configured,
    foxDevDisabled: foxDev.disabled,
    skillPacks,
  };
});
