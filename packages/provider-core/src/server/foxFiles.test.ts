import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { mustOnlyRead } from "./foxFiles.ts";

it.layer(NodeServices.layer)("an agent whose sandbox cannot leave out a folder", (it) => {
  it.effect("may only read where Fox keeps its own files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fox-files-" }));
      const base = `${home}/.fox`;
      yield* fs.makeDirectory(`${base}/worktrees/repo/one`, { recursive: true });
      yield* fs.makeDirectory(`${home}/project`);
      const policy = { runtimeMode: "auto", interactionMode: "default" } as const;
      const onlyReads = (cwd: string, more: object = {}) =>
        mustOnlyRead(base, { ...policy, cwd, ...more });
      assert.isTrue(yield* onlyReads(home));
      assert.isTrue(yield* onlyReads(home, { runtimeMode: "approval-required" }));
      assert.isTrue(yield* onlyReads(base));
      const workspace = { folders: [], extraRoots: [home] };
      assert.isTrue(yield* onlyReads(`${home}/project`, { workspace }));
      assert.isFalse(yield* onlyReads(`${home}/project`));
      assert.isFalse(yield* onlyReads(`${base}/worktrees/repo/one`));
      assert.isFalse(yield* onlyReads(home, { runtimeMode: "full-access" }));
    }).pipe(Effect.scoped),
  );
});
