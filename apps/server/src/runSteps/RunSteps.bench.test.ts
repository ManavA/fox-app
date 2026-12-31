// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console-in-effect, t3code/no-wall-clock-in-tests -- an env-gated benchmark of real repositories, which prints its times
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  conflictingMerge,
  gitIn,
  layerRunSteps,
  personsGitState,
  startRun,
  temporaryFolder,
} from "../../testkit/RunStepFixtures.ts";
import * as RunSteps from "./RunSteps.ts";

const FILES = Number(process.env.RUN_STEPS_BENCH_FILES ?? 0);

const objectBytes = (cwd: string) =>
  gitIn(cwd, "count-objects", "-v")
    .split("\n")
    .filter((line) => /^size(?:-pack)?:/.test(line))
    .reduce((total, line) => total + Number(line.split(": ")[1]) * 1024, 0);

/** RUN_STEPS_BENCH_FILES=40000 measures a snapshot after each of 20 steps. */
// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- a benchmark, and writing 40,000 files takes minutes on a busy computer
it.live.skipIf(FILES === 0)(
  "snapshot time and storage in a large, busy repository",
  () =>
    Effect.gen(function* () {
      const cwd = yield* temporaryFolder;
      const library = yield* temporaryFolder;
      for (const repository of [library, cwd]) {
        gitIn(repository, "init", "-q", "-b", "main");
        gitIn(repository, "config", "gc.auto", "0");
        gitIn(repository, "config", "user.name", "Test");
        gitIn(repository, "config", "user.email", "test@example.com");
      }
      NodeFS.writeFileSync(NodePath.join(library, "lib.txt"), "lib\n");
      gitIn(library, "add", ".");
      gitIn(library, "commit", "-qm", "library");
      for (let index = 0; index < FILES; index += 1) {
        const folder = NodePath.join(cwd, `d${index % 400}`);
        if (index < 400) NodeFS.mkdirSync(folder);
        NodeFS.writeFileSync(
          NodePath.join(folder, `f${index}.ts`),
          `export const value${index} = ${index};\n`.repeat(20),
        );
      }
      gitIn(cwd, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "library");
      gitIn(cwd, "add", ".");
      gitIn(cwd, "commit", "-qm", "many files");
      const shared = NodePath.join(cwd, "d0/f0.ts");
      NodeFS.writeFileSync(shared, "stashed\n");
      gitIn(cwd, "stash");
      gitIn(cwd, "checkout", "-qb", "other");
      NodeFS.writeFileSync(shared, "theirs\n");
      gitIn(cwd, "commit", "-qam", "theirs");
      gitIn(cwd, "checkout", "-q", "main");
      NodeFS.writeFileSync(shared, "ours\n");
      gitIn(cwd, "commit", "-qam", "ours");
      conflictingMerge(cwd, "other");
      NodeFS.writeFileSync(NodePath.join(cwd, "d1/f1.ts"), "dirty\n");
      NodeFS.writeFileSync(NodePath.join(cwd, "d2/f2.ts"), "staged\n");
      gitIn(cwd, "add", "d2/f2.ts");
      for (let index = 0; index < 200; index += 1)
        NodeFS.writeFileSync(NodePath.join(cwd, `untracked-${index}.txt`), `${index}\n`);
      const large = Buffer.alloc(40 * 1024 * 1024);
      for (let index = 0; index < large.length; index += 4)
        large.writeUInt32LE((Math.imul(index, 2_654_435_761) ^ (index << 7)) >>> 0, index);
      NodeFS.writeFileSync(NodePath.join(cwd, "large.bin"), large);

      const before = personsGitState(cwd);
      const began = performance.now();
      const chat = yield* startRun("bench", cwd);
      const baseline = performance.now() - began;
      const stored = objectBytes(cwd);
      const times: Array<number> = [];
      for (let index = 1; index <= 20; index += 1) {
        NodeFS.writeFileSync(NodePath.join(cwd, "work.txt"), `${index}\n`);
        const from = performance.now();
        yield* chat.step(`echo ${index} > work.txt`);
        times.push(performance.now() - from);
      }
      const grown = objectBytes(cwd) - stored;
      NodeFS.rmSync(NodePath.join(cwd, "work.txt"));
      yield* chat.step("rm work.txt");
      yield* chat.end("completed");
      assert.deepEqual(personsGitState(cwd), before);
      const list = yield* (yield* RunSteps.RunSteps).list(chat);
      const sorted = times.toSorted((left, right) => left - right);
      console.log(
        JSON.stringify({
          files: FILES,
          load: NodeOS.loadavg()[0],
          startAttempts: chat.attempts,
          turnStartMs: Math.round(baseline),
          firstStepMs: Math.round(times[0]!),
          medianStepMs: Math.round(sorted[10]!),
          slowestStepMs: Math.round(sorted.at(-1)!),
          bytesPerStep: Math.round(grown / 20),
          saved: list.steps.filter((step) => step.files === "saved").length,
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps({ budget: "30 seconds" }))),
  900_000,
);
