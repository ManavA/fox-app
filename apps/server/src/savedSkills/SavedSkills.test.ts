import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { makeStoredSkillImprovement } from "./storedSkillImprovement.ts";
import { savedSkillFolders } from "./savedSkillFiles.ts";
import * as SavedSkills from "./SavedSkills.ts";

const projectId = ProjectId.make("project/one");
const threadId = ThreadId.make("thread");
const skill = {
  name: "release-notes",
  description: 'Use when someone asks for "release notes": the short kind.',
  instructions: "## Steps\n\n1. Run `git log`.\n\n---\n\nThen write.",
};

const setup = Effect.fn("setup")(function* (
  options: {
    readonly items?: ReadonlyArray<object>;
    readonly written?: { name: string; description: string; instructions: string };
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const home = path.join(root, "home");
  const project = path.join(home, "project");
  const asked: Array<{ conversation: string; savedSkills: string; cwd: string }> = [];
  const rescanned: string[] = [];
  let offered: ProviderRegistry.WorkspaceSkills = () => Effect.succeed([]);
  yield* fs.makeDirectory(project, { recursive: true });
  const thread = {
    id: threadId,
    projectId,
    worktreePath: null,
    modelSelection: { instanceId: "claudeAgent", model: "some-model" },
  };
  const visibleTurnItems = (options.items ?? []).map((item) => ({
    item: item as OrchestrationV2TurnItem,
  }));
  const layer = SavedSkills.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ThreadManagementService.ThreadManagementService, {
          getThreadSnapshot: () => Effect.succeed({ projection: { thread, visibleTurnItems } }),
        } as never),
        Layer.succeed(ProjectService.ProjectService, {
          getById: () => Effect.succeedSome({ workspaceRoot: project }),
          projectIdOfWorkspace: (cwd: string) =>
            Effect.succeed(cwd === "/elsewhere" ? ProjectId.make("other") : projectId),
        } as never),
        Layer.succeed(ProviderRegistry.ProviderRegistry, {
          getProviders: Effect.succeed([
            { workspaceSnapshots: [{ cwd: project }, { cwd: "/worktree" }, { cwd: "/elsewhere" }] },
            { workspaceSnapshots: [{ cwd: project }] },
          ]),
          setWorkspaceSkills: (skills: ProviderRegistry.WorkspaceSkills) =>
            Effect.sync(() => {
              offered = skills;
            }),
          rescanWorkspace: (cwd: string) => Effect.sync(() => rescanned.push(cwd)),
        } as never),
        Layer.succeed(TextGeneration.TextGeneration, {
          generateSkillDraft: (input: (typeof asked)[number]) => {
            asked.push(input);
            return Effect.succeed(options.written ?? skill);
          },
        } as never),
        ServerConfig.layerTest(root, path.join(root, "state")),
        ProcessRunner.layer,
        Layer.succeed(HostProcess.HomeDirectory, home),
        Layer.succeed(HostProcess.Environment, {}),
        Layer.succeed(HostProcess.Platform, "linux"),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(root, path.join(root, "state"))),
    Layer.provideMerge(NodeServices.layer),
  );
  const context = yield* Layer.build(layer);
  return {
    skills: Context.get(context, SavedSkills.SavedSkills),
    stateDir: Context.get(context, ServerConfig.ServerConfig).stateDir,
    home,
    project,
    asked,
    rescanned,
    offered: (driver: string, cwd: string) => offered(ProviderDriverKind.make(driver), cwd),
  };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("saves a skill where the agents of its project find it, and shows a change first", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { skills, stateDir } = yield* setup();
      expect(yield* savedSkillFolders(stateDir, projectId)).toEqual([]);

      expect(yield* skills.save({ projectId, skill, replaces: null })).toEqual({ _tag: "Saved" });
      const [folder] = yield* savedSkillFolders(stateDir, projectId);
      expect(yield* savedSkillFolders(stateDir, ProjectId.make("other"))).toEqual([]);
      expect(yield* fs.readFileString(`${folder}/skills/release-notes/SKILL.md`)).toMatch(
        /^---\nname: release-notes\ndescription: "Use when .*\n---\n\n## Steps/u,
      );
      expect(yield* fs.readFileString(`${folder}/.claude-plugin/plugin.json`)).toContain(
        '"name":"saved-project"',
      );
      expect(yield* skills.list).toEqual([{ projectId, ...skill }]);

      const changed = { ...skill, instructions: "Do it better." };
      const refused = yield* skills.save({ projectId, skill: changed, replaces: null });
      expect(refused).toEqual({ _tag: "Exists", current: { projectId, ...skill } });
      expect(yield* skills.list).toEqual([{ projectId, ...skill }]);
      // What was agreed to is not what is there any more.
      const stale = { ...skill, instructions: "Older." };
      expect(yield* skills.save({ projectId, skill: changed, replaces: stale })).toMatchObject({
        _tag: "Exists",
      });
      yield* skills.save({ projectId, skill: changed, replaces: skill });
      expect(yield* skills.list).toEqual([{ projectId, ...changed }]);

      const forAll = { projectId: null, skill, replaces: null };
      expect(yield* skills.save(forAll)).toEqual({ _tag: "NameTaken", by: "project" });
    }),
  ),
);

