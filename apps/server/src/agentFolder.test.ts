import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { agentFolder } from "./agentFolder.ts";

it.effect("starts no shared agent server in the home folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const project = path.join(home, "garden"),
      stateDir = path.join(home, ".fox", "userdata");
    yield* fs.makeDirectory(project);
    yield* fs.symlink(home, path.join(project, "link"));
    const at = (cwd: string) =>
      agentFolder({ cwd, stateDir }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
    for (const cwd of [home, path.join(project, "link")]) {
      const folder = yield* at(cwd);
      assert.equal(folder, path.join(stateDir, "agent-folder"));
      assert.deepEqual(yield* fs.readDirectory(folder), []);
    }
    assert.equal(yield* at(project), project);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
