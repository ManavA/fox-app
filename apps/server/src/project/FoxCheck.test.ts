import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as FoxCheck from "./FoxCheck.ts";
import * as FoxWorkspace from "./FoxWorkspace.ts";
import { exited, layerFoxWorkspace, projectId, statusJson } from "./FoxWorkspace.testkit.ts";

const row = (path: string) => ({
  path,
  line: 12,
  caller: "dispatch",
  handle: "c:6",
  targets: ["send", "cancel"],
  certainty: "certain",
});
const report = (untouched: ReadonlyArray<object>) =>
  JSON.stringify({
    version: 1,
    changed: [{ name: "send", path: "src/send.ts", line: 8 }],
    certain_callers: 3,
    untouched,
    guessed: [],
    coverage: { complete: true, notes: [] },
    stale: false,
  });

it.effect("lists untouched callers of a project inside a larger repository", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* fs.writeFileString(path.join(workspace, "send.ts"), "send()");
    // The kit's threads all belong elsewhere, so the check runs for the project itself.
    const check = (output: ReturnType<typeof exited>) =>
      Effect.gen(function* () {
        const real = yield* FoxWorkspace.FoxWorkspace;
        const projectOnly = Layer.succeed(FoxWorkspace.FoxWorkspace, {
          ...real,
          resolve: ({ projectId: id }) => real.resolve({ projectId: id }),
        });
        return yield* Effect.flatMap(FoxCheck.FoxCheck, (fox) =>
          fox.query({ projectId, threadId: ThreadId.make("thread") }),
        ).pipe(Effect.provide(FoxCheck.layer.pipe(Layer.provide(projectOnly))));
      }).pipe(
        Effect.provide(
          layerFoxWorkspace(workspace, ({ command, args }) =>
            Effect.succeed(
              command === "git"
                ? exited("apps/mail/\n")
                : args[0] === "status"
                  ? exited(statusJson(null))
                  : output,
            ),
          ),
        ),
      );

    expect(
      yield* check(exited(report([row("apps/mail/send.ts"), row("apps/web/send.ts")]), 3)),
    ).toEqual({
      status: "misses",
      callers: [{ path: "send.ts", line: 12, caller: "dispatch", target: "send, cancel" }],
      omitted: 1,
    });
    expect((yield* check(exited(report([])))).status).toBe("clean");
    expect((yield* check(exited("", 1, "fox: broken"))).status).toBe("error");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