it.live(
  "offers a saved skill in the composers of its project, by the name each agent has for it",
  () =>
    run(
      Effect.gen(function* () {
        const { skills, stateDir, project, rescanned, offered } = yield* setup();
        yield* skills.save({ projectId, skill, replaces: null });
        expect(rescanned).toEqual([project, "/worktree"]);
        const [folder] = yield* savedSkillFolders(stateDir, projectId);
        const offer = {
          name: "saved-project:release-notes",
          description: skill.description,
          path: `${folder}/skills/release-notes/SKILL.md`,
          scope: "project",
          enabled: true,
        };
        expect(yield* offered("codex", "/worktree")).toEqual([offer]);
        expect(yield* offered("claudeAgent", project)).toEqual([offer]);
        expect(yield* offered("opencode", project)).toEqual([{ ...offer, name: "release-notes" }]);
        expect(yield* offered("codex", "/elsewhere")).toEqual([]);

        const shared = { ...skill, name: "greeting" };
        rescanned.length = 0;
        yield* skills.save({ projectId: null, skill: shared, replaces: null });
        expect(rescanned).toEqual([project, "/worktree", "/elsewhere"]);
        expect((yield* offered("codex", "/elsewhere")).map(({ name }) => name)).toEqual([
          "saved:greeting",
        ]);
        yield* skills.remove({ projectId, name: skill.name });
        expect((yield* offered("codex", project)).map(({ name }) => name)).toEqual([
          "saved:greeting",
        ]);
      }),
    ),
);

it.live("leaves an agent's own skill of the same name alone", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { skills, home, project } = yield* setup();
      for (const [root, name] of [
        [`${home}/.claude`, "one"],
        [`${project}/.agents`, "two"],
      ]) {
        yield* fs.makeDirectory(`${root}/skills/${name}`, { recursive: true });
        yield* fs.writeFileString(`${root}/skills/${name}/SKILL.md`, "mine");
        expect(
          yield* skills.save({ projectId, skill: { ...skill, name: name! }, replaces: null }),
        ).toEqual({ _tag: "NameTaken", by: "agent" });
      }
      expect(yield* skills.list).toEqual([]);
    }),
  ),
);

it.live("removes a skill to the trash, also when one of its name is there", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { skills, home, stateDir } = yield* setup();
      for (const _ of [1, 2]) {
        yield* skills.save({ projectId: null, skill, replaces: null });
        yield* skills.remove({ projectId: null, name: skill.name });
      }
      expect(yield* skills.list).toEqual([]);
      expect(yield* savedSkillFolders(stateDir, null)).toEqual([]);
      const trash = `${home}/.local/share/Trash`;
      const trashed = yield* fs.readDirectory(`${trash}/files`);
      expect(trashed).toHaveLength(2);
      expect(yield* fs.exists(`${trash}/files/release-notes/SKILL.md`)).toBe(true);
      expect(yield* fs.readFileString(`${trash}/info/release-notes.trashinfo`)).toContain(
        `Path=${stateDir}/saved-skills/all/skills/release-notes\n`,
      );
    }),
  ),
);

