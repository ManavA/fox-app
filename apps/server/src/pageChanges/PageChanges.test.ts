import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Net from "@t3tools/shared/Net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { gitIn } from "../../testkit/RunStepFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckoutCloner from "../vcs/CheckoutCloner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as PageChanges from "./PageChanges.ts";

const projectId = ProjectId.make("project");
const chat = ThreadId.make("chat");
const other = ThreadId.make("other");

/** A page that never opens: which files the earlier version had is what the start command notes. */
const closedPage = {
  on: () => undefined,
  clock: { install: async () => undefined, pauseAt: async () => undefined },
  setViewportSize: async () => undefined,
  emulateMedia: async () => undefined,
  goto: () => Promise.reject(new Error("closed")),
};

const setUp = Effect.fnUntraced(function* (
  hold: {
    /** Before a chat's open pages are known, which its first look at the files waits for. */
    readonly pages?: (threadId: string) => Effect.Effect<void>;
    readonly cleaning?: Effect.Effect<void>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const cwd = path.join(root, "project");
  const noted = path.join(root, "noted.txt");
  yield* fs.makeDirectory(cwd);
  const write = (text: string) => fs.writeFileString(path.join(cwd, "index.html"), `${text}\n`);
  yield* fs.writeFileString(
    path.join(cwd, "server.cjs"),
    `require("node:http").createServer((_, res) => res.end("ok")).listen(process.env.PORT, "127.0.0.1");\n`,
  );
  yield* write("committed");
  gitIn(cwd, "init", "-q", "-b", "main");
  gitIn(cwd, "add", ".");
  gitIn(cwd, "commit", "-qm", "first");
  const command = `cat index.html >> '${noted}' && node server.cjs`;
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const begun = yield* Queue.unbounded<string>();
  const layer = PageChanges.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Two chats and their run events are the input.
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed({ id, projectId, worktreePath: null, latestRunId: "run" } as never),
          streamReactorEvents: () => Stream.fromQueue(events),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- One project row is the input.
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: () =>
            Effect.succeedSome({
              projectId,
              workspaceRoot: cwd,
              scripts: [
                {
                  id: "start",
                  name: "Start",
                  command,
                  icon: "play",
                  runOnWorktreeCreate: false,
                  previewUrl: "http://localhost:4000",
                },
              ],
            } as never),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The person's open page is the input.
        Layer.mock(PreviewManager.PreviewManager)({
          list: ({ threadId }) =>
            (hold.pages?.(threadId) ?? Effect.void).pipe(
              Effect.as({
                sessions: [
                  {
                    tabId: "tab",
                    threadId,
                    navStatus: { _tag: "Success", url: "http://localhost:4000/", title: "" },
                  },
                ],
              } as never),
            ),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- No browser runs; pictures have their own tests.
        Layer.mock(ServerBrowser.ServerBrowser)({
          pageSession: () => Effect.succeed(null),
          pictureContext: () =>
            Effect.succeed({
              addInitScript: async () => undefined,
              newPage: async () => closedPage,
            } as never),
        }),
        Layer.succeed(PreviewBrowser.PreviewBrowser, {
          executable: Effect.succeed("browser"),
          // Asked for once a run's first files are known; without one no early picture is taken.
          installed: Queue.offer(begun, "begun").pipe(Effect.as(Option.none())),
        }),
        ServerSettings.layerTest(),
        Sqlite.layerMemory,
        Net.layer,
      ),
    ),
    Layer.provide(
      Layer.effect(
        FileSystem.FileSystem,
        Effect.map(FileSystem.FileSystem, (real) => ({
          ...real,
          remove: (target: string, options?: Parameters<typeof real.remove>[1]) =>
            (target.endsWith(".page-changes") ? (hold.cleaning ?? Effect.void) : Effect.void).pipe(
              Effect.andThen(real.remove(target, options)),
            ),
        })),
      ),
    ),
    Layer.provide(Layer.mergeAll(GitVcsDriver.layer, CheckoutCloner.layer)),
    Layer.provide(VcsProcess.layer),
    Layer.provideMerge(ServerConfig.layerTest(cwd, { prefix: "page-changes-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const start = (threadId: ThreadId) =>
    Queue.offer(events, {
      type: "run.created",
      threadId,
      payload: { id: RunId.make("run"), threadId, status: "running" },
    } as never);
  return {
    layer,
    write,
    start,
    begun: Queue.take(begun),
    noted: fs.readFileString(noted),
    compare: Effect.flatMap(PageChanges.PageChanges, (pages) =>
      pages.compare({ threadId: chat, allowCommand: command }),
    ),
  };
});

it.live("the earlier version has the files that were not committed when the turn began", () =>
  Effect.gen(function* () {
    const { layer, write, start, begun, noted, compare } = yield* setUp();
    yield* Effect.gen(function* () {
      yield* write("from the turn before");
      yield* start(chat);
      yield* begun;
      yield* write("from this turn");
      const run = yield* compare;
      assert.equal(yield* noted, "from the turn before\n");
      assert.isUndefined(run.fromLastCommit);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("says when only the last commit was left to compare with", () =>
  Effect.gen(function* () {
    const { layer, write, noted, compare } = yield* setUp();
    yield* write("from some turn");
    const run = yield* compare.pipe(Effect.provide(layer));
    assert.equal(yield* noted, "committed\n");
    assert.isTrue(run.fromLastCommit);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a slow folder of one chat does not delay another chat, and its own comparison waits", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const { layer, write, start, begun, noted, compare } = yield* setUp({
      pages: (threadId) => (threadId === chat ? Deferred.await(ready) : Effect.void),
    });
    yield* Effect.gen(function* () {
      yield* write("from the turn before");
      yield* start(chat);
      yield* start(other);
      assert.isTrue(Option.isSome(yield* begun.pipe(Effect.timeoutOption("10 seconds"))));
      const comparing = yield* Effect.forkChild(compare, { startImmediately: true });
      yield* Deferred.succeed(ready, undefined);
      assert.isUndefined((yield* Fiber.join(comparing)).fromLastCommit);
      assert.equal(yield* noted, "from the turn before\n");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("old files are removed beside the start, before a new comparison writes there", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cleaned = yield* Deferred.make<void>();
    const { layer, compare } = yield* setUp({ cleaning: Deferred.await(cleaned) });
    const built = yield* Effect.gen(function* () {
      const { worktreesDir } = yield* ServerConfig.ServerConfig;
      const folder = path.join(worktreesDir, ".page-changes");
      yield* fs.makeDirectory(path.join(folder, "before-old"), { recursive: true });
      const comparing = yield* Effect.forkChild(compare, { startImmediately: true });
      assert.isTrue(
        Option.isNone(yield* Fiber.await(comparing).pipe(Effect.timeoutOption("1 second"))),
      );
      assert.deepEqual(yield* fs.readDirectory(folder), ["before-old"]);
      yield* Deferred.succeed(cleaned, undefined);
      assert.isNotNull((yield* Fiber.join(comparing)).baseCommit);
      assert.deepEqual(yield* fs.readDirectory(folder), []);
    }).pipe(Effect.provide(layer), Effect.timeoutOption("20 seconds"));
    assert.isTrue(Option.isSome(built));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
