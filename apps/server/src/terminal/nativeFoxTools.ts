import type { NativeTerminalAgent } from "@t3tools/contracts/terminal";
import type { FoxSkillFolders } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { dshSessionReporter, openCodeSessionReporter } from "./nativeProgramReports.ts";

export interface NativeFoxTools {
  readonly command?: string;
  readonly skills?: FoxSkillFolders;
  readonly disabledSkills?: ReadonlyArray<string>;
  readonly skillInstruction?: string;
}

const empty: {
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
} = { args: [], env: {} };

const Json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeEffect(Json);
const decodeJson = Schema.decodeUnknownOption(Json);

function configObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
}

export function mergeNativeClaudeArgs(args: ReadonlyArray<string>, foxArgs: ReadonlyArray<string>) {
  const merged = [...args];
  const remaining = [...foxArgs];
  const current = merged.lastIndexOf("--settings");
  const overlay = remaining.indexOf("--settings");
  if (current >= 0 && overlay >= 0) {
    const settings = decodeJson(merged[current + 1]);
    const fox = decodeJson(remaining[overlay + 1]);
    if (settings._tag === "Some" && fox._tag === "Some") {
      const base = configObject(settings.value);
      const extra = configObject(fox.value);
      merged[current + 1] = JSON.stringify({
        ...base,
        ...extra,
        skillOverrides: {
          ...configObject(base.skillOverrides),
          ...configObject(extra.skillOverrides),
        },
      });
      remaining.splice(overlay, 2);
    }
  }
  const prompt = merged.lastIndexOf("--append-system-prompt");
  const instruction = remaining.indexOf("--append-system-prompt");
  if (prompt >= 0 && instruction >= 0) {
    merged[prompt + 1] = [merged[prompt + 1], remaining[instruction + 1]].join("\n\n");
    remaining.splice(instruction, 2);
  }
  return [...merged, ...remaining];
}