it.live("asks the chat's own agent, and keeps secrets out of both directions", () =>
  run(
    Effect.gen(function* () {
      const key = `sk-${"a1B2".repeat(6)}`;
      const { skills, asked, project, home } = yield* setup({
        items: [
          {
            type: "user_message",
            text: `Publish it. DEPLOY_TOKEN=hunter2hunter2 for ann@acme.test`,
          },
          {
            type: "command_execution",
            input: `npm publish --key ${key}`,
            exitCode: 1,
            output: "no",
          },
          { type: "assistant_message", text: "Published." },
        ],
        written: {
          name: "Publish the Package!",
          description: "Use when publishing.",
          instructions: `Run it in /tmp with ${key}, then call +49 170 1234567.`,
        },
      });
      yield* skills.save({ projectId: null, skill, replaces: null });
      const draft = yield* skills.draft(threadId);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({
        cwd: project,
        modelSelection: { instanceId: "claudeAgent" },
        savedSkills: `release-notes: ${skill.description}`,
      });
      const { conversation } = asked[0]!;
      expect(conversation).toContain("COMMAND (failed): npm publish --key [redacted]");
      expect(conversation).not.toMatch(/hunter2|ann@acme/u);
      expect(draft.name).toBe("publish-the-package");
      expect(draft.instructions).toBe("Run it in /tmp with [redacted], then call [redacted].");
      expect(draft.instructions).not.toContain(home);
      expect(yield* skills.list).toHaveLength(1);
    }),
  ),
);

it.live("says so when a chat holds nothing to repeat", () =>
  run(
    Effect.gen(function* () {
      const empty = yield* setup();
      expect(yield* Effect.flip(empty.skills.draft(threadId))).toMatchObject({
        reason: "nothing-to-save",
      });
      expect(empty.asked).toEqual([]);
      const talk = yield* setup({
        items: [{ type: "assistant_message", text: "Hello." }],
        written: { name: "", description: "", instructions: " " },
      });
      expect(yield* Effect.flip(talk.skills.draft(threadId))).toMatchObject({
        reason: "nothing-to-save",
      });
    }),
  ),
);

it.live("an improvement cannot bring back a skill removed during replay", () =>
  run(
    Effect.gen(function* () {
      const { skills } = yield* setup();
      yield* skills.save({ projectId, skill, replaces: null });
      const changed = { ...skill, instructions: "Use both checks." };
      expect(yield* skills.replaceExisting(projectId, skill, changed)).toBe(true);
      expect(yield* skills.replaceExisting(projectId, skill, changed)).toBe(false);
      yield* skills.remove({ projectId, name: skill.name });
      expect(yield* skills.replaceExisting(projectId, changed, skill)).toBe(false);
      expect(yield* skills.list).toEqual([]);
    }),
  ),
);

it.live("cancels a replacement before committing the staged skill file", () =>
  run(
    Effect.gen(function* () {
      const { skills } = yield* setup();
      yield* skills.save({ projectId, skill, replaces: null });
      const changed = { ...skill, instructions: "Use both checks." };
      expect(yield* skills.replaceExisting(projectId, skill, changed, () => false)).toBe(
        "canceled",
      );
      expect(yield* skills.list).toEqual([{ projectId, ...skill }]);
    }),
  ),
);

