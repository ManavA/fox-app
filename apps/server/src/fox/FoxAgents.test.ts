import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { plainSkillFolders } from "@t3tools/provider-core/server/mcpSession";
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
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ProcessRunner from "../processRunner.ts";
import { folderSkillPacks } from "../provider/skillPacks.ts";
import * as FoxdbInstall from "../project/FoxdbInstall.ts";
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
    /** What `fox index` does, with the folder in `$2`. */
    readonly index?: string;
    readonly install?: FoxdbInstall.FoxdbInstallShape;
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
test "$FOXDB_NO_GLOBAL" = 1 || echo "with global notes: $*" >> '${log}'
case "$1" in
  mcp) ${options.fox ?? `cat > /dev/null; echo '{"result":{"tools":[{"name":"fox_find"}]}}'`} ;;
  index) ${options.index ?? ":"} ;;
  hook) echo "for agent $FOXDB_AGENT" >> '${log}'; cat > /dev/null; echo '{"hookSpecificOutput":{"additionalContext":"about the project"}}' ;;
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
    Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provide(
      ServerSettingsService.layerTest({
        providerInstances: {
          [id("dsh")]: { driver: "acpRegistry", config: dshInstanceConfig() },
          [id("cursor")]: { driver: "cursor", enabled: true },
          [id("antigravity")]: { driver: "antigravity", enabled: true },
          [id("pi")]: { driver: "pi", enabled: true },
        } as unknown as ServerSettings["providerInstances"],
        ...options.settings,
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest(root, path.join(root, "state"))),
    Layer.provide(ProcessRunner.layer),
    Layer.provide(Layer.succeed(FoxdbInstall.FoxdbInstall, options.install)),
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
    fox: path.join(bin, "fox"),
    at: (cwd: string) => agents.forSession({ instanceId: id("dsh"), projectId, cwd }),
    session: (instance: string) =>
      agents.forSession({ instanceId: id(instance), projectId, cwd: project }),
    log: fs.readFileString(log).pipe(Effect.map((text) => text.split("\n").filter(Boolean))),
  };
});

it("matches installed skill folder names and keeps unrelated skills", () => {
  // Superpowers 7.0.2 and the loose Matt Pocock skill folder names.
  const names = new Set([
    "brainstorming",
    "dispatching-parallel-agents",
    "executing-plans",
    "finishing-a-development-branch",
    "receiving-code-review",
    "requesting-code-review",
    "subagent-driven-development",
    "systematic-debugging",
    "test-driven-development",
    "using-git-worktrees",
    "using-superpowers",
    "verification-before-completion",
    "writing-plans",
    "writing-skills",
    "mp-code-review",
    "mp-codebase-design",
    "mp-diagnosing-bugs",
    "mp-handoff",
    "mp-implement",
    "mp-implement-spec",
    "mp-pr",
    "mp-prototype",
    "mp-research",
    "mp-tdd",
    "mp-to-spec",
    "mp-to-tickets",
    "mp-writing-for-agents",
    "sp-brainstorming",
    "sp-writing-plans",
  ]);
  const packs = folderSkillPacks(names);
  expect(packs.map(({ name }) => name)).toEqual(["superpowers", "mattpocock-skills"]);
  expect(packs[0]?.skills).toContain("sp-writing-plans");
  expect(packs[1]?.skills).toContain("mp-to-spec");
  expect(packs.flatMap(({ skills }) => skills)).not.toContain("writing-skills");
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

it.live("gives every agent fox-db and Fox skills", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fox = yield* setup();
      for (const instance of [
        "claudeAgent",
        "codex",
        "opencode",
        "dsh",
        "cursor",
        "antigravity",
        "githubCopilot",
        "kiro",
        "pi",
        "muse",
        "fx",
      ]) {
        const { server, skills } = yield* fox.session(instance);
        expect(server).toMatchObject({
          name: "foxdb",
          fromFox: true,
          transport: { args: ["mcp"], env: [{ name: "FOXDB_NO_GLOBAL", value: "1" }] },
        });
        const plugin = yield* fs.readFileString(`${skills?.plugin}/skills/build/SKILL.md`);
        expect(plugin).toContain("\nname: build\n");
        const plain = yield* fs.readFileString(`${skills?.plain}/fox-dev-build/SKILL.md`);
        expect(plain).toContain("\nname: fox-dev-build\n");
        expect(plain).not.toMatch(/fox-dev:[a-z]/u);
      }
    }),
  ),
);