export const prepareNativeFoxTools = Effect.fn("terminal.prepareNativeFoxTools")(function* (
  agent: NativeTerminalAgent,
  { command, skills, disabledSkills = [], skillInstruction }: NativeFoxTools,
  env: NodeJS.ProcessEnv,
  patchPath: string,
  openCodeStandalone = false,
  sessionReport?: { readonly path: string; readonly cwd: string },
) {
  if (command === undefined && skills === undefined && sessionReport === undefined) return empty;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const mcp =
    command === undefined
      ? undefined
      : {
          command,
          args: ["mcp"],
          env: { FOXDB_NO_GLOBAL: "1" },
        };
  switch (agent) {
    case "claude":
      return {
        args: [
          ...(skills === undefined ? [] : ["--plugin-dir", skills.plugin]),
          ...(disabledSkills.length === 0
            ? []
            : [
                "--settings",
                yield* encodeJson({
                  skillOverrides: Object.fromEntries(disabledSkills.map((name) => [name, "off"])),
                }),
              ]),
          ...(skillInstruction === undefined ? [] : ["--append-system-prompt", skillInstruction]),
          ...(mcp === undefined
            ? []
            : ["--mcp-config", yield* encodeJson({ mcpServers: { foxdb: mcp } })]),
        ],
        env: {},
      };
    case "codex": {
      const folders = skills === undefined ? [] : yield* fs.readDirectory(skills.plain);
      const skillsList = folders
        .toSorted()
        .map((name) => path.join(skills!.plain, name, "SKILL.md"));
      return {
        args: [
          ...(mcp === undefined
            ? []
            : [
                "-c",
                `mcp_servers.foxdb.command=${yield* encodeJson(mcp.command)}`,
                "-c",
                'mcp_servers.foxdb.args=["mcp"]',
                "-c",
                'mcp_servers.foxdb.env.FOXDB_NO_GLOBAL="1"',
              ]),
          ...(disabledSkills.length === 0
            ? []
            : [
                "-c",
                `skills.config=[${disabledSkills.map((name) => `{name=${JSON.stringify(name)},enabled=false}`).join(",")}]`,
              ]),
          ...(skillsList.length === 0
            ? []
            : [
                "-c",
                `developer_instructions=${yield* encodeJson(
                  [
                    "Fox skills. Read the relevant SKILL.md before using a skill.",
                    ...skillsList,
                  ].join("\n"),
                )}`,
              ]),
        ],
        env: {},
      };
    }
    case "opencode": {
      const tuiEnv: Record<string, string> = {};
      if (!openCodeStandalone && sessionReport !== undefined && !env.OPENCODE_TUI_CONFIG) {
        const reporterPath = `${patchPath}.mjs`;
        const url = yield* path.toFileUrl(reporterPath);
        yield* fs.writeFileString(
          reporterPath,
          openCodeSessionReporter(sessionReport.path, sessionReport.cwd),
          { mode: 0o600 },
        );
        yield* fs.writeFileString(patchPath, yield* encodeJson({ plugin: [url.href] }), {
          mode: 0o600,
        });
        tuiEnv.OPENCODE_TUI_CONFIG = patchPath;
      }
      if (mcp === undefined && skills === undefined) return { args: [], env: tuiEnv };
      const parsed = decodeJson(env.OPENCODE_CONFIG_CONTENT ?? "{}");
      if (parsed._tag === "None") return { args: [], env: tuiEnv };
      const config = configObject(parsed.value);
      const existingSkills = config.skills;
      const skillConfig = configObject(existingSkills);
      const skillPaths: ReadonlyArray<unknown> = Array.isArray(skillConfig.paths)
        ? skillConfig.paths
        : [];
      const mcpServers = configObject(config.mcp);
      const permission = configObject(config.permission);
      const skillPermissions = configObject(permission.skill);
      if (typeof config.permission === "string") permission["*"] = config.permission;
      if (typeof permission.skill === "string") skillPermissions["*"] = permission.skill;
      if (mcp !== undefined && !Object.hasOwn(mcpServers, "foxdb")) {
        mcpServers.foxdb = {
          type: "local",
          command: [mcp.command, ...mcp.args],
          environment: mcp.env,
        };
      }
      return {
        args: [],
        env: {
          ...tuiEnv,
          OPENCODE_CONFIG_CONTENT: yield* encodeJson({
            ...config,
            ...(mcp === undefined ? {} : { mcp: mcpServers }),
            ...(disabledSkills.length === 0
              ? {}
              : {
                  permission: {
                    ...permission,
                    skill: {
                      ...skillPermissions,
                      ...Object.fromEntries(disabledSkills.map((name) => [name, "deny"])),
                    },
                  },
                }),
            ...(skills === undefined
              ? {}
              : {
                  skills:
                    openCodeStandalone || Array.isArray(existingSkills)
                      ? [...(Array.isArray(existingSkills) ? existingSkills : []), skills.plain]
                      : {
                          ...skillConfig,
                          paths: [...skillPaths, skills.plain],
                        },
                }),
          }),
        },
      };
    }
    case "deepseek": {
      const reporterPath = `${patchPath}.mjs`;
      if (sessionReport !== undefined)
        yield* fs.writeFileString(reporterPath, dshSessionReporter, { mode: 0o600 });
      const plugins = [
        ...(sessionReport === undefined
          ? []
          : [
              {
                id: "fox-native-session",
                name: reporterPath,
                config: { report: sessionReport.path, cwd: sessionReport.cwd },
              },
            ]),
        ...(mcp === undefined
          ? []
          : [
              {
                id: "foxdb",
                name: "@deepseek-ai/dsh-mcp-client",
                config: { ...mcp, serverName: "foxdb", transport: "stdio" },
              },
            ]),
        ...(skills === undefined
          ? []
          : [
              {
                id: "fox-skills",
                name: "@deepseek-ai/dsh-skill-filesystem",
                config: {
                  providerName: "fox",
                  includeDefaultRoots: false,
                  customSkillDirs: [skills.plain],
                  watch: false,
                },
              },
            ]),
      ];
      yield* fs.writeFileString(patchPath, yield* encodeJson([{ insert: plugins }]), {
        mode: 0o600,
      });
      return { args: ["--patch", patchPath], env: {} };
    }
    case "antigravity":
      return empty;
  }
});
