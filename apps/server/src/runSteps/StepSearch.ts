import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type RunStepCheck,
  type RunStepSearch,
  type RunStepSearchInput,
  RunStepsError,
  type RunStepsTarget,
} from "@t3tools/contracts/runSteps";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as RunSteps from "./RunSteps.ts";
import * as RunStepStore from "./RunStepStore.ts";
import { type CheckResult, firstBadStep, nextCheck } from "./stepRules.ts";

const CHECK_TIMEOUT = "10 minutes";
const OUTPUT_TAIL_CHARS = 4_000;
const KEPT_SEARCHES = 20;
/** A command says so with this code when a step cannot be judged, as in `git bisect run`. */
const SKIP_EXIT_CODE = 125;
const PACKAGE_FOLDERS: ReadonlySet<string> = new Set(["node_modules", ".venv", "venv", "vendor"]);
const PACKAGE_COPY_TIMEOUT = "2 minutes";

export class StepSearch extends Context.Service<
  StepSearch,
  {
    readonly start: (input: RunStepSearchInput) => Effect.Effect<RunStepSearch, RunStepsError>;
    readonly stop: (target: RunStepsTarget) => Effect.Effect<void>;
    readonly watch: (target: RunStepsTarget) => Stream.Stream<RunStepSearch | null>;
  }
>()("t3/runSteps/StepSearch") {}

interface Job {
  search: RunStepSearch;
  fiber: Fiber.Fiber<void> | null;
}