it.live(
  "replays a saved skill in fresh work directories and recovers its undo after a restart",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { skills, stateDir } = yield* setup();
        yield* skills.save({ projectId, skill, replaces: null });
        const [folder] = yield* savedSkillFolders(stateDir, projectId);
        const file = path.join(folder!, "skills", skill.name, "SKILL.md");
        const original = (yield* fs.readFileString(file)).replaceAll("\n", "\r\n") + "\r\n";
        yield* fs.writeFileString(file, original);
        const directories = new Set<string>();
        const runner = yield* ProcessRunner.ProcessRunner;
        const evaluator = {
          readiness: () =>
            Effect.succeed({ idle: true, billing: "subscription" as const, usedPercent: [25] }),
          evidence: () =>
            Effect.succeed([
              { id: "failed-test", kind: "failed-check" as const, detail: "release notes" },
            ]),
          cases: () =>
            Effect.succeed(
              Array.from({ length: 12 }, (_, index) => ({
                id: String(index),
                hidden: index >= 8,
                source: "past" as const,
              })),
            ),
          prepareTrial: () => Effect.succeed(true),
          propose: ({
            visibleCases,
          }: {
            readonly visibleCases: ReadonlyArray<{ readonly id: string }>;
          }) =>
            Effect.sync(() => {
              expect(visibleCases.map(({ id }) => id)).toEqual([
                "0",
                "1",
                "2",
                "3",
                "4",
                "5",
                "6",
                "7",
              ]);
              return {
                instructions: skill.instructions.replace(
                  "Then write.",
                  "Include the version and every fix.",
                ),
                evidenceIds: ["failed-test"],
              };
            }),
          replay: ({
            task,
            skill: version,
          }: {
            readonly task: { readonly id: string };
            readonly skill: typeof skill;
          }) =>
            Effect.scoped(
              Effect.gen(function* () {
                const checkout = yield* fs.makeTempDirectoryScoped();
                directories.add(checkout);
                // The fake agent writes the task's artifact. The judge reads it from outside the checkout.
                const output = path.join(checkout, "notes.txt");
                const versionLine = task.id === "0" ? "v1.0.0" : "v2.0.0";
                const fix = task.id === "0" ? "Fix browser crash" : "Fix dropped messages";
                yield* fs.writeFileString(
                  output,
                  version.instructions.includes("every fix")
                    ? `${versionLine}\n${fix}`
                    : versionLine,
                );
                const judge = (expected: string) =>
                  runner
                    .run({
                      command: process.execPath,
                      args: [
                        "-e",
                        "const assert = require('node:assert/strict'); assert.ok(require('node:fs').readFileSync(process.argv[1], 'utf8').split('\\n').includes(process.argv[2]));",
                        output,
                        expected,
                      ],
                      cwd: stateDir,
                      timeout: "5 seconds",
                    })
                    .pipe(
                      Effect.map(({ code }) =>
                        code === 0
                          ? ("passed" as const)
                          : code === 1
                            ? ("failed" as const)
                            : ("unavailable" as const),
                      ),
                    );
                return {
                  checks: { version: yield* judge(versionLine), fix: yield* judge(fix) },
                };
              }),
            ),
        };
        const loop = yield* makeStoredSkillImprovement(stateDir, skills, evaluator);
        yield* loop.setMode("automatic");
        yield* loop.setTests(true);
        const stateFile = path.join(stateDir, "skill-improvement.json");
        const settings = JSON.parse(yield* fs.readFileString(stateFile));
        yield* fs.writeFileString(stateFile, JSON.stringify({ ...settings, runsPerWeek: 8 }));
        expect(yield* loop.round(projectId, skill.name)).toMatchObject({ status: "waiting" });
        const stored = JSON.parse(yield* fs.readFileString(stateFile));
        yield* fs.writeFileString(stateFile, JSON.stringify({ ...stored, launches: [] }));
        const restarted = yield* makeStoredSkillImprovement(stateDir, skills, evaluator);
        expect(yield* restarted.tryProposal("1")).toMatchObject({
          baseline: 0,
          candidate: 5,
          status: "ready",
        });
        expect(yield* fs.readFileString(file)).toBe(original);
        expect(yield* restarted.keep("1")).toBe(true);
        expect(directories.size).toBe(11);
        expect((yield* skills.list)[0]?.instructions).toContain(
          "Include the version and every fix.",
        );
        expect((yield* restarted.view).mode).toBe("automatic");
        expect(yield* restarted.undo("1")).toBe(true);
        expect(yield* fs.readFileString(file)).toBe(original);
      }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)))),
    ),
);
