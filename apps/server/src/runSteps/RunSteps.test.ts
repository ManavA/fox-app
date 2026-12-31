// oxlint-disable effecttsgo/node-builtin-import -- the test plays the agent that changes files on disk
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import type { RunStepsTarget } from "@t3tools/contracts/runSteps";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { describe } from "vite-plus/test";

import {
  conflictingMerge,
  gitIn,
  layerRunSteps,
  personsGitState,
  startRun,
  stepRefs,
  temporaryFolder,
} from "../../testkit/RunStepFixtures.ts";
import * as CheckpointService from "../orchestration-v2/CheckpointService.ts";
import * as RunStepRecorder from "./RunStepRecorder.ts";
import * as RunSteps from "./RunSteps.ts";
import * as StepSearch from "./StepSearch.ts";

const makeRepository = Effect.gen(function* () {
  const cwd = yield* temporaryFolder;
  gitIn(cwd, "init", "-q", "-b", "main");
  gitIn(cwd, "config", "user.name", "Test");
  gitIn(cwd, "config", "user.email", "test@example.com");
  NodeFS.writeFileSync(NodePath.join(cwd, "a.txt"), "one\n");
  NodeFS.writeFileSync(NodePath.join(cwd, "b.txt"), "b\n");
  NodeFS.writeFileSync(NodePath.join(cwd, ".gitignore"), "node_modules/\n");
  gitIn(cwd, "add", ".");
  gitIn(cwd, "commit", "-qm", "first");
  const write = (path: string, contents: string) =>
    NodeFS.writeFileSync(NodePath.join(cwd, path), contents);
  return { cwd, write };
});

