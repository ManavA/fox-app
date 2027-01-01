import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PageChangesError } from "@t3tools/contracts/pageChanges";
import * as Net from "@t3tools/shared/Net";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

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
import * as PageChanges from "./PageChanges.ts";

const START = { name: "Web", command: "npm start", previewUrl: "http://localhost:4000/" };

/** Chats that each have the folder of their name. Git answers what the test says. */
const setup = Effect.fnUntraced(function* (options: {
  readonly status: (cwd: string, count: number) => Effect.Effect<string>;
  readonly cleanUp?: Effect.Effect<void>;
  readonly hasCopy?: (chat: ThreadId) => boolean;
}) {
  const events = yield* Queue.unbounded<unknown>();
  const looks = new Map<string, number>();
  const calls: Array<string> = [];
  const layerFiles = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) => ({
      ...fs,
      remove: (...input: Parameters<typeof fs.remove>) =>
        input[0].endsWith(".page-changes") && options.cleanUp !== undefined
          ? options.cleanUp
          : fs.remove(...input),
    })),
  ).pipe(Layer.provide(NodeServices.layer));
  const layer = PageChanges.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ThreadManagement.ThreadManagementService, {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed({
              projectId: ProjectId.make("project"),
              worktreePath: (options.hasCopy?.(threadId) ?? true) ? `/${threadId}` : null,
              latestRunId: RunId.make(`run:${threadId}`),
            }),
          streamReactorEvents: () => Stream.fromQueue(events),
        } as never),
        Layer.succeed(ProjectStore.ProjectStoreV2, {
          get: (projectId: ProjectId) =>
            Effect.succeedSome({
              projectId,
              workspaceRoot: "/",
              scripts: [{ id: "web", ...START }],
            }),
        } as never),
        Layer.succeed(PreviewManager.PreviewManager, {
          list: () =>
            Effect.succeed({
              sessions: [
                { tabId: "tab", navStatus: { _tag: "Success", url: START.previewUrl, title: "" } },
              ],
            }),
        } as never),
        Layer.succeed(ServerBrowser.ServerBrowser, {
          pageSession: () => Effect.succeed({ cookies: [], localStorage: [] }),
          pictureContext: () => Effect.fail(new PageChangesError({ reason: "No browser here" })),
        } as never),
        Layer.succeed(PreviewBrowser.PreviewBrowser, {
          executable: Effect.succeed("browser"),
          installed: Effect.succeedSome("browser"),
        } as never),
        Layer.succeed(GitVcsDriver.GitVcsDriver, {
          execute: ({ operation, cwd, args }: { operation: string; cwd: string; args: string[] }) =>
            Effect.gen(function* () {
              calls.push(operation);
              if (args[0] !== "status") return { stdout: args[1] === "HEAD" ? "commit" : cwd };
              const count = (looks.get(cwd) ?? 0) + 1;
              looks.set(cwd, count);
              return { stdout: yield* options.status(cwd, count) };
            }),
        } as never),
        Layer.succeed(CheckoutCloner.CheckoutCloner, undefined),
        ServerSettings.layerTest(),
        Sqlite.layerMemory,
        layerFiles,
        Net.layer,
      ),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "page-changes-" })),
    Layer.provide(NodeServices.layer),
  );
  const changes = Context.get(yield* Layer.build(layer), PageChanges.PageChanges);
  const run = (chat: string, status: "preparing" | "starting" | "running" | "completed") =>
    Queue.offer(events, {
      type: "run.updated",
      threadId: ThreadId.make(chat),
      payload: { id: RunId.make(`run:${chat}`), threadId: ThreadId.make(chat), status },
    });
  return { changes, run, calls };
});

it.live("reads the start of each run by itself, and a short run waits for its own", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const secondRead = yield* Deferred.make<void>();
    const { changes, run } = yield* setup({
      status: (cwd, count) => {
        if (cwd === "/second") return Effect.as(Deferred.succeed(secondRead, undefined), "");
        return count === 1
          ? Effect.as(Deferred.await(release), "")
          : Effect.succeed("?? page.tsx\0");
      },
    });
    const compared = yield* changes.watch(ThreadId.make("first")).pipe(
      Stream.filter(({ runs }) => runs.length > 0),
      Stream.runHead,
      Effect.forkChild,
    );
    yield* run("first", "running");
    yield* run("first", "completed");
    yield* run("second", "running");
    yield* Deferred.await(secondRead).pipe(Effect.timeout("2 seconds"));
    yield* Deferred.succeed(release, undefined);
    const snapshot = Option.getOrThrow(
      yield* Fiber.join(compared).pipe(Effect.timeout("5 seconds")),
    );
    assert.equal(snapshot.runs[0]?.runId, "run:first");
  }).pipe(Effect.scoped),
);

it.live("starts while old checkouts are still being removed, and makes no new one before", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const { changes, calls } = yield* setup({
      status: () => Effect.succeed(""),
      cleanUp: Deferred.await(release),
    }).pipe(Effect.timeout("5 seconds"));
    const comparing = yield* changes
      .compare({ threadId: ThreadId.make("chat"), allowCommand: START.command })
      .pipe(Effect.exit, Effect.forkChild);
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- shows that nothing happens meanwhile
    yield* Effect.sleep("200 millis");
    assert.include(calls, "pageChanges.status");
    assert.notInclude(calls, "pageChanges.checkout");
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(comparing).pipe(Effect.timeout("5 seconds"));
    assert.include(calls, "pageChanges.checkout");
  }).pipe(Effect.scoped),
);

it.live("does not take the project folder for the start of a chat whose copy is still made", () =>
  Effect.gen(function* () {
    let isCopied = false;
    const read = yield* Queue.unbounded<string>();
    const { run } = yield* setup({
      hasCopy: (chat) => isCopied || chat === "other",
      status: (cwd) => Effect.as(Queue.offer(read, cwd), ""),
    });
    yield* run("copied", "preparing");
    // Another chat's start shows that the first event was handled.
    yield* run("other", "running");
    const first = yield* Queue.take(read);
    isCopied = true;
    yield* run("copied", "starting");
    assert.deepEqual([first, yield* Queue.take(read)], ["/other", "/copied"]);
  }).pipe(Effect.scoped),
);
