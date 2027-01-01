import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PageChangesRun, PageViewChange } from "@t3tools/contracts/pageChanges";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { makePageChangesStore, MAX_STORED_BYTES } from "./PageChangesStore.ts";

const layer = Layer.merge(
  Sqlite.layerMemory,
  ServerConfig.layerTest(process.cwd(), { prefix: "page-changes-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

const threadId = ThreadId.make("thread-1");
const run = (index: number, attachmentId: string, sizeBytes = 4): PageChangesRun => {
  const view: PageViewChange = {
    id: "home",
    path: "/",
    url: "http://localhost:4000/",
    title: "Home",
    width: 390,
    scheme: "light",
    state: "changed",
    before: null,
    after: { attachmentId, width: 780, height: 1600, sizeBytes },
    areas: [],
    moving: [],
    reason: null,
  };
  return {
    runId: RunId.make(`run-${index}`),
    threadId,
    baseCommit: null,
    views: [view],
    changedPages: 1,
    reason: null,
    comparedAt: `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
    durationMs: 10,
    sizeBytes,
  };
};

it.effect("removes the oldest pictures of a chat and all of them with the chat", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = yield* makePageChangesStore;
    const ids: string[] = [];
    for (let index = 0; index < 21; index += 1) {
      const id = (yield* store.savePicture(threadId, Buffer.from("data")))!;
      ids.push(id);
      yield* store.save(run(index, id));
    }
    const runs = yield* store.list(threadId);
    assert.lengthOf(runs, 20);
    assert.equal(runs[0]?.runId, "run-20");
    assert.isFalse(yield* fs.exists(store.picturePath(ids[0]!)));
    assert.isTrue(yield* fs.exists(store.picturePath(ids[1]!)));

    yield* store.removeThread(threadId);
    assert.deepEqual(yield* store.list(threadId), []);
    assert.isFalse(yield* fs.exists(store.picturePath(ids[20]!)));
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps all pictures together under the limit of this computer", () =>
  Effect.gen(function* () {
    const store = yield* makePageChangesStore;
    yield* store.save(run(1, "first", MAX_STORED_BYTES * 0.6));
    yield* store.save(run(2, "second", MAX_STORED_BYTES * 0.6));
    assert.deepEqual(
      (yield* store.list(threadId)).map(({ runId }) => runId),
      [RunId.make("run-2")],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("allows a start command until it changes", () =>
  Effect.gen(function* () {
    const store = yield* makePageChangesStore;
    const project = ProjectId.make("project-1");
    assert.isFalse(yield* store.isAllowed(project, "npm start"));
    yield* store.allow(project, "npm start");
    assert.isTrue(yield* store.isAllowed(project, "npm start"));
    assert.isFalse(yield* store.isAllowed(project, "npm start --host"));
    yield* store.allow(project, "npm run dev");
    assert.isFalse(yield* store.isAllowed(project, "npm start"));
  }).pipe(Effect.provide(layer)),
);