describe("steps of a run", () => {
  it.live("saves what each step left, shell commands too, and shows it later", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const steps = yield* RunSteps.RunSteps;
      const chat = yield* startRun("list", cwd);
      write("a.txt", "one\ntwo\n");
      const first = yield* chat.step("echo two >> a.txt");
      const search = yield* chat.step("two", 0, "file_search");
      const same = yield* chat.step("npm test", 1);
      write("new.txt", "new\n");
      NodeFS.rmSync(NodePath.join(cwd, "b.txt"));
      const last = yield* chat.step("git push");

      const list = yield* steps.list(chat);
      assert.isTrue(list.startSaved);
      assert.deepEqual(
        list.steps.map((step) => [step.number, step.kind, step.files, step.failed]),
        [
          [1, "command", "saved", false],
          [2, "search", "same", false],
          [3, "command", "same", true],
          [4, "command", "saved", false],
        ],
      );
      assert.equal(list.steps[3]!.permanent, "pushed");
      assert.equal(list.steps[3]!.changedFiles, 2);

      const diffOf = (itemId: typeof first, since: "step" | "run") =>
        steps.diff({ ...chat, itemId, since });
      assert.include((yield* diffOf(first, "step")).diff, "+two");
      assert.equal((yield* diffOf(search, "step")).diff, "");
      const lastDiff = yield* diffOf(last, "step");
      assert.include(lastDiff.diff, "new.txt");
      assert.notInclude(lastDiff.diff, "+two");
      assert.equal(lastDiff.fromStep, 1);
      assert.include((yield* diffOf(last, "run")).diff, "+two");

      const fileAt = (itemId: typeof first, path: string) => steps.file({ ...chat, itemId, path });
      write("a.txt", "later\n");
      assert.deepEqual(yield* fileAt(same, "a.txt"), { state: "text", contents: "one\ntwo\n" });
      assert.equal((yield* fileAt(first, "new.txt")).state, "missing");
      assert.equal((yield* fileAt(last, "../../etc/passwd")).state, "missing");
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("leaves the person's branch, index, stash and merge as they were", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      write("a.txt", "stashed\n");
      gitIn(cwd, "stash");
      gitIn(cwd, "checkout", "-qb", "other");
      write("a.txt", "theirs\n");
      gitIn(cwd, "commit", "-qam", "theirs");
      gitIn(cwd, "checkout", "-q", "main");
      write("a.txt", "ours\n");
      gitIn(cwd, "commit", "-qam", "ours");
      conflictingMerge(cwd, "other");
      write("staged.txt", "staged\n");
      gitIn(cwd, "add", "staged.txt");
      write("untracked.txt", "untracked\n");
      const before = personsGitState(cwd);
      assert.include(before.status, "UU");
      const chat = yield* startRun("merge", cwd);
      write("loose.txt", "1\n");
      yield* chat.step("one");
      write("loose.txt", "2\n");
      yield* chat.step("two");
      NodeFS.rmSync(NodePath.join(cwd, "loose.txt"));
      yield* chat.step("three");
      yield* chat.end("completed");
      assert.isAbove(stepRefs(cwd).length, 2);
      assert.deepEqual(personsGitState(cwd), before);
      assert.isTrue(NodeFS.existsSync(NodePath.join(cwd, ".git", "MERGE_HEAD")));
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("steps that end while a snapshot is made share the next one", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const recorder = yield* RunStepRecorder.RunStepRecorder;
      const chat = yield* startRun("shared", cwd);
      for (let index = 0; index < 6; index += 1) {
        write("a.txt", `${index}\n`);
        yield* chat.finish(`write ${index}`);
      }
      yield* recorder.settled(chat.threadId);
      const { steps } = yield* (yield* RunSteps.RunSteps).list(chat);
      assert.isAbove(Math.max(...steps.map((step) => step.sharedWith ?? 1)), 1);
      const service = yield* RunSteps.RunSteps;
      const last = yield* service.file({ ...chat, itemId: steps.at(-1)!.itemId, path: "a.txt" });
      assert.equal(last.contents, "5\n");
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("a prompt takes the folder from a snapshot at once, and the step says so", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      for (let index = 0; index < 3_000; index += 1) write(`many-${index}.txt`, `${index}\n`);
      const recorder = yield* RunStepRecorder.RunStepRecorder;
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const chat = yield* startRun("yield", cwd);
      for (let index = 0; index < 3_000; index += 1) write(`many-${index}.txt`, `${index}!\n`);
      yield* chat.finish("sed -i s/$/!/ many-*");
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- lets the real Git process of the snapshot start
      yield* Effect.sleep("20 millis");
      yield* checkpoints.captureBaseline({ scope: chat.scope, ordinalWithinScope: 1 });
      yield* recorder.settled(chat.threadId);
      const { steps } = yield* (yield* RunSteps.RunSteps).list(chat);
      assert.deepInclude(steps[0], { files: "unsaved", unsavedReason: "busy" });
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("a prompt stops the running snapshot also when another chat's waits behind it", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      for (let index = 0; index < 3_000; index += 1) write(`many-${index}.txt`, `${index}\n`);
      const recorder = yield* RunStepRecorder.RunStepRecorder;
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const first = yield* startRun("first", cwd);
      const second = yield* startRun("second", cwd);
      for (let index = 0; index < 3_000; index += 1) write(`many-${index}.txt`, `${index}!\n`);
      yield* first.finish("sed -i s/$/!/ many-*");
      yield* second.finish("npm test");
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- lets the real Git process of the snapshot start
      yield* Effect.sleep("20 millis");
      yield* checkpoints.captureBaseline({ scope: second.scope, ordinalWithinScope: 1 });
      const steps = yield* RunSteps.RunSteps;
      for (const chat of [first, second]) {
        yield* recorder.settled(chat.threadId);
        assert.deepInclude((yield* steps.list(chat)).steps[0], {
          files: "unsaved",
          unsavedReason: "busy",
        });
      }
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("thins a long run, keeps its ends, and drops a run that was taken back", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const chat = yield* startRun("thin", cwd);
      for (let index = 1; index <= 12; index += 1) {
        write("a.txt", `${index}\n`);
        yield* chat.step(`write ${index}`);
      }
      yield* chat.end("completed");
      const { steps, startSaved } = yield* (yield* RunSteps.RunSteps).list(chat);
      const saved = steps.filter((step) => step.files === "saved").map((step) => step.number);
      assert.isTrue(startSaved);
      assert.isAtMost(saved.length, 5);
      assert.includeMembers(saved, [1, 12]);
      assert.equal(steps[1]!.files, "removed");
      assert.equal(stepRefs(cwd).length, saved.length + 1);
      yield* chat.end("rolled_back");
      assert.deepEqual(stepRefs(cwd), []);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerRunSteps({
          limits: { perRun: 6, perThread: 100, bytesPerThread: 1e9, maxAgeMs: 1e12 },
        }),
      ),
    ),
  );

  it.live("leaves out how Fox prepared the folder", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const chat = yield* startRun("prepared", cwd);
      yield* chat.step("Preparing workspace");
      write("a.txt", "x\n");
      yield* chat.step("x");
      const { steps } = yield* (yield* RunSteps.RunSteps).list(chat);
      assert.deepEqual(
        steps.map((step) => [step.number, step.label]),
        [[1, "x"]],
      );
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("says so when a repository is too slow", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const chat = yield* startRun("slow", cwd);
      write("a.txt", "x\n");
      yield* chat.step("x");
      const { steps } = yield* (yield* RunSteps.RunSteps).list(chat);
      assert.deepInclude(steps[0], { files: "unsaved", unsavedReason: "slow" });
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps({ budget: "1 millis" }))),
  );

  it.live("saves nothing twice when a finished step is reported again after its turn", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const recorder = yield* RunStepRecorder.RunStepRecorder;
      const chat = yield* startRun("again", cwd);
      write("a.txt", "x\n");
      const itemId = yield* chat.step("x");
      yield* chat.end("completed");
      const refs = stepRefs(cwd);
      write("a.txt", "y\n");
      yield* recorder.record({ ...chat, itemId });
      yield* recorder.settled(chat.threadId);
      assert.deepEqual(stepRefs(cwd), refs);
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("says why a folder without Git or with a huge change has no snapshot", () =>
    Effect.gen(function* () {
      const plain = yield* temporaryFolder;
      const chat = yield* startRun("plain", plain);
      const itemId = yield* chat.step("ls");
      const service = yield* RunSteps.RunSteps;
      const { steps } = yield* service.list(chat);
      assert.deepInclude(steps[0], { files: "unsaved", unsavedReason: "no_repository" });
      const error = yield* Effect.flip(service.diff({ ...chat, itemId, since: "step" }));
      assert.equal(error.reason, "no_snapshot");

      const { cwd } = yield* makeRepository;
      const big = yield* startRun("big", cwd);
      const bytes = Buffer.alloc(1024 * 1024);
      for (let index = 0; index < bytes.length; index += 4)
        bytes.writeUInt32LE((Math.imul(index, 2_654_435_761) ^ (index << 7)) >>> 0, index);
      NodeFS.writeFileSync(NodePath.join(cwd, "big.bin"), bytes);
      yield* big.step("make big.bin");
      const listed = yield* service.list(big);
      assert.deepInclude(listed.steps[0], { files: "unsaved", unsavedReason: "too_large" });
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps({ newObjectsMaxBytes: 512 * 1024 }))),
  );
});

describe("finding the step that broke it", () => {
  const until = (chat: RunStepsTarget, done: (state: string) => boolean) =>
    Effect.flatMap(StepSearch.StepSearch, (searches) =>
      searches.watch(chat).pipe(
        Stream.filter((search) => search !== null && done(search.state)),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      ),
    );
  const ended = (state: string) => state !== "preparing" && state !== "running";

  // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- 64 real snapshots, slow on a busy computer
  it.live(
    "finds the planted fault among 64 steps and leaves nothing behind",
    () =>
      Effect.gen(function* () {
        const { cwd, write } = yield* makeRepository;
        NodeFS.mkdirSync(NodePath.join(cwd, "node_modules"));
        write("node_modules/tool.sh", "grep -q fault work.txt && exit 1 || exit 0\n");
        write("work.txt", "");
        const chat = yield* startRun("search", cwd);
        for (let index = 1; index <= 64; index += 1) {
          NodeFS.appendFileSync(
            NodePath.join(cwd, "work.txt"),
            index === 41 ? "fault\n" : `${index}\n`,
          );
          yield* chat.step(`step ${index}`);
        }
        yield* chat.end("completed");
        const before = personsGitState(cwd);
        const searches = yield* StepSearch.StepSearch;
        yield* searches.start({ ...chat, command: "echo looking; sh node_modules/tool.sh" });
        const search = yield* until(chat, ended);
        assert.deepInclude(search, { state: "found", badStep: 41, goodStep: 40, candidates: 65 });
        assert.isAtMost(search!.checks.length, 8);
        assert.include(search!.checks[0]!.output, "looking");
        assert.deepEqual(personsGitState(cwd), before);
      }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
    120_000,
  );

  it.live("stops at once, with its command and its worktree gone", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const chat = yield* startRun("stop", cwd);
      write("a.txt", "x\n");
      yield* chat.step("x");
      const before = personsGitState(cwd);
      const searches = yield* StepSearch.StepSearch;
      const mark = NodePath.join(cwd, ".git", "ran-on");
      const running = yield* until(chat, (state) => state === "running").pipe(Effect.forkScoped);
      yield* searches.start({ ...chat, command: `sleep 3; touch '${mark}'` });
      yield* Fiber.join(running);
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- lets the real command start
      yield* Effect.sleep("300 millis");
      const busy = yield* Effect.flip(searches.start({ ...chat, command: "true" }));
      assert.equal(busy.reason, "busy");
      yield* searches.stop(chat);
      const search = yield* until(chat, ended);
      assert.equal(search!.state, "stopped");
      assert.deepEqual(personsGitState(cwd), before);
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a surviving process would write its mark by then
      yield* Effect.sleep("3500 millis");
      assert.isFalse(NodeFS.existsSync(mark));
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );

  it.live("counts its use on this computer", () =>
    Effect.gen(function* () {
      const { cwd, write } = yield* makeRepository;
      const chat = yield* startRun("count", cwd);
      write("a.txt", "x\n");
      yield* chat.step("x");
      yield* (yield* RunSteps.RunSteps).subscribe(chat).pipe(Stream.take(1), Stream.runDrain);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT action, uses FROM run_step_use`, [
        { action: "opened", uses: 1 },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
  );
});
