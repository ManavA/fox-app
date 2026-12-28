/** Reads which parts of Fox an agent's own configuration already has. Never writes any of it. */
import type { AgentMcpServer } from "@t3tools/contracts/agentTools";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { ClaudeSettings, CodexSettings } from "@t3tools/contracts/settings";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { parseCliArgs } from "@t3tools/shared/cliArgs";
import { isDshConfig } from "@t3tools/shared/dsh";
import { isFoxMcpServer } from "@t3tools/shared/foxMcpServer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseJsonc } from "jsonc-parser";

import { readClaudeFoxConfiguration } from "./claudeFoxConfiguration.ts";
import { claudeAccountConfigPath } from "./claudeResetCredits.ts";
import { readCodexFoxConfiguration } from "./codexFoxConfiguration.ts";
import { resolveClaudeHomePath } from "./Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "./Drivers/CodexHomeLayout.ts";
import { readFoxConfigurationFile } from "./foxConfigurationFile.ts";
import { inspectSkillFolders, pluginSkillPacks, type SkillPack } from "./skillPacks.ts";

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);
const decodeCodexSettings = Schema.decodeEffect(CodexSettings);

export interface NativeFox {
  readonly foxdb: boolean;
  readonly foxdbDisabled: boolean;
  readonly foxDev: boolean;
  readonly foxDevDisabled: boolean;
  readonly skillPacks: ReadonlyArray<SkillPack>;
}

interface NativeFoxInput {
  readonly instance: ProviderInstanceConfig | undefined;
  readonly cwd: string | null;
  readonly environment?: NodeJS.ProcessEnv;
  readonly agentServers: ReadonlyArray<AgentMcpServer>;
}

const runsFox = ({ name, transport }: AgentMcpServer) =>
  name === "foxdb" || (transport !== undefined && isFoxMcpServer({ enabled: true, transport }));

const foxSources = Effect.fnUntraced(function* (
  { agentServers, cwd }: NativeFoxInput,
  file: string,
) {
  const home = yield* HostProcess.HomeDirectory;
  // The list shows home as ~.
  const shown = (name: string) =>
    name === home || name.startsWith(`${home}/`) ? `~${name.slice(home.length)}` : name;
  return agentServers
    .filter(runsFox)
    .flatMap(({ sources }) => sources)
    .filter(
      (source) =>
        source.file === shown(file) &&
        (source.project === undefined || (cwd !== null && source.project === shown(cwd))),
    );
});

export const readClaudeNativeFox = Effect.fn("readClaudeNativeFox")(function* (
  input: NativeFoxInput,
) {
  const settings = yield* decodeClaudeSettings(input.instance?.config ?? {});
  const env = yield* mergeProviderInstanceEnvironment(
    input.instance?.environment,
    input.environment ?? (yield* HostProcess.Environment),
  );
  const configDir =
    settings.homePath.trim() || env.CLAUDE_CONFIG_DIR?.trim()
      ? yield* resolveClaudeHomePath(settings, env)
      : undefined;
  const sources = yield* foxSources(input, yield* claudeAccountConfigPath(configDir));
  return yield* readClaudeFoxConfiguration({
    configDir,
    cwd: input.cwd,
    listed: sources.length > 0,
  });
});

