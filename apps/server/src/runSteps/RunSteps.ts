import type { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { CHECKPOINT_DIFF_TRUNCATED_MARKER } from "@t3tools/contracts/checkpointDiff";
import {
  type RunStep,
  type RunStepDiff,
  type RunStepDiffInput,
  type RunStepFile,
  type RunStepFileInput,
  type RunStepList,
  RunStepsError,
  type RunStepsTarget,
} from "@t3tools/contracts/runSteps";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import { collapseBinaryFormatPatches } from "../vcs/binaryFormatDiff.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as RunStepRecorder from "./RunStepRecorder.ts";
import * as RunStepStore from "./RunStepStore.ts";

const DIFF_MAX_BYTES = 2_000_000;
const FILE_MAX_BYTES = 1_000_000;
const LIST_INTERVAL = "400 millis";

/** A place in a run that has files, in order. Step 0 is its start. */
export interface StepPlace {
  readonly step: number;
  readonly itemId: string;
  readonly ref: CheckpointRef;
  readonly cwd: string;
}

export interface RunPlaces {
  readonly list: RunStepList;
  /** Distinct snapshots, each at the last step it was made for. */
  readonly places: ReadonlyArray<StepPlace>;
}

export class RunSteps extends Context.Service<
  RunSteps,
  {
    readonly places: (target: RunStepsTarget) => Effect.Effect<RunPlaces, RunStepsError>;
    /** The step and the files it shows. */
    readonly find: (
      target: RunStepsTarget & { readonly itemId: string },
    ) => Effect.Effect<
      RunPlaces & { readonly step: RunStep; readonly place: StepPlace },
      RunStepsError
    >;
    readonly list: (target: RunStepsTarget) => Effect.Effect<RunStepList, RunStepsError>;
    readonly subscribe: (target: RunStepsTarget) => Stream.Stream<RunStepList, RunStepsError>;
    readonly diff: (input: RunStepDiffInput) => Effect.Effect<RunStepDiff, RunStepsError>;
    readonly file: (input: RunStepFileInput) => Effect.Effect<RunStepFile, RunStepsError>;
  }
>()("t3/runSteps/RunSteps") {}

const isRunStepsError = Schema.is(RunStepsError);
export const stepsError = (reason: RunStepsError["reason"], message: string) =>
  new RunStepsError({ reason, message });
/** Keeps an answer meant for the person and hides the rest behind `message`. */
export const orStepsError =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, RunStepsError, R> =>
    effect.pipe(
      Effect.tapError((error) =>
        isRunStepsError(error) ? Effect.void : Effect.logWarning(message, { cause: error }),
      ),
      Effect.mapError((error) => (isRunStepsError(error) ? error : stepsError("failed", message))),
    );

/** The place a step shows: its own snapshot, or the nearest one before it. */
export const placeAt = (places: ReadonlyArray<StepPlace>, step: number) =>
  places.findLast((place) => place.step <= step);

export const make = Effect.gen(function* () {
  const store = yield* RunStepStore.make;
  const recorder = yield* RunStepRecorder.RunStepRecorder;
  const checkpointStore = yield* CheckpointStore.CheckpointStore;
  const git = yield* VcsProcess.VcsProcess;

  const places: RunSteps["Service"]["places"] = Effect.fn("RunSteps.places")(function* (target) {
    const run = yield* store.run(target.threadId, target.runId);
    if (run === undefined || run.status === "rolled_back")
      return yield* stepsError("not_found", "This turn is gone.");
    const [{ rows, omitted }, snapshots] = yield* Effect.all([
      store.steps(target.threadId, target.runId),
      store.ofRun(target.threadId, target.runId),
    ]);
    const byItem = new Map(snapshots.map((snapshot) => [snapshot.itemId, snapshot]));
    const start = byItem.get(RunStepStore.RUN_START);
    const byRef = new Map<string, StepPlace>();
    if (start !== undefined && start.ref !== null)
      byRef.set(start.ref, { step: 0, itemId: "", ref: start.ref, cwd: start.cwd });
    // Searches change nothing, so they carry on what the step before them held.
    let carried: "same" | "removed" | "unsaved" =
      start === undefined || start.ref === null ? "unsaved" : "same";
    const steps = rows.map((row, index): RunStep => {
      const number = omitted + index + 1;
      const snapshot = byItem.get(row.itemId);
      if (snapshot?.state === "saved" && snapshot.ref !== null)
        byRef.set(snapshot.ref, {
          step: number,
          itemId: row.itemId,
          ref: snapshot.ref,
          cwd: snapshot.cwd,
        });
      if (snapshot !== undefined) carried = snapshot.state === "saved" ? "same" : snapshot.state;
      return {
        itemId: row.itemId,
        number,
        kind: row.kind,
        label: row.label,
        running: row.running,
        failed: row.failed,
        ...(row.endedAt === undefined ? {} : { endedAt: row.endedAt }),
        ...(row.exitCode === null ? {} : { exitCode: row.exitCode }),
        ...(row.permanent === undefined ? {} : { permanent: row.permanent }),
        files: snapshot?.state ?? (row.kind === "search" ? carried : "unsaved"),
        ...(snapshot?.reason == null ? {} : { unsavedReason: snapshot.reason }),
        ...(snapshot === undefined || snapshot.sharedWith < 2
          ? {}
          : { sharedWith: snapshot.sharedWith }),
        ...(snapshot?.state !== "saved"
          ? {}
          : {
              changedFiles: snapshot.changedFiles,
              additions: snapshot.additions,
              deletions: snapshot.deletions,
            }),
      };
    });
    return {
      list: {
        ...target,
        running:
          run.status === "running" || run.status === "starting" || run.status === "preparing",
        omitted,
        startSaved: start?.ref != null,
        steps,
      },
      places: [...byRef.values()].toSorted((left, right) => left.step - right.step),
    };
  }, orStepsError("The steps could not be read."));

  const list: RunSteps["Service"]["list"] = (target) =>
    Effect.map(places(target), (found) => found.list);

  const subscribe: RunSteps["Service"]["subscribe"] = (target) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* recorder.changes;
        yield* store.countUse("opened");
        const first = yield* list(target);
        return Stream.make(first).pipe(
          Stream.concat(
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((threadId) => threadId === target.threadId),
              Stream.debounce(LIST_INTERVAL),
              Stream.mapEffect(() => list(target)),
            ),
          ),
        );
      }),
    );

  const find = Effect.fn("RunSteps.find")(function* (
    target: RunStepsTarget & { readonly itemId: string },
  ) {
    const found = yield* places(target);
    const step = found.list.steps.find((candidate) => candidate.itemId === target.itemId);
    if (step === undefined) return yield* stepsError("not_found", "This step is gone.");
    // Steps that share a snapshot all show it, though it stands at the last of them.
    const last =
      step.files === "saved" && step.sharedWith !== undefined
        ? found.places.find((place) => place.step >= step.number)
        : undefined;
    const place = last ?? placeAt(found.places, step.number);
    if (place === undefined)
      return yield* stepsError("no_snapshot", "The files were not saved here.");
    return { ...found, step, place };
  });

  const diff: RunSteps["Service"]["diff"] = Effect.fn("RunSteps.diff")(function* (input) {
    const found = yield* find(input);
    const shown = found.place;
    const index = found.places.indexOf(shown);
    const from =
      input.since === "run"
        ? found.places[0]!
        : found.step.files === "saved"
          ? found.places[index - 1]
          : shown;
    if (from === undefined || (input.since === "run" && from.step !== 0))
      return yield* stepsError("no_snapshot", "The files from before this step were not saved.");
    if (from.ref === shown.ref)
      return { diff: "", truncated: false, shownStep: shown.step, fromStep: from.step };
    const raw = yield* checkpointStore.diffCheckpoints({
      cwd: shown.cwd,
      fromCheckpointRef: from.ref,
      toCheckpointRef: shown.ref,
      ignoreWhitespace: input.ignoreWhitespace ?? false,
      maxOutputBytes: DIFF_MAX_BYTES + 1,
    });
    const truncated = Buffer.byteLength(raw) > DIFF_MAX_BYTES;
    const patch = truncated
      ? new TextDecoder().decode(Buffer.from(raw).subarray(0, DIFF_MAX_BYTES), { stream: true }) +
        CHECKPOINT_DIFF_TRUNCATED_MARKER
      : raw;
    return {
      diff: collapseBinaryFormatPatches(patch),
      truncated,
      shownStep: shown.step,
      fromStep: from.step,
    };
  }, orStepsError("The changes could not be read."));

  const file: RunSteps["Service"]["file"] = Effect.fn("RunSteps.file")(function* (input) {
    const { place } = yield* find(input);
    // Read from the snapshot's tree, so a path can never leave the repository.
    const result = yield* git.run({
      operation: "RunSteps.file",
      command: "git",
      cwd: place.cwd,
      args: ["cat-file", "blob", `${place.ref}:./${input.path}`],
      allowNonZeroExit: true,
      maxOutputBytes: FILE_MAX_BYTES,
      outputMode: "truncate",
    });
    if (result.stdoutTruncated) return { state: "too_large" as const, contents: "" };
    if (result.exitCode !== 0) return { state: "missing" as const, contents: "" };
    return result.stdout.includes("\0")
      ? { state: "binary" as const, contents: "" }
      : { state: "text" as const, contents: result.stdout };
  }, orStepsError("The file could not be read."));

  return RunSteps.of({ places, find, list, subscribe, diff, file });
});

export const layer = Layer.effect(RunSteps, make);
