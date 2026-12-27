import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { dshInstanceConfig } from "@t3tools/shared/dsh";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { writeSavedSkill } from "../savedSkills/savedSkillFiles.ts";
import * as FoxAgents from "./FoxAgents.ts";

const id = ProviderInstanceId.make;
const projectId = ProjectId.make("project");
const foxServer = (enabled: boolean) => ({
  enabled,
  transport: { type: "stdio" as const, command: "fox", args: ["mcp"], env: [] },
});

/** A home folder with a fake `fox` that writes what it was asked into a log. */
const setup = Effect.fn("setup")(function* (
  options: {
    readonly settings?: Partial<ServerSettings>;
    readonly fox?: string;
    readonly files?: Readonly<Record<string, string>>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const home = path.join(root, "home");
  const project = path.join(home, "project");
  const bin = path.join(root, "bin");
  const log = path.join(root, "log");
  for (const folder of [path.join(project, ".git"), bin, path.join(root, "state")]) {
    yield* fs.makeDirectory(folder, { recursive: true });
  }
  yield* fs.writeFileString(log, "");
  yield* fs.writeFileString(
    path.join(bin, "fox"),
    `#!/bin/sh
echo "$*" >> '${log}'
case "$1" in
  mcp) ${options.fox ?? `cat > /dev/null; echo '{"result":{"tools":[{"name":"fox_find"}]}}'`} ;;
  hook) cat > /dev/null; echo '{"hookSpecificOutput":{"additionalContext":"about the project"}}' ;;
  context) echo "found: $2" ;;
esac
`,
  );
  yield* fs.chmod(path.join(bin, "fox"), 0o755);
  for (const [name, text] of Object.entries(options.files ?? {})) {
    yield* fs.makeDirectory(path.dirname(path.join(home, name)), { recursive: true });
    yield* fs.writeFileString(path.join(home, name), text);
  }
  const layerHost = Layer.mergeAll(
    Layer.succeed(HostProcess.HomeDirectory, home),
    Layer.succeed(HostProcess.Environment, { PATH: `${bin}:/usr/bin:/bin` }),
  );
  const layer = FoxAgents.layer.pipe(
    Layer.provide(AgentMcpServers.layer),
    Layer.provide(
      ServerSettingsService.layerTest({
        providerInstances: {
          [id("dsh")]: { driver: "acpRegistry", config: dshInstanceConfig() },
          [id("cursor")]: { driver: "cursor" },
        } as ServerSettings["providerInstances"],
        ...options.settings,
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest(root, path.join(root, "state"))),
    Layer.provide(ProcessRunner.layer),
    Layer.provide(layerHost),
    Layer.provideMerge(NodeServices.layer),
  );
  const context = yield* Layer.build(layer);
  const agents = yield* Effect.provide(FoxAgents.FoxAgents, context);
  return {
    agents,
    stateDir: Context.get(context, ServerConfig.ServerConfig).stateDir,
    home,
    project,
    session: (instance: string) =>
      agents.forSession({ instanceId: id(instance), projectId, cwd: project }),
    log: fs.readFileString(log).pipe(Effect.map((text) => text.split("\n").filter(Boolean))),
  };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const listed = (rows: ReadonlyArray<{ readonly instanceId: string }>, instance: string) =>
  rows.find((row) => row.instanceId === instance);

it.live("hands over saved skills, also with Fox's own skills off", () =>
  run(
    Effect.gen(function* () {
      const { session, stateDir } = yield* setup({ settings: { claudeFoxDevEnabled: false } });
      expect((yield* session("codex")).savedSkills).toEqual([]);
      const skill = { name: "one", description: "Use when.", instructions: "Do." };
      yield* writeSavedSkill(stateDir, null, skill);
      yield* writeSavedSkill(stateDir, projectId, skill);
      yield* writeSavedSkill(stateDir, ProjectId.make("other"), skill);
      const { skills, savedSkills } = yield* session("codex");
      expect(skills).toBeUndefined();
      expect(savedSkills).toEqual([
        `${stateDir}/saved-skills/projects/project`,
        `${stateDir}/saved-skills/all`,
      ]);
    }),
  ),
);

it.live("gives every agent fox-db, and Fox skills to those that can take them", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fox = yield* setup();
      for (const instance of ["claudeAgent", "codex", "opencode", "dsh"]) {
        const { server, skills } = yield* fox.session(instance);
        expect(server).toMatchObject({
          name: "foxdb",
          fromFox: true,
          transport: { args: ["mcp"] },
        });
        const plugin = yield* fs.readFileString(`${skills?.plugin}/skills/build/SKILL.md`);
        expect(plugin).toContain("\nname: build\n");
        const plain = yield* fs.readFileString(`${skills?.plain}/fox-dev-build/SKILL.md`);
        expect(plain).toContain("\nname: fox-dev-build\n");
        expect(plain).not.toMatch(/fox-dev:[a-z]/u);
      }
      expect(yield* fox.session("cursor")).toMatchObject({
        server: { name: "foxdb" },
        skills: undefined,
      });
    }),
  ),
);

it.live("indexes a project once, and never a folder that holds the home folder", () =>
  run(
    Effect.gen(function* () {
      const fox = yield* setup();
      yield* fox.session("dsh");
      yield* fox.session("codex");
      yield* fox.agents.forSession({ instanceId: id("dsh"), projectId, cwd: fox.home });
      // One index runs at a time, so by the end of this one the others would have shown.
      const last = `${fox.project}/packages/last`;
      yield* (yield* FileSystem.FileSystem).makeDirectory(`${last}/.git`, { recursive: true });
      yield* fox.agents.forSession({ instanceId: id("dsh"), projectId, cwd: last });
      const indexes = yield* fox.log.pipe(
        Effect.map((lines) => lines.filter((line) => line.startsWith("index"))),
        Effect.repeat({ until: (lines) => lines.includes(`index ${last} --quiet --no-global`) }),
        Effect.timeout("5 seconds"),
      );
      expect(indexes).toEqual([
        `index ${fox.project} --quiet --no-global`,
        `index ${last} --quiet --no-global`,
      ]);
    }),
  ),
);

it.live("leaves out a fox-db that does not answer, and says so", () =>
  run(
    Effect.gen(function* () {
      const fox = yield* setup({ fox: "exit 1" });
      expect((yield* fox.session("dsh")).server).toBeUndefined();
      expect((yield* fox.session("dsh")).server).toBeUndefined();
      expect((yield* fox.log).filter((line) => line === "mcp")).toHaveLength(1);
      expect(listed(yield* fox.agents.list, "dsh")).toMatchObject({
        foxdb: "broken",
        skills: "fox",
      });
    }),
  ),
);

it.live("never adds a second fox-db or a second fox-dev", () =>
  run(
    Effect.gen(function* () {
      const fox = yield* setup({
        files: {
          ".dsh/cordis.patch.yml":
            "- insert:\n    - id: foxdb\n      config:\n        serverName: foxdb\n",
          ".dsh/skills/fox-dev-build/SKILL.md": "",
          ".claude/settings.json": '{"enabledPlugins":{"foxdb@foxdb":true,"fox-dev@fox-dev":true}}',
          ".codex/config.toml": '[mcp_servers.foxdb]\ncommand = "fox"\nargs = ["mcp"]\n',
          ".config/opencode/opencode.json":
            '{"mcp":{"code":{"type":"local","command":["/opt/fox","mcp"]}}}',
        },
      });
      for (const instance of ["claudeAgent", "codex", "opencode", "dsh"]) {
        expect((yield* fox.session(instance)).server, instance).toBeUndefined();
      }
      const rows = yield* fox.agents.list;
      expect(listed(rows, "claudeAgent")).toMatchObject({ foxdb: "own", skills: "own" });
      expect(listed(rows, "dsh")).toMatchObject({ foxdb: "own", skills: "own" });

      const inSettings = yield* setup({ settings: { mcpServers: { code: foxServer(true) } } });
      expect((yield* inSettings.session("dsh")).server).toBeUndefined();
      expect(listed(yield* inSettings.agents.list, "dsh")).toMatchObject({ foxdb: "settings" });
      const switchedOff = yield* setup({ settings: { mcpServers: { foxdb: foxServer(false) } } });
      expect(listed(yield* switchedOff.agents.list, "dsh")).toMatchObject({ foxdb: "off" });
    }),
  ),
);

it.live("keeps Fox skills out beside another pack until the person chooses them", () =>
  run(
    Effect.gen(function* () {
      const files = {
        ".claude/settings.json": '{"enabledPlugins":{"superpowers@official":true}}',
        ".dsh/skills/using-superpowers/SKILL.md": "",
      };
      const fox = yield* setup({ files });
      const rows = yield* fox.agents.list;
      for (const instance of ["claudeAgent", "dsh"]) {
        expect((yield* fox.session(instance)).skills).toBeUndefined();
        expect(listed(rows, instance)).toMatchObject({
          skills: "other-pack",
          skillPack: "superpowers",
        });
      }
      expect(listed(rows, "codex")).toMatchObject({ skills: "fox" });

      const chosen = yield* setup({
        files,
        settings: { foxSkillsByAgent: { [id("dsh")]: true, [id("codex")]: false } },
      });
      expect((yield* chosen.session("dsh")).skills).toBeDefined();
      expect((yield* chosen.session("codex")).skills).toBeUndefined();

      const off = yield* setup({ settings: { claudeFoxDevEnabled: false, foxdbForAgents: false } });
      expect(yield* off.session("dsh")).toEqual({
        server: undefined,
        skills: undefined,
        savedSkills: [],
      });
      expect(listed(yield* off.agents.list, "dsh")).toMatchObject({ foxdb: "off", skills: "off" });
    }),
  ),
);

it.live("finds what fox-db knows about a prompt, with the project's note on the first turn", () =>
  run(
    Effect.gen(function* () {
      const fox = yield* setup();
      const ask = (prompt: string, first: boolean, instance = "dsh") =>
        fox.agents.context({
          instanceId: id(instance),
          projectId,
          cwd: fox.project,
          threadId: "thread",
          prompt,
          first,
        });
      expect(yield* ask("who calls total", true)).toBe(
        "about the project\n\nfound: who calls total",
      );
      expect(yield* ask("who calls total", false)).toBe("found: who calls total");
      expect(yield* ask("/compact", false)).toBeUndefined();
      expect(yield* ask("--all", false)).toBeUndefined();
      // This agent's adapter would drop it.
      expect(yield* ask("who calls total", true, "cursor")).toBeUndefined();
      expect(yield* fox.log).toContain("hook session-start --harness dsh");
    }),
  ),
);

it.effect("asks a fox-db that failed again after a minute", () =>
  run(
    Effect.gen(function* () {
      const fox = yield* setup({ fox: "exit 1" });
      const asked = fox.log.pipe(
        Effect.map((lines) => lines.filter((line) => line === "mcp").length),
      );
      yield* fox.session("dsh");
      yield* TestClock.adjust("61 seconds");
      yield* fox.session("dsh");
      expect(yield* asked).toBe(2);
    }),
  ),
);