export const readCodexNativeFox = Effect.fn("readCodexNativeFox")(function* (
  input: NativeFoxInput,
) {
  const path = yield* Path.Path;
  const settings = yield* decodeCodexSettings(input.instance?.config ?? {});
  const env = yield* mergeProviderInstanceEnvironment(
    input.instance?.environment,
    input.environment ?? (yield* HostProcess.Environment),
  );
  const { sharedHomePath } = yield* resolveCodexHomeLayout(
    !settings.homePath && env.CODEX_HOME?.trim()
      ? { ...settings, homePath: env.CODEX_HOME }
      : settings,
  );
  const flags = parseCliArgs(settings.launchArgs);
  const shortProfileIndex = flags.positionals.indexOf("-p");
  const profile =
    flags.flags.profile ??
    (shortProfileIndex >= 0 ? flags.positionals[shortProfileIndex + 1] : undefined);
  const [source] = yield* foxSources(input, path.join(sharedHomePath, "config.toml"));
  const native = yield* readCodexFoxConfiguration({
    homeDirectory: sharedHomePath,
    listed: source && source.disabled !== true,
    ...(profile === undefined ? {} : { profile }),
  });
  const folders = yield* sharedSkillFolders(input.cwd);
  const skills = yield* inspectSkillFolders([path.join(sharedHomePath, "skills"), ...folders]);
  return {
    ...native,
    foxDev: native.foxDev || skills.foxDev,
    skillPacks: [...native.skillPacks, ...skills.skillPacks],
  };
});

/** `.agents/skills`, which Codex, dsh and OpenCode all read. */
const sharedSkillFolders = Effect.fnUntraced(function* (cwd: string | null) {
  const path = yield* Path.Path;
  return [yield* HostProcess.HomeDirectory, ...(cwd === null ? [] : [cwd])].map((folder) =>
    path.join(folder, ".agents", "skills"),
  );
});

