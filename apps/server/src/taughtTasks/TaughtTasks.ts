import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadId as ThreadIds } from "@t3tools/contracts/baseSchemas";
import { ComputerControlError } from "@t3tools/contracts/computerControl";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type SavedSkill,
  SavedSkillError,
  type SavedSkillSaveResult,
} from "@t3tools/contracts/savedSkills";
import {
  RecordedItem,
  type SavedTask,
  type TaskRun,
  type TaughtTask,
  TaughtTaskError,
  type TaughtTasksAnswerInput,
  type TaughtTasksRunInput,
  type TaughtTasksSaveInput,
  type TaughtTasksState,
} from "@t3tools/contracts/taughtTasks";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { stepWords, stepWordsWithoutText, taskWithoutTyped } from "@t3tools/shared/taughtTaskWords";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { addMemoryWork, type HeldWork } from "../background/memoryWork.ts";
import * as ComputerControl from "../computerControl/ComputerControl.ts";
import * as TaskRecorder from "../computerControl/TaskRecorder.ts";
import * as ServerConfig from "../config.ts";
import * as SavedSkills from "../savedSkills/SavedSkills.ts";
import { listSavedSkills, readSavedSkill } from "../savedSkills/savedSkillFiles.ts";
import { WindowMap } from "./findControl.ts";
import {
  actInput,
  type Asks,
  checkTask,
  type Hands,
  playTask,
  type Progress,
  TaskStopped,
  valuesOf,
  withLearned,
} from "./playTask.ts";
import { readRecording } from "./readRecording.ts";
import { dateFor } from "./taskDates.ts";
import {
  isTaughtSkill,
  readDraft,
  readTask,
  skillWithoutTyped,
  taskInstructions,
  writeDraft,
  writeTask,
} from "./taskFiles.ts";

/** A run that nobody answers frees the computer for others. */
const LONGEST_QUESTION = "60 minutes";
const AGENT_WAIT = "45 seconds";

type Failure = TaughtTaskError | ComputerControlError;
type Answer = TaughtTasksAnswerInput["answer"];

export class TaughtTasks extends Context.Service<
  TaughtTasks,
  {
    /** Without `seesTyped`, what a person typed is left out of the whole state. */
    readonly states: (canRecord: boolean, seesTyped: boolean) => Stream.Stream<TaughtTasksState>;
    readonly record: (
      action: "start" | "pause" | "resume" | "stop" | "discard",
    ) => Effect.Effect<void, Failure>;
    readonly save: (
      input: TaughtTasksSaveInput,
    ) => Effect.Effect<SavedSkillSaveResult, SavedSkillError>;
    /** Starts a run and returns at once. */
    readonly run: (
      input: TaughtTasksRunInput,
      caller?: ComputerControl.ComputerCaller,
    ) => Effect.Effect<TaskRun, Failure>;
    readonly answer: (input: TaughtTasksAnswerInput) => Effect.Effect<void, TaughtTaskError>;
    /** The run once it needs someone or has ended, or as it is after a while. */
    readonly settled: (run: string, threadId: ThreadId) => Effect.Effect<TaskRun, TaughtTaskError>;
    readonly find: (
      name: string,
      projectId: TaughtTasksSaveInput["projectId"],
    ) => Effect.Effect<SavedTask, TaughtTaskError>;
    readonly isTaught: (skill: Pick<SavedSkill, "projectId" | "name">) => Effect.Effect<boolean>;
    /** The skill as a device sees it that may only watch. One that nobody taught stays the same. */
    readonly skillWithoutTyped: (skill: SavedSkill) => Effect.Effect<SavedSkill>;
  }
>()("t3/taughtTasks/TaughtTasks") {}

const refuse = (code: string, message: string) => new TaughtTaskError({ code, message });
const decodeMap = Schema.decodeUnknownEffect(WindowMap);
const decodeItem = Schema.decodeUnknownOption(RecordedItem);
const decodeFailed = Schema.decodeUnknownOption(
  Schema.Struct({ failed: Schema.Struct({ code: Schema.String, message: Schema.String }) }),
);

const ENDED: ReadonlySet<TaskRun["status"]> = new Set(["done", "failed", "stopped"]);

