// oxlint-disable effecttsgo/node-builtin-import -- a real repository on the real disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorktreeCopyFiles from "./WorktreeCopyFiles.ts";
import * as WorktreeSetupTracker from "./WorktreeSetupTracker.ts";

const layerTest = WorktreeCopyFiles.layer.pipe(
  Layer.provideMerge(WorktreeSetupTracker.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "copy-files-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const failedStart = Effect.fn(function* (name: string, projectRoot: string, copy: string | null) {
  const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const copies = yield* WorktreeCopyFiles.WorktreeCopyFiles;
  const threadId = ThreadId.make(name);
  yield* tracker.begin({
    threadId,
    branch: null,
    baseRef: null,
    stages: ["setup-script"],
    fiber: null,
    projectRoot,
  });
  yield* tracker.update(threadId, (snapshot) => ({ ...snapshot, worktreePath: copy }));
  yield* copies.offer(threadId);
  yield* tracker.finish(threadId, "failed", "exited with 1");
  return threadId;
});

it.layer(layerTest)("ignored files after a failed start", (it) => {
  it.effect("are offered once, listed by the project and brought along", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const copies = yield* WorktreeCopyFiles.WorktreeCopyFiles;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "offer-" }));
      const cwd = NodePath.join(root, "project");
      const copy = NodePath.join(root, "copy");
      const write = (file: string) => {
        NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(cwd, file), file);
      };
      NodeFS.mkdirSync(copy, { recursive: true });
      NodeFS.mkdirSync(cwd);
      yield* driver.execute({ operation: "test", cwd, args: ["init"] });
      NodeFS.writeFileSync(
        NodePath.join(cwd, ".gitignore"),
        ".env\n*.log\nconfig/local.json\nnode_modules/\ndist/\ndeep/\n.DS_Store\n",
      );
      for (const file of [
        ".env",
        "server.log",
        ".DS_Store",
        "config/local.json",
        "config/shared.json",
        "node_modules/a/.env",
        "dist/out.js",
        "deep/er/.env",
      ])
        write(file);

      const first = yield* failedStart("first", cwd, copy);
      const offer = (yield* tracker.get(first))?.copyOffer;
      expect(offer).toEqual([
        { path: ".env", bytes: 4 },
        { path: "config/local.json", bytes: 17 },
      ]);
      // The question outlives the short time a finished start stays.
      yield* TestClock.adjust("10 minutes");
      expect((yield* tracker.get(first))?.copyOffer).toEqual(offer);

      const refused = yield* copies
        .answer({ threadId: first, files: ["server.log"], folders: [] })
        .pipe(Effect.flip);
      expect(refused.reason).toBe("gone");
      expect(NodeFS.existsSync(NodePath.join(cwd, ".worktreeinclude"))).toBe(false);

      expect(yield* copies.answer({ threadId: first, files: [".env"], folders: [] })).toEqual({
        copied: 1,
      });
      expect(NodeFS.readFileSync(NodePath.join(cwd, ".worktreeinclude"), "utf8")).toBe("/.env\n");
      expect(NodeFS.readFileSync(NodePath.join(copy, ".env"), "utf8")).toBe(".env");
      expect(yield* tracker.get(first)).toMatchObject({ copiedFiles: 1, leftOutFiles: [] });
      expect((yield* tracker.get(first))?.copyOffer).toBeUndefined();

      const second = yield* failedStart("second", cwd, null);
      expect((yield* tracker.get(second))?.copyOffer).toBeUndefined();
    }),
  );

  it.effect("are not offered again after a no", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const copies = yield* WorktreeCopyFiles.WorktreeCopyFiles;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "offer-no-" });
      yield* driver.execute({ operation: "test", cwd, args: ["init"] });
      NodeFS.writeFileSync(NodePath.join(cwd, ".gitignore"), ".env\n");
      NodeFS.writeFileSync(NodePath.join(cwd, ".env"), "A=1");
      const first = yield* failedStart("no-1", cwd, null);
      expect((yield* tracker.get(first))?.copyOffer).toHaveLength(1);
      yield* copies.answer({ threadId: first, files: [], folders: [] });
      const second = yield* failedStart("no-2", cwd, null);
      expect((yield* tracker.get(second))?.copyOffer).toBeUndefined();
      expect(NodeFS.readdirSync(cwd).toSorted()).toEqual([".env", ".git", ".gitignore"]);
    }),
  );
});
