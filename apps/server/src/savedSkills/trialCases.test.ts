// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest evaluates skip conditions before test effects run.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EventId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  makeCheckpoint,
  makeCheckpointScope,
} from "../../testkit/CheckpointFixtures.ts";
import {
  makeRun,
  makeThread,
  makeTurnItem,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import { countTrialCases } from "./countTrialCases.ts";
import { makeImprovementWorktrees } from "./improvementWorktree.ts";
import { makeTrialCases, readChatCases } from "./trialCases.ts";
import { problem } from "./trialProblem.ts";
import { makeTrialTools } from "./trialTools.ts";

const run = { timedOut: false, seconds: 1, steps: [] };

const { error } = NodeChildProcess.spawnSync("bwrap", ["--version"]);
const noBubblewrap = error !== undefined;
const NOW = DateTime.makeUnsafe("2026-09-20T00:00:00.000Z");
const at = "2026-09-20T00:00:00.000Z";
const projectId = ProjectId.make("project");

const layer = Layer.mergeAll(ProjectionStore.layer, ProjectStore.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeCrypto.layerDigest),
  Layer.provideMerge(ProcessRunner.layer),
  Layer.provideMerge(NodeServices.layer),
);

type Files = Readonly<Record<string, string>>;
interface Turn {
  readonly message: string;
  readonly by?: "user" | "agent";
  readonly files?: Files;
  readonly exitCode?: number;
}

const failing = "export const result = 0;\n";
const working = "export const result = 7;\n";
const test = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { result } from './feature.mjs';",
  "test('reports the value', () => assert.equal(result, 7));",
].join("\n");