interface Recording {
  readonly since: number;
  readonly items: Array<RecordedItem>;
  paused: boolean;
  keep: boolean;
}

const isStopped = Schema.is(TaskStopped);
const isSkillError = Schema.is(SavedSkillError);

interface Running {
  readonly since: number;
  readonly savedName: string | undefined;
  readonly task: TaughtTask;
  readonly caller: ComputerControl.ComputerCaller;
  state: TaskRun;
  answer: Deferred.Deferred<Exclude<Answer, "stop">> | undefined;
  fiber: Fiber.Fiber<unknown> | undefined;
}

/** The message and the candidates go too: they name windows and show what a field holds. */
const withoutTyped = ({ task, state }: Running): TaskRun => {
  const { words: _words, message: _message, candidates: _candidates, ...rest } = state;
  const step = task.items
    .flatMap((item) => (item.do === "each" ? item.steps : [item]))
    .find(({ id }) => id === state.step);
  return step === undefined ? rest : { ...rest, words: stepWordsWithoutText(step, task.system) };
};

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const control = yield* ComputerControl.ComputerControl;
  const recorder = yield* TaskRecorder.TaskRecorder;
  const skills = yield* SavedSkills.SavedSkills;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const system = platform === "darwin" ? "macos" : platform === "win32" ? "windows" : "linux";
  const scope = yield* Effect.scope;
  const files = Context.make(FileSystem.FileSystem, fs).pipe(Context.add(Path.Path, path));
  const changes = yield* PubSub.sliding<void>(1);
  const starting = yield* Semaphore.make(1);
  const writing = yield* Semaphore.make(1);

  let recording: Recording | undefined;
  let draft = yield* readDraft(stateDir).pipe(Effect.provide(files));
  let draftAt = yield* Clock.currentTimeMillis;
  let running: Running | undefined;
  let runs = 0;

  const changed = PubSub.publish(changes, undefined);

  const keepDraft = Effect.fn("TaughtTasks.keepDraft")(function* (next: TaughtTask | null) {
    yield* writeDraft(stateDir, next).pipe(
      Effect.provide(files),
      Effect.catch((cause) => Effect.logWarning("Could not keep the steps of a task", cause)),
    );
    draft = next;
    draftAt = yield* Clock.currentTimeMillis;
  });

  const today = Effect.map(DateTime.now, (now) => {
    const local = DateTime.toParts(DateTime.setZone(now, DateTime.zoneMakeLocal()));
    return { year: local.year, month: local.month, day: local.day };
  });

  const tasks = listSavedSkills(stateDir).pipe(
    Effect.flatMap(Effect.forEach((skill) => readTask(stateDir, skill))),
    Effect.map((all) => all.filter((task) => task !== undefined)),
    Effect.provide(files),
    Effect.orElseSucceed((): ReadonlyArray<SavedTask> => []),
  );

  const lastWords = (
    items: ReadonlyArray<RecordedItem>,
    now: Parameters<typeof readRecording>[1],
  ) => {
    const item = readRecording(items.slice(-3), now, system).items.at(-1);
    return item === undefined || item.do === "each" ? null : stepWords(item, undefined, system);
  };

  const state = Effect.fnUntraced(function* (canRecord: boolean, seesTyped: boolean) {
    const now = yield* today;
    return {
      canRecord: canRecord && (yield* recorder.available),
      recording:
        recording === undefined
          ? null
          : {
              paused: recording.paused,
              steps: recording.items.length,
              last: seesTyped ? lastWords(recording.items, now) : null,
            },
      draft: seesTyped ? draft : null,
      run: running === undefined ? null : seesTyped ? running.state : withoutTyped(running),
      tasks: seesTyped
        ? yield* tasks
        : (yield* tasks).map((saved) => ({ ...saved, task: taskWithoutTyped(saved.task) })),
    } satisfies TaughtTasksState;
  });

  const ended = Effect.fnUntraced(function* (kept: Recording) {
    if (kept.keep) yield* keepDraft(readRecording(kept.items, yield* today, system));
    recording = undefined;
    yield* changed;
  });

  const start = Effect.gen(function* () {
    if (recording !== undefined) return yield* refuse("busy", "Fox is recording already.");
    if (running !== undefined && !ENDED.has(running.state.status))
      return yield* refuse("busy", "A task is running. Stop it first.");
    const kept: Recording = {
      since: yield* Clock.currentTimeMillis,
      items: [],
      paused: false,
      keep: true,
    };
    yield* recorder.start({
      item: (raw) =>
        Effect.suspend(() => {
          const item = decodeItem(raw);
          if (Option.isNone(item)) return Effect.void;
          kept.items.push(item.value);
          return changed;
        }),
      paused: (paused) =>
        Effect.suspend(() => {
          kept.paused = paused;
          return changed;
        }),
      ended: Effect.suspend(() => ended(kept)),
    });
    recording = kept;
    yield* keepDraft(null);
    yield* changed;
  });

  const record = Effect.fn("TaughtTasks.record")(function* (
    action: "start" | "pause" | "resume" | "stop" | "discard",
  ) {
    if (action === "start") return yield* start;
    if (action === "discard") {
      if (recording !== undefined) {
        recording.keep = false;
        yield* recorder.stop;
      }
      yield* keepDraft(null);
      yield* changed;
      return;
    }
    if (recording === undefined) return;
    if (action === "stop") return yield* recorder.stop;
    yield* recorder.pause(action === "pause");
  }, starting.withPermits(1));

  const save = Effect.fn("TaughtTasks.save")(
    function* (input: TaughtTasksSaveInput) {
      const { projectId, name, description, task, replaces } = input;
      const isSame = replaces?.projectId === projectId && replaces.name === name;
      const current = isSame
        ? yield* readSavedSkill(stateDir, projectId, name).pipe(Effect.provide(files))
        : undefined;
      const result = yield* skills.save({
        projectId,
        skill: { name, description, instructions: taskInstructions(name, task) },
        replaces: current ?? null,
      });
      if (result._tag !== "Saved") return result;
      yield* writeTask(stateDir, { projectId, name, task }).pipe(Effect.provide(files));
      if (replaces !== null && !isSame)
        yield* skills.remove({ projectId: replaces.projectId, name: replaces.name });
      yield* keepDraft(null);
      yield* changed;
      return result;
    },
    Effect.mapError((cause) =>
      isSkillError(cause) ? cause : new SavedSkillError({ reason: "files", cause }),
    ),
    writing.withPermits(1),
  );

  const find = Effect.fn("TaughtTasks.find")(function* (
    name: string,
    projectId: TaughtTasksSaveInput["projectId"],
  ) {
    const wanted = name.split(":").at(-1) ?? name;
    const all = (yield* tasks).filter(
      (task) => task.projectId === null || task.projectId === projectId,
    );
    const task = all.find((task) => task.name === wanted);
    if (task !== undefined) return task;
    return yield* refuse(
      "not_found",
      `There is no task "${name}". There are: ${all.map((task) => task.name).join(", ") || "none"}.`,
    );
  });

  const handsFor = (caller: ComputerControl.ComputerCaller): Hands<Failure> => ({
    map: (app, window) =>
      control.run(caller, "map", { app, ...(window === undefined ? {} : { window }) }).pipe(
        Effect.flatMap(decodeMap),
        Effect.catchIf(
          (error) => window !== undefined && "code" in error && error.code === "not_found",
          () => Effect.succeed({ windows: [] }),
        ),
        Effect.catchTags({
          SchemaError: () => Effect.fail(refuse("failed", "Fox could not read this window.")),
        }),
      ),
    act: (target, step) =>
      control.run(caller, "act", actInput(target, step)).pipe(
        Effect.flatMap((result) => {
          const failed = decodeFailed(result);
          return Option.isNone(failed)
            ? Effect.void
            : Effect.fail(refuse(failed.value.failed.code, failed.value.failed.message));
        }),
      ),
    files: Effect.fnUntraced(
      function* (folder, ending) {
        const from = folder.startsWith("~/") ? path.join(home, folder.slice(2)) : folder;
        const names = yield* fs.readDirectory(from);
        return yield* Effect.filter(
          names
            .filter(
              (name) => !name.startsWith(".") && name.toLowerCase().endsWith(ending.toLowerCase()),
            )
            .toSorted((one, other) => one.localeCompare(other, "en", { numeric: true })),
          (name) => Effect.map(fs.stat(path.join(from, name)), ({ type }) => type === "File"),
        );
      },
      Effect.mapError(() => refuse("files", "Fox could not read this folder.")),
    ),
  });

  const run = Effect.fn("TaughtTasks.run")(function* (
    input: TaughtTasksRunInput,
    from?: ComputerControl.ComputerCaller,
  ) {
    if (recording !== undefined) return yield* refuse("busy", "Fox is recording. Stop it first.");
    if (running !== undefined && !ENDED.has(running.state.status))
      return yield* refuse("busy", `"${running.state.name}" is still running.`);
    const chosen = "name" in input.task ? input.task : undefined;
    const saved =
      chosen === undefined
        ? undefined
        : (yield* tasks).find(
            ({ name, projectId }) => name === chosen.name && projectId === chosen.projectId,
          );
    const task = "draft" in input.task ? input.task.draft : saved?.task;
    if (task === undefined) return yield* refuse("not_found", "This task is gone.");
    const given = new Map<string, string>();
    for (const { field, value } of input.values) {
      const known = task.fields.find(
        ({ id, name }) => id === field || name.toLowerCase() === field.toLowerCase(),
      );
      if (known === undefined)
        return yield* refuse(
          "invalid",
          `There is no value "${field}". There are: ${task.fields.map(({ id }) => id).join(", ") || "none"}.`,
        );
      given.set(known.id, value);
    }
    const day = yield* today;
    const values = valuesOf(task.fields, given, (date) => dateFor(date, day));
    const problem = checkTask(task, values);
    if (problem !== undefined) return yield* refuse("invalid", problem);

    // The edited steps are the draft now, so nothing is lost and a trial can add to them.
    if ("draft" in input.task) yield* keepDraft(input.task.draft);
    const id = `run${++runs}`;
    const name = saved?.name ?? "Trial";
    const caller = from ?? {
      threadId: ThreadIds.make(`taught-task-${id}`),
      title: name,
      instanceId: ProviderInstanceId.make("taught-task"),
      latestUserAuthoredMessageAt: yield* DateTime.now,
    };
    const own: Running = {
      since: yield* Clock.currentTimeMillis,
      savedName: saved?.name,
      task,
      caller,
      state: { id, name, status: "running", done: 0 },
      answer: undefined,
      fiber: undefined,
    };
    running = own;
    const show = (next: TaskRun) =>
      Effect.suspend(() => {
        own.state = next;
        return changed;
      });
    const at = (progress: Progress, status: TaskRun["status"]): TaskRun => ({
      id,
      name,
      status,
      step: progress.step.id,
      words: progress.words,
      done: progress.done,
      ...(progress.round === undefined ? {} : { round: progress.round }),
    });
    const ask = Effect.fnUntraced(function* (next: TaskRun) {
      const answer = yield* Deferred.make<Exclude<Answer, "stop">>();
      own.answer = answer;
      yield* show(next);
      const given = yield* Deferred.await(answer).pipe(Effect.timeoutOption(LONGEST_QUESTION));
      own.answer = undefined;
      if (Option.isNone(given)) return yield* refuse("stopped", "Nobody answered for an hour.");
      yield* show({ ...next, status: "running", message: "", candidates: [] });
      return given.value;
    });
    const asks: Asks<Failure> = {
      before: (progress) =>
        input.stepwise ? Effect.asVoid(ask(at(progress, "next"))) : show(at(progress, "running")),
      person: (progress, message) => Effect.asVoid(ask({ ...at(progress, "asks"), message })),
      control: (progress, message, candidates) =>
        Effect.map(ask({ ...at(progress, "find"), message, candidates }), (answer) =>
          typeof answer === "string" ? "" : answer.use,
        ),
    };
    own.fiber = yield* playTask(task, values, handsFor(caller), asks).pipe(
      Effect.exit,
      Effect.flatMap(
        Effect.fnUntraced(function* (exit) {
          if (Exit.isSuccess(exit)) {
            const { done, learned } = exit.value;
            if (saved !== undefined && learned.length > 0) {
              yield* writeTask(stateDir, { ...saved, task: withLearned(task, learned) }).pipe(
                Effect.provide(files),
                Effect.catch((cause) =>
                  Effect.logWarning("Could not save what a run learned", cause),
                ),
              );
            }
            if (saved === undefined && draft !== null && learned.length > 0)
              yield* keepDraft(withLearned(draft, learned));
            return yield* show({ id, name, status: "done", done });
          }
          const { step, words, done } = own.state;
          const error = Option.getOrUndefined(Exit.findErrorOption(exit));
          const message = error?.message ?? "";
          const isStop = error === undefined || ("code" in error && error.code === "stopped");
          yield* show({
            id,
            name,
            status: isStop ? "stopped" : "failed",
            done,
            ...(step === undefined ? {} : { step: isStopped(error) ? error.step : step }),
            ...(words === undefined ? {} : { words }),
            ...(message === "" ? {} : { message }),
          });
        }),
      ),
      // An agent keeps the computer until its turn ends.
      Effect.ensuring(
        from === undefined
          ? Effect.flatMap(DateTime.now, (now) => control.turnEnded(caller.threadId, now))
          : Effect.void,
      ),
      Effect.forkIn(scope),
    );
    yield* changed;
    return own.state;
  }, starting.withPermits(1));

  const answer = Effect.fn("TaughtTasks.answer")(function* (input: TaughtTasksAnswerInput) {
    const own = running;
    if (own === undefined || own.state.id !== input.run || ENDED.has(own.state.status))
      return yield* refuse("not_found", "This run has ended.");
    const given = input.answer;
    if (given === "stop") {
      if (own.fiber !== undefined) yield* Fiber.interrupt(own.fiber);
      own.state = { ...own.state, status: "stopped", message: "", candidates: [] };
      yield* changed;
      return;
    }
    const { status, candidates = [] } = own.state;
    const fits =
      typeof given === "string"
        ? status === "asks" || status === "next"
        : status === "find" && candidates.some(({ id }) => id === given.use);
    if (!fits || own.answer === undefined)
      return yield* refuse("invalid", "This is not what the run asks for.");
    yield* Deferred.succeed(own.answer, given);
  });

  const settled = Effect.fn("TaughtTasks.settled")(function* (id: string, threadId: ThreadId) {
    const own = running;
    if (own === undefined || own.state.id !== id || own.caller.threadId !== threadId)
      return yield* refuse("not_found", "This chat has no such run.");
    yield* Effect.scoped(
      Effect.gen(function* () {
        const news = yield* PubSub.subscribe(changes);
        while (own.state.status === "running") yield* PubSub.take(news);
      }),
    ).pipe(Effect.timeoutOption(AGENT_WAIT));
    return own.state;
  });

  yield* addMemoryWork(() => {
    const work: Array<HeldWork> = [];
    if (recording !== undefined) work.push({ holder: "task-recording", since: recording.since });
    if (running !== undefined && !ENDED.has(running.state.status))
      work.push({ holder: "task-run", subject: running.savedName, since: running.since });
    if (draft !== null) work.push({ holder: "task-draft", since: draftAt });
    return work;
  });
  yield* Effect.addFinalizer(() =>
    recording === undefined ? Effect.void : Effect.ignore(recorder.stop),
  );
  yield* Scope.addFinalizer(scope, PubSub.shutdown(changes));

  return TaughtTasks.of({
    record,
    save,
    run,
    answer,
    settled,
    find,
    isTaught: Effect.fn("TaughtTasks.isTaught")(
      (skill) => isTaughtSkill(stateDir, skill),
      Effect.provide(files),
    ),
    skillWithoutTyped: Effect.fn("TaughtTasks.skillWithoutTyped")(
      (skill) => skillWithoutTyped(stateDir, skill),
      Effect.provide(files),
    ),
    states: (canRecord, seesTyped) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const news = yield* PubSub.subscribe(changes);
          return Stream.concat(Stream.make(undefined), Stream.fromSubscription(news)).pipe(
            Stream.mapEffect(() => state(canRecord, seesTyped)),
          );
        }),
      ).pipe(Stream.scoped),
  });
});

export const layer = Layer.effect(TaughtTasks, make);