const readDshNativeFox = Effect.fn("readDshNativeFox")(function* (input: NativeFoxInput) {
  const path = yield* Path.Path;
  const env = yield* mergeProviderInstanceEnvironment(
    input.instance?.environment,
    input.environment ?? (yield* HostProcess.Environment),
  );
  const home = env.DSH_HOME?.trim() || path.join(yield* HostProcess.HomeDirectory, ".dsh");
  const patches = yield* Effect.forEach(["", "profiles/acp"], (folder) =>
    readFoxConfigurationFile(path.join(home, folder, "cordis.patch.yml")),
  );
  const rows = patches
    .flatMap((text) => (text ?? "").split("\n"))
    .filter((line) => !line.trimStart().startsWith("#"));
  const skills = yield* inspectSkillFolders([
    path.join(home, "skills"),
    ...(input.cwd === null ? [] : [path.join(input.cwd, ".dsh", "skills")]),
    ...(yield* sharedSkillFolders(input.cwd)),
  ]);
  return {
    foxdb: rows.some((line) => /^\s*(?:-\s*)?serverName:\s*['"]?foxdb['"]?\s*$/u.test(line)),
    foxdbDisabled: false,
    foxDevDisabled: false,
    ...skills,
  };
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readOpenCodeNativeFox = Effect.fn("readOpenCodeNativeFox")(function* (input: NativeFoxInput) {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* mergeProviderInstanceEnvironment(
    input.instance?.environment,
    input.environment ?? (yield* HostProcess.Environment),
  );
  const config = path.join(env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config"), "opencode");
  const folders = [config, ...(input.cwd === null ? [] : [input.cwd])];
  const texts = yield* Effect.forEach(
    folders.flatMap((folder) =>
      ["opencode.json", "opencode.jsonc"].map((name) => path.join(folder, name)),
    ),
    readFoxConfigurationFile,
  );
  const configs = [...texts, env.OPENCODE_CONFIG_CONTENT].flatMap((text) => {
    const parsed: unknown = text === undefined ? undefined : parseJsonc(text);
    return isRecord(parsed) ? [parsed] : [];
  });
  const servers = configs.flatMap(({ mcp }) => (isRecord(mcp) ? Object.entries(mcp) : []));
  const plugins = configs.flatMap(({ plugin }) => (Array.isArray(plugin) ? plugin : []));
  const skills = yield* inspectSkillFolders([
    ...folders.flatMap((folder) =>
      ["skills", "skill", "plugins", "plugin"].map((name) =>
        path.join(folder === config ? folder : path.join(folder, ".opencode"), name),
      ),
    ),
    path.join(home, ".claude", "skills"),
    ...(yield* sharedSkillFolders(input.cwd)),
  ]);
  return {
    foxdb: servers.some(
      ([name, server]) =>
        name === "foxdb" ||
        (isRecord(server) &&
          Array.isArray(server.command) &&
          /(?:^|[\\/])fox$/u.test(String(server.command[0])) &&
          server.command.includes("mcp")),
    ),
    foxdbDisabled: false,
    foxDevDisabled: false,
    foxDev: skills.foxDev,
    skillPacks: [
      ...skills.skillPacks,
      ...pluginSkillPacks(
        plugins.flatMap((plugin) => (typeof plugin === "string" ? [plugin] : [])),
      ),
    ],
  };
});

/** The agents that load skill folders which Fox hands them for one session. Others get a list. */
export const takesSkillFolders = (instance: ProviderInstanceConfig) =>
  ["claudeAgent", "codex", "opencode"].includes(instance.driver) || isDshConfig(instance.config);

/** Where other agents look for skills, below the home folder and below a project. */
const SKILL_FOLDERS: Readonly<Record<string, ReadonlyArray<string>>> = {
  antigravity: [".gemini/config/skills", ".gemini/antigravity-cli/skills"],
  cursor: [".cursor/skills", ".claude/skills"],
  githubCopilot: [".copilot/skills", ".github/skills", ".claude/skills"],
  kiro: [".kiro/skills"],
  pi: [".pi/agent/skills", ".pi/skills"],
};

/** Whether the agent runs on a server that Fox did not start, which gets nothing from Fox. */
export const usesOwnServer = ({ driver, config }: ProviderInstanceConfig) =>
  driver === "opencode" &&
  isRecord(config) &&
  typeof config.serverUrl === "string" &&
  config.serverUrl.trim() !== "";

export const readNativeFox = Effect.fn("readNativeFox")(function* (
  input: NativeFoxInput & { readonly instance: ProviderInstanceConfig },
) {
  const { driver, config } = input.instance;
  if (driver === "claudeAgent") return yield* readClaudeNativeFox(input);
  if (driver === "codex") return yield* readCodexNativeFox(input);
  if (driver === "opencode") return yield* readOpenCodeNativeFox(input);
  if (isDshConfig(config)) return yield* readDshNativeFox(input);
  // Registry agents such as claude-acp read the files of the program they wrap.
  const { agentId, commandPath } = (isRecord(config) ? config : {}) as Record<string, unknown>;
  const wraps = driver === "acpRegistry" ? `${agentId} ${commandPath}`.toLowerCase() : "";
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const wrapped = { ...input, instance: { ...input.instance, config: {} } };
  const native = wraps.includes("claude")
    ? yield* readClaudeNativeFox(wrapped)
    : wraps.includes("codex")
      ? yield* readCodexNativeFox(wrapped)
      : undefined;
  const skills = yield* inspectSkillFolders([
    ...[home, ...(input.cwd === null ? [] : [input.cwd])].flatMap((root) =>
      (SKILL_FOLDERS[driver] ?? []).map((folder) => path.join(root, folder)),
    ),
    ...(yield* sharedSkillFolders(input.cwd)),
  ]);
  const listed = {
    foxdb: input.agentServers.some(
      (server) =>
        runsFox(server) &&
        server.sources.some(
          (source) =>
            source.driver === driver ||
            (source.driver !== undefined &&
              wraps.includes(source.driver.replace(/Agent$|^github/u, "").toLowerCase())),
        ),
    ),
    foxdbDisabled: false,
    foxDevDisabled: false,
    ...skills,
  } satisfies NativeFox;
  if (native === undefined) return listed;
  return {
    foxdb: listed.foxdb || native.foxdb,
    foxdbDisabled: native.foxdbDisabled,
    foxDev: listed.foxDev || native.foxDev,
    foxDevDisabled: native.foxDevDisabled,
    skillPacks: [...native.skillPacks, ...listed.skillPacks],
  };
});