it.live("lists the skills for agents that load no skill folders", () =>
  run(
    Effect.gen(function* () {
      const fox = yield* setup();
      yield* writeSavedSkill(fox.stateDir, null, {
        name: "deploy",
        description: "Use to deploy.",
        instructions: "Do.",
      });
      const listFor = Effect.fnUntraced(function* (instance: string, takesFolders = true) {
        const session = yield* fox.session(instance);
        return yield* fox.agents.skillList({
          instanceId: id(instance),
          folders: plainSkillFolders({
            foxSkills: session.skills,
            savedSkills: session.savedSkills,
          }),
          hidden: ["fox-dev-plan"],
          takesFolders,
        });
      });
      for (const instance of ["antigravity", "cursor"]) {
        const text = yield* listFor(instance);
        expect(text).toContain(`In ${fox.stateDir}/fox-skills/plain:\n- fox-dev-build: `);
        expect(text).toContain("/saved-skills/all/skills:\n- deploy: Use to deploy.");
        expect(text).toMatch(/- fox-dev-handoff: .* Only when the user names it\.\n/u);
        expect(text).not.toContain("- fox-dev-plan:");
      }
      expect(yield* listFor("opencode")).toBeUndefined();
      expect(yield* listFor("opencode", false)).toContain("- fox-dev-build:");
    }),
  ),
);

it.live("leaves an agent's own fox-dev and skill pack alone, also in Antigravity", () =>
  run(
    Effect.gen(function* () {
      const own = yield* setup({
        files: { ".gemini/config/skills/fox-dev-build/SKILL.md": "" },
      });
      expect((yield* own.session("antigravity")).skills).toBeUndefined();
      expect(listed(yield* own.agents.list, "antigravity")).toMatchObject({ skills: "own" });
      const pack = yield* setup({
        files: { ".cursor/skills/using-superpowers/SKILL.md": "" },
      });
      expect(listed(yield* pack.agents.list, "cursor")).toMatchObject({ skills: "fox" });
    }),
  ),
);