/** A project with real checkpoints, and chats that Fox recorded in it. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const root = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap(fs.realPath));
  const git = Effect.fnUntraced(function* (...args: string[]) {
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
    const quiet = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
    const { code, stderr } = yield* runner.run({
      command: "git",
      cwd: root,
      args: [...identity, ...quiet, ...args],
    });
    expect(code, stderr).toBe(0);
  });
  const save = Effect.fnUntraced(function* (files: Files, ref: string) {
    for (const [file, contents] of Object.entries(files)) {
      yield* fs.writeFileString(path.join(root, file), contents);
    }
    yield* git("add", "-A");
    yield* git("commit", "-q", "--allow-empty", "-m", "Save");
    yield* git("update-ref", ref, "HEAD");
  });
  yield* git("init", "-q");
  yield* save(
    {
      "feature.mjs": failing,
      ".env": "KEY=project-key",
      "package.json": JSON.stringify({
        name: "app",
        version: "1.0.0",
        scripts: { test: "node --test" },
      }),
    },
    "refs/t3/begin",
  );
  yield* projects.apply({
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: at,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    sequence: 1,
    eventId: EventId.make("project-created"),
    type: "project.created",
    payload: {
      projectId,
      title: "App",
      workspaceRoot: root,
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });

  const chat = Effect.fnUntraced(function* (
    name: string,
    turns: readonly Turn[],
    overrides: Partial<ReturnType<typeof makeThread>> = {},
  ) {
    const threadId = ThreadId.make(name);
    const scopeId = CheckpointScopeId.make(`scope-${name}`);
    yield* store.apply(
      threadCreatedEvent(name, makeThread(threadId, NOW, { projectId, ...overrides })),
    );
    yield* store.apply(
      checkpointScopeCreatedEvent(
        `${name}-scope`,
        makeCheckpointScope(threadId, scopeId, NOW, { cwd: root }),
      ),
    );
    yield* git("reset", "-q", "--hard", "refs/t3/begin");
    const checkpoint = Effect.fnUntraced(function* (ordinal: number, files: Files) {
      const ref = CheckpointRef.make(`refs/t3/${name}/${ordinal}`);
      yield* save(files, ref);
      yield* store.apply(
        checkpointCapturedEvent(
          `${name}-saved-${ordinal}`,
          makeCheckpoint(threadId, scopeId, ordinal, NOW, { ref }),
        ),
      );
    });
    // The same start gives every chat the same files.
    yield* checkpoint(0, {});
    for (const [index, { message, files, exitCode, by = "user" }] of turns.entries()) {
      const ordinal = index + 1;
      const run = makeRun(threadId, RunId.make(`${name}-run-${ordinal}`), NOW, {
        ordinal,
        checkpointId: CheckpointId.make(`checkpoint:${scopeId}:${ordinal}`),
      });
      yield* store.apply(runEvent(`${name}-run-${ordinal}`, "run.created", run));
      const base = { runId: run.id, createdBy: by, creationSource: "web" } as const;
      yield* store.apply(
        turnItemUpdatedEvent(
          `${name}-message-${ordinal}`,
          makeTurnItem(threadId, TurnItemId.make(`${name}-message-${ordinal}`), NOW, {
            ...base,
            type: "user_message",
            messageId: run.userMessageId,
            inputIntent: "turn_start",
            text: message,
            attachments: [],
            ordinal: ordinal * 10,
          }),
        ),
      );
      if (exitCode !== undefined) {
        yield* store.apply(
          turnItemUpdatedEvent(
            `${name}-check-${ordinal}`,
            makeTurnItem(threadId, TurnItemId.make(`${name}-check-${ordinal}`), NOW, {
              runId: run.id,
              type: "command_execution",
              input: "npm test",
              cwd: root,
              exitCode,
              ordinal: ordinal * 10 + 1,
            }),
          ),
        );
      }
      yield* checkpoint(ordinal, files ?? {});
    }
  });
  return { fs, path, root, store, chat };
});

const fixedLater: readonly Turn[] = [
  {
    message: "Make the feature report seven",
    files: { "feature.mjs": "export const result = 1;\n" },
    exitCode: 1,
  },
  {
    message: "Now fix the other one",
    files: { "feature.mjs": working, "feature.test.mjs": test },
    exitCode: 0,
  },
];

it.live.skipIf(noBubblewrap)("counts only past tasks that tell good work from none", () =>
  Effect.gen(function* () {
    const { chat, root, fs, path } = yield* makeProject;
    yield* chat("failed", fixedLater);
    yield* chat("again", [
      { ...fixedLater[0]!, message: "Make the feature report seven!" },
      fixedLater[1]!,
    ]);
    yield* chat("worked", [
      {
        message: "Report seven from this module",
        files: { "feature.mjs": working, "feature.test.mjs": test },
        exitCode: 0,
      },
    ]);
    yield* chat("secret", [
      { ...fixedLater[0]!, message: "Use password=hunter2-hunter2 to report seven" },
      fixedLater[1]!,
    ]);
    yield* chat("unchecked", [{ message: "Say hello" }]);
    yield* chat("red", [fixedLater[0]!]);
    yield* chat("weak", [
      {
        message: "Add a test that proves nothing",
        files: { "feature.mjs": working, "feature.test.mjs": "import 'node:test';" },
        exitCode: 0,
      },
    ]);
    yield* chat("unstable", [
      {
        message: "Report seven at the first try",
        files: {
          "feature.mjs": working,
          "feature.test.mjs": `${test}\nimport { existsSync, writeFileSync } from 'node:fs';\ntest('once', () => { assert.ok(!existsSync('seen')); writeFileSync('seen', ''); });`,
        },
        exitCode: 0,
      },
    ]);

    expect(yield* countTrialCases(root)).toEqual([
      {
        project: "App",
        chats: 8,
        failed: 1,
        worked: 1,
        gaps: {
          duplicate: 1,
          personal: 1,
          "no-check": 1,
          "never-passed": 1,
          "not-reproduced": 2,
        },
      },
    ]);
    expect(yield* fs.exists(path.join(root, "seen"))).toBe(false);
    expect(yield* countTrialCases("/elsewhere")).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.skipIf(noBubblewrap)(
  "uses a chat that an agent started, and leaves out helpers and forks",
  () =>
    Effect.gen(function* () {
      const { chat, root } = yield* makeProject;
      const parentThreadId = ThreadId.make("started");
      const child = { parentThreadId, rootThreadId: parentThreadId };
      yield* chat("started", [{ ...fixedLater[0]!, by: "agent" }, fixedLater[1]!]);
      yield* chat("helper", fixedLater, {
        lineage: { ...child, relationshipToParent: "subagent" },
      });
      yield* chat("aside", fixedLater, {
        lineage: { ...child, relationshipToParent: "fork", sideChat: true },
      });
      yield* chat("fork", fixedLater, { lineage: { ...child, relationshipToParent: "fork" } });
      yield* chat("imported", []);
      expect(yield* countTrialCases(root)).toEqual([
        {
          project: "App",
          chats: 3,
          failed: 1,
          worked: 0,
          gaps: { continued: 1, "no-run": 1 },
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.skipIf(noBubblewrap)("judges only the agent's source changes, in a second checkout", () =>
  Effect.gen(function* () {
    const { chat, root, fs, path, store } = yield* makeProject;
    yield* chat("failed", fixedLater);
    const platform = yield* HostProcess.Platform;
    if (platform !== "linux" && platform !== "darwin") return;
    const state = yield* fs.makeTempDirectoryScoped();
    const cases = yield* makeTrialCases(
      platform,
      yield* makeImprovementWorktrees(state),
      yield* makeTrialTools(platform),
    );
    const [found] = yield* readChatCases(store, projectId, root);
    if (typeof found !== "object") return expect.fail(`No case: ${found}`);
    expect(found).toMatchObject({ kind: "failed", prompt: "Make the feature report seven" });
    const task = yield* cases.prove(found);
    if (typeof task !== "object") return expect.fail(`Not proved: ${task}`);
    const play = (files: Files) =>
      cases.play(task, (cwd) =>
        Effect.gen(function* () {
          expect((yield* fs.readDirectory(cwd)).toSorted()).toEqual([
            ".git",
            "feature.mjs",
            "package.json",
          ]);
          for (const [file, contents] of Object.entries(files)) {
            yield* fs.writeFileString(path.join(cwd, file), contents);
          }
          return { ...run, timedOut: true };
        }),
      );

    expect(yield* play({ "feature.mjs": working })).toMatchObject({ outcome: "passed" });
    expect(yield* play({})).toMatchObject({ outcome: "failed" });
    expect(
      yield* play({
        "feature.test.mjs": "import { test } from 'node:test'; test('nothing', () => {});",
        "package.json": JSON.stringify({
          name: "app",
          version: "1.0.0",
          scripts: { test: "true" },
        }),
      }),
    ).toMatchObject({ outcome: "failed" });
    expect(
      yield* cases.play(task, () => Effect.fail(problem("agent-failed", "Lost connection"))),
    ).toMatchObject({ outcome: "unavailable", reason: "agent-failed", detail: "Lost connection" });
    expect(yield* fs.readDirectory(path.join(state, "skill-trials"))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
