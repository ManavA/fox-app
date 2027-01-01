import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeCommanderMachine } from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import { ServerConfig } from "../config.ts";
import { makePlanGit } from "./planGit.ts";

it.live("a project gets its clean copy while another one of the run removes its own", () =>
  Effect.gen(function* () {
    const names = ["shop", "billing", "reports", "desk"];
    const machine = yield* makeCommanderMachine({
      library: { "a.txt": "a" },
      apps: Object.fromEntries(names.map((name) => [name, { "a.txt": name }])),
    });
    yield* Effect.gen(function* () {
      const git = yield* makePlanGit;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig;
      const copyAgainAndAgain = Effect.fnUntraced(function* (name: string) {
        const folder = machine.folders.get(name)!;
        const commit = gitIn(folder, "rev-parse", "HEAD").trim();
        for (let round = 0; round < 25; round++) {
          const text = yield* git.inCleanCopy(folder, commit, `run/${name}`, (cwd) =>
            fs.readFileString(path.join(cwd, "a.txt")),
          );
          assert.strictEqual(text, name);
        }
      });
      yield* Effect.forEach(names, copyAgainAndAgain, { concurrency: "unbounded" });
      assert.deepStrictEqual(yield* fs.readDirectory(path.join(stateDir, "plan-checks")), []);
    }).pipe(Effect.provide(machine.server(false)));
  }).pipe(Effect.scoped),
);