it.live("indexes a project once, and never a folder that holds the home folder", () =>
  run(
    Effect.gen(function* () {
      const fox = yield* setup();
      yield* fox.session("dsh");
      yield* fox.session("codex");
      yield* fox.at(fox.home);
      const fs = yield* FileSystem.FileSystem;
      for (const folder of ["src/deep", "../notes"]) {
        yield* fs.makeDirectory(`${fox.project}/${folder}`, { recursive: true });
      }
      yield* fox.at(`${fox.project}/src/deep`);
      // Not a repository: `fox mcp` indexes it itself.
      yield* fox.at(`${fox.home}/notes`);
      // One index runs at a time, so by the end of this one the others would have shown.
      const last = `${fox.project}/packages/last`;
      yield* fs.makeDirectory(`${last}/.git`, { recursive: true });
      yield* fox.at(last);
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

it.live("says so when it could not write its skills", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fox = yield* setup();
      yield* fs.remove(fox.stateDir, { recursive: true });
      yield* fs.writeFileString(fox.stateDir, "");
      expect((yield* fox.session("codex")).skills).toBeUndefined();
      expect(listed(yield* fox.agents.list, "codex")).toMatchObject({ skills: "unsupported" });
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

it.live("adds Fox skills beside other packs by default and preserves explicit choices", () =>
  run(
    Effect.gen(function* () {
      const files = {
        ".claude/settings.json": '{"enabledPlugins":{"superpowers@official":true}}',
        ".dsh/skills/using-superpowers/SKILL.md": "",
        ".dsh/skills/mp-to-spec/SKILL.md": "",
        ".dsh/skills/mp-review/SKILL.md": "",
        ".dsh/skills/ask-matt/SKILL.md": "",
        ".codex/skills/using-agent-skills/SKILL.md": "",
        ".codex/skills/planning-and-task-breakdown/SKILL.md": "",
        ".codex/skills/accessibility-engineering/SKILL.md": "",
        ".config/opencode/opencode.json": '{"plugin":["file:///example/superpowers.js"]}',
        ".config/opencode/skills/superpowers/brainstorming/SKILL.md": "",
        ".config/opencode/skills/superpowers/writing-skills/SKILL.md": "",
      };
      const fox = yield* setup({ files });
      const rows = yield* fox.agents.list;
      for (const instance of ["claudeAgent", "dsh"]) {
        const session = yield* fox.session(instance);
        expect(session.skills).toBeDefined();
        expect(session.skillInstruction).toContain("Fox skills");
        expect(listed(rows, instance)).toMatchObject({ skills: "fox", skillOrder: "fox-first" });
      }
      const claudeTab = yield* fox.agents.forNativeSession("claude", fox.project, {});
      expect(claudeTab.skillInstruction).toBe((yield* fox.session("claudeAgent")).skillInstruction);
      expect(claudeTab.skills).toBeDefined();
      expect(listed(rows, "codex")).toMatchObject({ skills: "fox", skillPack: "agent-skills" });
      expect(listed(rows, "dsh")).toMatchObject({ skillPack: "superpowers, mattpocock-skills" });
      expect(yield* fox.session("dsh")).toMatchObject({
        skillInstruction: expect.stringContaining("Fox skills"),
      });
      expect((yield* fox.session("codex")).disabledSkills).toEqual([
        "planning-and-task-breakdown",
        "using-agent-skills",
      ]);
      const openCode = yield* fox.session("opencode");
      expect(openCode.disabledSkills).toContain("brainstorming");
      expect(openCode.disabledSkills).not.toContain("writing-skills");
      expect(openCode.skillInstruction).toBeUndefined();
      const native = yield* fox.agents.forNativeSession("codex", fox.project, {});
      expect(native.disabledSkills).toEqual(["planning-and-task-breakdown", "using-agent-skills"]);
      expect(native.skills).toBeDefined();

      const chosen = yield* setup({
        files,
        settings: {
          foxSkillsByAgent: {
            [id("dsh")]: true,
            [id("codex")]: false,
            [id("other-codex")]: "both",
          },
        },
      });
      expect((yield* chosen.session("dsh")).skills).toBeDefined();
      expect((yield* chosen.session("dsh")).skillInstruction).toBeUndefined();
      expect(
        (yield* chosen.agents.forNativeSession("codex", chosen.project, {})).skills,
      ).toBeUndefined();
      const alternate = yield* chosen.agents.forNativeSession(
        "codex",
        chosen.project,
        {},
        id("other-codex"),
      );
      expect(alternate.skills).toBeDefined();
      expect(alternate.disabledSkills).toBeUndefined();
      const only = yield* setup({
        files,
        settings: { foxSkillsByAgent: { [id("dsh")]: "only-pack" } },
      });
      expect((yield* only.session("dsh")).skills).toBeUndefined();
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
      expect(yield* ask("who calls total", true)).toEqual(
        expect.stringMatching(
          /^about the project\n\n.*fox_memory op=note.*\n\nfound: who calls total$/u,
        ),
      );
      expect(yield* ask("who calls total", false)).toBe("found: who calls total");
      expect(yield* ask("/compact", false)).toBeUndefined();
      expect(yield* ask("--all", false)).toBeUndefined();
      expect(yield* ask("who calls total", true, "pi")).toBe("found: who calls total");
      expect(listed(yield* fox.agents.list, "pi")).toMatchObject({ foxdb: "hints", skills: "fox" });
      for (const instance of ["cursor", "antigravity"]) {
        expect(yield* ask("who calls total", true, instance)).toEqual(
          expect.stringMatching(
            /^about the project\n\n.*fox_memory op=note.*\n\nfound: who calls total$/u,
          ),
        );
      }
      const log = yield* fox.log;
      expect(log).toContain("hook session-start --harness dsh");
      expect(log).toContain("for agent thread");
      expect(log.filter((line) => line.startsWith("with global notes"))).toEqual([]);
    }),
  ),
);

it.effect("asks again in the background, so a chat never waits for a fox-db that hangs", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fox = yield* setup();
      const works = yield* fs.readFileString(fox.fox);
      const asked = fox.log.pipe(
        Effect.map((lines) => lines.filter((line) => line === "mcp").length),
      );
      const server = fox.session("claudeAgent").pipe(Effect.map((session) => session.server));
      const replace = (text: string) => fs.writeFileString(fox.fox, text);

      expect(yield* server).toBeDefined();
      yield* replace(works.replace(/mcp\) .*;;/u, "mcp) exec sleep 1000 ;;"));
      yield* TestClock.adjust("6 minutes");
      // The clock stands still, so waiting for the answer would never end.
      expect(yield* server).toBeDefined();
      yield* asked.pipe(Effect.repeat({ until: (count) => count === 2 }));
      expect(yield* server).toBeDefined();
      yield* server.pipe(
        Effect.tap(TestClock.adjust("1 second")),
        Effect.repeat({ until: (found) => found === undefined }),
      );

      yield* replace(works);
      yield* TestClock.adjust("61 seconds");
      yield* server.pipe(Effect.repeat({ until: (found) => found !== undefined }));
    }),
  ),
);

it.effect(
  "lets other projects index beside a very large one, and does not start that one again",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fox = yield* setup({ index: 'case "$2" in */project) exec sleep 1000 ;; esac' });
        const indexes = fox.log.pipe(
          Effect.map((lines) =>
            lines.flatMap((line) => /^index \S*\/(\S+)/u.exec(line)?.[1] ?? []),
          ),
        );
        const until = (folders: ReadonlyArray<string>) =>
          indexes.pipe(Effect.repeat({ until: (seen) => seen.length === folders.length }));
        const openIn = Effect.fnUntraced(function* (folder: string) {
          yield* fs.makeDirectory(`${fox.home}/${folder}/.git`, { recursive: true });
          yield* fox.at(`${fox.home}/${folder}`);
        });
        yield* openIn("project");
        yield* until(["project"]);
        yield* openIn("small");
        yield* TestClock.adjust("61 seconds");
        expect(yield* until(["project", "small"])).toEqual(["project", "small"]);

        yield* TestClock.adjust("30 minutes");
        yield* openIn("project");
        yield* openIn("last");
        expect(yield* until(["project", "small", "last"])).toEqual(["project", "small", "last"]);
      }),
    ),
);