export const make = Effect.gen(function* () {
  const runSteps = yield* RunSteps.RunSteps;
  const store = yield* RunStepStore.make;
  const git = yield* VcsProcess.VcsProcess;
  const processes = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;
  const isWindows = yield* HostProcess.isWindows;
  const scope = yield* Effect.scope;
  const jobs = new Map<ThreadId, Job>();
  const changed = yield* PubSub.sliding<ThreadId>(256);
  const root = paths.join(stateDir, "step-search");
  // Folders that a server which was cut off left behind.
  const clearLeftovers = yield* Effect.cached(
    fileSystem.remove(root, { recursive: true, force: true }).pipe(Effect.ignore({ log: "Warn" })),
  );

  const update = (threadId: ThreadId, job: Job, change: Partial<RunStepSearch>) =>
    Effect.suspend(() => {
      job.search = { ...job.search, ...change };
      return PubSub.publish(changed, threadId);
    });

  const runGit = (cwd: string, args: ReadonlyArray<string>) =>
    git.run({
      operation: "StepSearch.git",
      command: "git",
      cwd,
      // The project's hooks are for the person's own checkouts.
      args: ["-c", `core.hooksPath=${paths.join(root, "no-hooks")}`, ...args],
      timeoutMs: 120_000,
      maxOutputBytes: 1_000_000,
      outputMode: "truncate",
    });

  /** Installed packages are ignored by Git, so no snapshot has them. Copies, never links. */
  const copyPackages = Effect.fn("StepSearch.copyPackages")(function* (
    from: string,
    prefix: string,
    folder: string,
  ) {
    if (isWindows) return false;
    const listed = yield* runGit(from, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]);
    const folders = listed.stdout
      .split("\0")
      .filter((path) => path.endsWith("/") && PACKAGE_FOLDERS.has(paths.basename(path)))
      .slice(0, 100);
    const clone = (yield* HostProcess.Platform) === "darwin" ? ["-cRp"] : ["-a", "--reflink=auto"];
    for (const path of folders) {
      const destination = paths.join(folder, prefix, path);
      yield* fileSystem.makeDirectory(paths.dirname(destination), { recursive: true });
      yield* processes.run({
        command: "cp",
        args: [...clone, paths.join(from, path).replace(/\/$/, ""), destination],
      });
    }
    return true;
  });

  const search = Effect.fn("StepSearch.search")(function* (
    job: Job,
    input: RunStepSearchInput,
    places: ReadonlyArray<RunSteps.StepPlace>,
  ) {
    const { threadId } = input;
    yield* clearLeftovers;
    const folder = paths.join(root, yield* random.uuidV4());
    const from = places[0]!.cwd;
    yield* fileSystem.makeDirectory(root, { recursive: true });
    const prefix = (yield* runGit(from, ["rev-parse", "--show-prefix"])).stdout.trim();
    yield* Effect.acquireRelease(
      runGit(from, ["worktree", "add", "--detach", "--force", folder, places.at(-1)!.ref]),
      () =>
        runGit(from, ["worktree", "remove", "--force", "--force", folder]).pipe(
          Effect.catch(() =>
            fileSystem
              .remove(folder, { recursive: true, force: true })
              .pipe(Effect.andThen(runGit(from, ["worktree", "prune"]))),
          ),
          Effect.ignore({ log: "Warn" }),
        ),
    );
    const copied = yield* copyPackages(from, prefix, folder).pipe(
      Effect.timeout(PACKAGE_COPY_TIMEOUT),
      Effect.catch((cause) =>
        Effect.logWarning("Installed packages were not copied for a step search", { cause }).pipe(
          Effect.as(false),
        ),
      ),
    );
    yield* update(threadId, job, {
      state: "running",
      ...(copied ? {} : { message: "Installed packages could not be copied." }),
    });

    const results = new Map<number, CheckResult>();
    for (;;) {
      const next = nextCheck(places.length, results);
      if (next === null) break;
      const place = places[next]!;
      const earlier = job.search.checks;
      const show = (check: RunStepCheck) => update(threadId, job, { checks: [...earlier, check] });
      yield* show({
        step: place.step,
        result: "running",
        exitCode: null,
        durationMs: 0,
        output: "",
      });
      yield* runGit(folder, ["checkout", "--quiet", "--detach", "--force", place.ref]);
      yield* runGit(folder, ["clean", "-ffdq"]);
      const began = yield* Clock.currentTimeMillis;
      let tail = "";
      const decoder = new TextDecoder();
      const keep = (chunk: Uint8Array) => {
        tail = (tail + decoder.decode(chunk, { stream: true })).slice(-OUTPUT_TAIL_CHARS);
      };
      const output = yield* processes.run({
        command: isWindows ? "cmd.exe" : "/bin/sh",
        args: [input.command],
        shell: true,
        cwd: paths.join(folder, prefix),
        timeout: CHECK_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 1_024,
        outputMode: "truncate",
        onStdoutChunk: keep,
        onStderrChunk: keep,
      });
      const durationMs = (yield* Clock.currentTimeMillis) - began;
      const code = output.code === null ? null : Number(output.code);
      const result: CheckResult =
        output.timedOut || code === null || code === SKIP_EXIT_CODE
          ? "skipped"
          : code === 0
            ? "passed"
            : "failed";
      results.set(next, result);
      yield* show({ step: place.step, result, exitCode: code, durationMs, output: tail });
    }
    const end = firstBadStep(places.length, results);
    return {
      state: end.state,
      ...("bad" in end ? { badStep: places[end.bad]!.step, goodStep: places[end.good]!.step } : {}),
    };
  }, Effect.scoped);

  const start: StepSearch["Service"]["start"] = Effect.fn("StepSearch.start")(function* (input) {
    const { places } = yield* runSteps.places(input);
    if (places.length < 2)
      return yield* RunSteps.stepsError(
        "no_snapshot",
        "This turn has fewer than two saved states to compare.",
      );
    if (jobs.get(input.threadId)?.fiber != null)
      return yield* RunSteps.stepsError("busy", "A search is already running in this chat.");
    const job: Job = {
      search: {
        threadId: input.threadId,
        runId: input.runId,
        command: input.command,
        state: "preparing",
        candidates: places.length,
        checks: [],
      },
      fiber: null,
    };
    jobs.delete(input.threadId);
    jobs.set(input.threadId, job);
    for (const [threadId, old] of jobs) {
      if (jobs.size <= KEPT_SEARCHES) break;
      if (old.fiber === null && old !== job) jobs.delete(threadId);
    }
    const first = job.search;
    job.fiber = yield* search(job, input, places).pipe(
      // Said only once the worktree is gone.
      Effect.flatMap((end) => update(input.threadId, job, end)),
      Effect.catch((cause) =>
        Effect.logWarning("A step search failed", { cause }).pipe(
          Effect.andThen(
            update(input.threadId, job, {
              state: "error",
              message: "The command could not be run on the saved files.",
            }),
          ),
        ),
      ),
      Effect.onInterrupt(() =>
        update(input.threadId, job, {
          state: "stopped",
          checks: job.search.checks.filter((check) => check.result !== "running"),
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          job.fiber = null;
        }),
      ),
      Effect.asVoid,
      Effect.forkIn(scope),
    );
    yield* PubSub.publish(changed, input.threadId);
    yield* store.countUse("searched");
    return first;
  });

  const stop: StepSearch["Service"]["stop"] = ({ threadId, runId }) =>
    Effect.suspend(() => {
      const job = jobs.get(threadId);
      return job?.fiber != null && job.search.runId === runId
        ? Fiber.interrupt(job.fiber).pipe(Effect.asVoid)
        : Effect.void;
    });

  const watch: StepSearch["Service"]["watch"] = ({ threadId, runId }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changed);
        const current = () => {
          const job = jobs.get(threadId);
          return job?.search.runId === runId ? job.search : null;
        };
        return Stream.make(current()).pipe(
          Stream.concat(
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((id) => id === threadId),
              Stream.map(current),
            ),
          ),
        );
      }),
    );

  return StepSearch.of({ start, stop, watch });
});

export const layer = Layer.effect(StepSearch, make);