it.live("is off while the drive with fox-db's folder is away", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fox = yield* setup();
      const state = fox.agents.list.pipe(Effect.map((rows) => listed(rows, "dsh")));
      expect((yield* fox.session("dsh")).server).toBeDefined();
      yield* fs.symlink(`${fox.home}/drive/foxdb`, `${fox.home}/.foxdb`);
      expect((yield* fox.session("dsh")).server).toBeUndefined();
      expect(yield* state).toMatchObject({ foxdb: "away" });
      yield* fs.makeDirectory(`${fox.home}/drive/foxdb`, { recursive: true });
      expect((yield* fox.session("dsh")).server).toBeDefined();

      const missingFolder = { folder: "/away", drive: null };
      const install = (selection: object) =>
        setup({
          install: {
            ...FoxdbInstall.unavailable,
            current: FoxdbInstall.unavailable.current.pipe(
              Effect.map((current) => ({ ...current, ...selection })),
            ),
          },
        });
      const away = yield* install({ missingFolder });
      expect((yield* away.session("dsh")).server).toBeUndefined();
      // Fox's own store does not need that folder.
      const separate = yield* install({ store: "separate" });
      yield* fs.symlink(`${separate.home}/gone`, `${separate.home}/.foxdb`);
      expect((yield* separate.session("dsh")).server).toBeDefined();
    }),
  ),
);

it.live("gives nothing to an OpenCode server that Fox did not start, and says so", () =>
  run(
    Effect.gen(function* () {
      const opencode = (serverUrl: string) =>
        setup({
          settings: {
            providerInstances: {
              [id("opencode")]: { driver: "opencode", enabled: true, config: { serverUrl } },
            } as unknown as ServerSettings["providerInstances"],
          },
        });
      const external = yield* opencode("http://127.0.0.1:4096");
      expect(yield* external.session("opencode")).toEqual({
        server: undefined,
        skills: undefined,
        savedSkills: [],
      });
      expect(listed(yield* external.agents.list, "opencode")).toMatchObject({
        foxdb: "external",
        skills: "external",
      });
      expect((yield* (yield* opencode(" ")).session("opencode")).server).toBeDefined();
    }),
  ),
);
