import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SkillImprovementEntry,
  SkillImprovementEvidence,
  SkillImprovementMode,
  SavedSkillText,
  SkillTrialProblem,
} from "@t3tools/contracts/savedSkills";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  changedLines,
  changesOneRule,
  familyMembers,
  mergeRules,
  selectFamilyParent,
} from "./improvementFamily.ts";
import { runTrial } from "./trialRun.ts";
import { WriterPair, writerResult } from "./improvementWriter.ts";
import type { ImprovementChecks } from "./improvementChecks.ts";
import { countPairs, MIN_TASKS, type RunOutcome, type TaskRecord } from "./trialDecision.ts";
import type { RunResult } from "./trialProblem.ts";
import {
  lostTask,
  MIN_EXAM_TASKS,
  minimumWriterPairs,
  pairChecks,
  respectsTrialRules,
} from "./improvementGate.ts";

const outcome = Schema.Literals(["failed", "passed", "unavailable"]);
const Pair = Schema.Struct({ baseline: outcome, candidate: outcome });
const TaskRuns = Schema.Struct({
  id: Schema.String,
  alone: Schema.optionalKey(outcome),
  pair: Schema.optionalKey(Pair),
  kept: Schema.optionalKey(outcome),
  repeat: Schema.optionalKey(Pair),
  notes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        run: Schema.Literals(["alone", "kept", "baseline", "candidate"]),
        reason: SkillTrialProblem,
        detail: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

export interface ReplayCase {
  readonly id: string;
  readonly hidden: boolean;
  readonly source: "past" | "made-up";
  readonly finishedAt?: number;
}

const SkillSnapshot = Schema.Struct({
  ...SavedSkillText.fields,
  fileContents: Schema.optionalKey(Schema.String),
});
export type SkillSnapshot = typeof SkillSnapshot.Type;

const Version = Schema.Struct({
  ...SkillImprovementEntry.fields,
  before: SkillSnapshot,
  after: SkillSnapshot,
  caseIds: Schema.Array(Schema.String),
  monitoredCaseIds: Schema.optionalKey(Schema.Array(Schema.String)),
  seenEvidenceIds: Schema.optionalKey(Schema.Array(Schema.String)),
  automaticUndo: Schema.optionalKey(Schema.Boolean),
  keptAt: Schema.optionalKey(Schema.Number),
  records: Schema.optionalKey(Schema.Array(TaskRuns)),
  wins: Schema.optionalKey(Schema.Array(Schema.String)),
  family: Schema.optionalKey(Schema.Boolean),
  source: Schema.optionalKey(Schema.String),
  writerId: Schema.optionalKey(Schema.String),
  challenger: Schema.optionalKey(Schema.Boolean),
  gateNumber: Schema.optionalKey(Schema.Number),
});
type Version = typeof Version.Type;
const WriterContext = Schema.Struct({
  name: SavedSkillText.fields.name,
  before: SkillSnapshot,
  taskIds: Schema.Array(Schema.String),
  evidence: Schema.Array(SkillImprovementEvidence),
  gateNumber: Schema.Number,
});
const WriterVersion = Schema.Struct({
  context: Schema.optionalKey(WriterContext),
  id: Schema.String,
  projectId: SkillImprovementEntry.fields.projectId,
  name: SkillImprovementEntry.fields.name,
  parentId: Schema.optionalKey(Schema.String),
  depth: Schema.Number,
  instructions: Schema.String,
  previous: Schema.String,
  summary: Schema.String,
  status: Schema.Literals(["waiting", "ready", "kept", "dropped", "undone", "dismissed"]),
  createdAt: Schema.Number,
  pairs: Schema.Array(WriterPair),
  seen: Schema.Array(Schema.String),
});
type WriterVersion = typeof WriterVersion.Type;
export const ImprovementState = Schema.Struct({
  mode: SkillImprovementMode,
  nextId: Schema.Number,
  launches: Schema.Array(Schema.Number),
  versions: Schema.Array(Version),
  writers: Schema.optionalKey(Schema.Array(WriterVersion)),
  /** How a task ended without any change: 1 solved, 0 not. */
  alone: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  /** The person allowed tests, which use their subscription. */
  tests: Schema.optionalKey(Schema.Boolean),
  runsPerWeek: Schema.optionalKey(Schema.Number),
  improveWriter: Schema.optionalKey(Schema.Boolean),
  /** Tests run on a model on this computer, not on the subscription. */
  localTests: Schema.optionalKey(Schema.Boolean),
});
export type ImprovementState = typeof ImprovementState.Type;

export interface SkillImprovementHost<E> {
  readonly load: Effect.Effect<ImprovementState | undefined, E>;
  readonly store: (state: ImprovementState) => Effect.Effect<void, E>;
  readonly now: Effect.Effect<number>;
  readonly readSkill: (
    project: ProjectId,
    name: string,
  ) => Effect.Effect<SkillSnapshot | undefined, E>;
  readonly replaceSkill: (
    project: ProjectId,
    before: SkillSnapshot,
    after: SkillSnapshot,
    canReplace?: () => boolean,
  ) => Effect.Effect<boolean | "canceled", E>;
  readonly readiness: (
    project: ProjectId,
    local: boolean,
  ) => Effect.Effect<
    | {
        readonly idle: boolean;
        readonly billing: "subscription" | "local" | "api" | "unknown";
        readonly usedPercent: ReadonlyArray<number | null>;
      }
    | undefined,
    E
  >;
  readonly evidence: (
    project: ProjectId,
    name: string,
  ) => Effect.Effect<ReadonlyArray<SkillImprovementEvidence>, E>;
  readonly cases: (
    project: ProjectId,
    skill: string,
    pinned?: readonly string[],
  ) => Effect.Effect<ReadonlyArray<ReplayCase>, E>;
  readonly prepareTrial: (startsRound: boolean) => Effect.Effect<boolean, E>;
  readonly propose: (input: {
    readonly project: ProjectId;
    readonly speed: "standard";
    readonly skill: SavedSkillText;
    readonly evidence: ReadonlyArray<SkillImprovementEvidence>;
    readonly writerInstructions?: string;
    readonly visibleCases: ReadonlyArray<ReplayCase>;
  }) => Effect.Effect<
    | {
        readonly instructions: string;
        readonly evidenceIds: ReadonlyArray<string>;
        readonly summary?: string;
      }
    | undefined,
    E
  >;
  readonly initialWriter?: SavedSkillText;
  readonly screen?: (input: {
    readonly before: string;
    readonly after: string;
    readonly evidence: ReadonlyArray<SkillImprovementEvidence>;
  }) => Effect.Effect<boolean, E>;
  readonly replay: (input: {
    readonly speed: "standard";
    readonly project: ProjectId;
    readonly task: ReplayCase;
    readonly skill: SavedSkillText;
    readonly attempt: number;
  }) => Effect.Effect<
    { readonly checks: ImprovementChecks } & Pick<RunResult, "reason" | "detail">,
    E
  >;
}

const RUNS_PER_WEEK = 40;
export const MINUTES_PER_RUN = 5;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_EDIT = 1_200;
const MAX_USED_PERCENT = 80;
const runsPerWeek = (state: ImprovementState) => state.runsPerWeek ?? RUNS_PER_WEEK;
const INITIAL: ImprovementState = { mode: "off", nextId: 1, launches: [], versions: [] };
const decodeSkill = Schema.decodeUnknownOption(SavedSkillText);
const sameSkill = (a: SkillSnapshot | undefined, b: SkillSnapshot) =>
  a?.name === b.name &&
  a.description === b.description &&
  a.instructions === b.instructions &&
  (b.fileContents === undefined || a.fileContents === b.fileContents);

function entry({
  before: _before,
  after: _after,
  caseIds: _cases,
  automaticUndo: _undo,
  keptAt: _keptAt,
  records: _records,
  wins: _wins,
  family: _family,
  source: _source,
  writerId: _writerId,
  challenger: _challenger,
  gateNumber: _gateNumber,
  monitoredCaseIds: _monitored,
  seenEvidenceIds: _seen,
  ...result
}: Version) {
  return { ...result, ...changedLines(_before.instructions, _after.instructions) };
}

function smallEdit(before: string, after: string) {
  let start = 0;
  let end = 0;
  const sharedLength = Math.min(before.length, after.length);
  while (start < sharedLength && before[start] === after[start]) start++;
  while (end < sharedLength - start && before.at(-end - 1) === after.at(-end - 1)) end++;
  const length = Math.max(before.length, after.length) - start - end;
  return length > 0 && length <= MAX_EDIT;
}

export const makeSkillImprovement = Effect.fn("SkillImprovement.make")(function* <E>(
  host: SkillImprovementHost<E>,
) {
  const lock = yield* Semaphore.make(1);
  let offRequests = 0;
  let askRequests = 0;
  let active: { stop: Deferred.Deferred<void>; started: boolean } | undefined;
  const stop = Effect.suspend(() =>
    active ? Deferred.succeed(active.stop, undefined).pipe(Effect.asVoid) : Effect.void,
  );
  const withTrial = <A>(work: Effect.Effect<A, E>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        active = { stop: yield* Deferred.make<void>(), started: false };
        return yield* work.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              active = undefined;
            }),
          ),
        );
      }),
    );
  const stopped = Effect.suspend(() =>
    active ? Deferred.isDone(active.stop) : Effect.succeed(false),
  );
  const turningOff = () => offRequests > 0;
  const load = host.load.pipe(Effect.map((state) => state ?? INITIAL));

  const replaceVersion = (state: ImprovementState, version: Version) =>
    host.store({
      ...state,
      versions: state.versions.map((current) => (current.id === version.id ? version : current)),
    });

  const currentWriter = (state: ImprovementState, project: ProjectId) =>
    state.writers?.find(({ projectId, status }) => projectId === project && status === "kept");
  const pendingWriter = (state: ImprovementState, project: ProjectId) =>
    state.writers?.find(({ projectId, status }) => projectId === project && status === "waiting");
  const updateWriter = (state: ImprovementState, writer: WriterVersion) => ({
    ...state,
    writers: (state.writers ?? []).map((item) => (item.id === writer.id ? writer : item)),
  });
  const discardWriterPair = (state: ImprovementState, writer: WriterVersion) => {
    const { context: _context, ...rest } = writer;
    return updateWriter(state, { ...rest, pairs: rest.pairs.slice(0, -1) });
  };
  const discardChild = (state: ImprovementState, version: Version) => {
    const writer = pendingWriter(state, version.projectId);
    return writer?.id === version.writerId && writer ? discardWriterPair(state, writer) : state;
  };
  const gradeWriter = (
    state: ImprovementState,
    version: Version,
    verdict: "kept" | "refused" | "not-proven",
  ): ImprovementState => {
    const writer = pendingWriter(state, version.projectId);
    if (!writer || writer.id !== version.writerId) return state;
    if ((version.examSize ?? 0) < MIN_EXAM_TASKS) return discardWriterPair(state, writer);
    const pair = writer.pairs.at(-1);
    if (!pair) return state;
    const completed = {
      ...pair,
      ...(version.challenger
        ? { challenger: verdict === "kept" }
        : { baseline: verdict === "kept" }),
    };
    const pairs = [...writer.pairs.slice(0, -1), completed];
    const result = writerResult(pairs, Number(writer.id));
    const status =
      result.total < minimumWriterPairs(Number(writer.id))
        ? "waiting"
        : result.verdict !== "kept"
          ? "dropped"
          : state.mode === "automatic" && askRequests === 0
            ? "kept"
            : "ready";
    const { context, ...rest } = writer;
    return updateWriter(state, {
      ...rest,
      pairs,
      status,
      ...(completed.baseline === undefined || completed.challenger === undefined
        ? context === undefined
          ? {}
          : { context }
        : {}),
    });
  };

  const sameFamily = (a: Version, b: Pick<Version, "name" | "projectId">) =>
    a.name === b.name && a.projectId === b.projectId;

  const rankFamily = (state: ImprovementState, version: Version) => {
    const versions = state.versions.map((item) => (item.id === version.id ? version : item));
    const members = new Set(
      familyMembers(
        versions.flatMap((item) =>
          sameFamily(item, version) && item.family
            ? [
                {
                  id: item.id,
                  wins: item.wins ?? [],
                  uses: versions.filter(({ parentId }) => parentId === item.id).length,
                },
              ]
            : [],
        ),
      ),
    );
    return host.store({
      ...state,
      versions: versions.map((item) =>
        sameFamily(item, version) && item.family && !members.has(item.id)
          ? { ...item, family: false }
          : item,
      ),
    });
  };

  // Persist intent before touching the skill so an interrupted write can be reconciled.
  const finish = Effect.fn("SkillImprovement.finish")(function* (
    state: ImprovementState,
    version: Version,
    recovery = false,
  ) {
    const undo = version.status === "reverting";
    const before = undo ? version.after : version.before;
    const after = undo ? version.before : version.after;
    const alreadyChanged =
      recovery && sameSkill(yield* host.readSkill(version.projectId, version.name), after);
    const canReplace = () => {
      if (undo && !version.automaticUndo) return true;
      if (turningOff() || state.mode === "off") return false;
      return !(undo && active && Deferred.isDoneUnsafe(active.stop));
    };
    const changed = alreadyChanged
      ? true
      : !canReplace()
        ? "canceled"
        : yield* host.replaceSkill(version.projectId, before, after, canReplace);
    if (changed === "canceled") {
      const paused = {
        ...version,
        status: undo ? "kept" : "ready",
        automaticUndo: false,
      } as const;
      yield* replaceVersion(state, paused);
      return paused;
    }
    const status = !changed
      ? "superseded"
      : !undo
        ? "kept"
        : version.automaticUndo
          ? "reverted"
          : "undone";
    const completed: Version = {
      ...version,
      status,
      ...(status === "kept" ? { keptAt: yield* host.now, family: true } : {}),
      ...(undo ? { family: false } : {}),
    };
    yield* status === "kept" ? rankFamily(state, completed) : replaceVersion(state, completed);
    return completed;
  });

  const recover = Effect.gen(function* () {
    const state = yield* load;
    const pending = state.versions.find(
      ({ status }) => status === "applying" || status === "reverting",
    );
    if (pending) {
      yield* finish(state, pending, true);
      return yield* load;
    }
    return state;
  });

  const transition = Effect.fn("SkillImprovement.transition")(function* (
    state: ImprovementState,
    version: Version,
    status: "applying" | "reverting",
    automaticUndo = false,
  ) {
    const pending = { ...version, status, automaticUndo };
    yield* replaceVersion(state, pending);
    const completed = yield* finish(state, pending);
    return (
      completed.status === (status === "applying" ? "kept" : "undone") ||
      completed.status === "reverted"
    );
  });

  const setMode = (mode: SkillImprovementMode) =>
    Effect.suspend(() => {
      if (mode === "off") offRequests++;
      if (mode === "ask") askRequests++;
      return (mode === "off" ? stop : Effect.void).pipe(
        Effect.andThen(
          lock.withPermits(1)(
            Effect.gen(function* () {
              const state = yield* recover;
              yield* host.store({ ...state, mode });
            }),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (mode === "off") offRequests--;
            if (mode === "ask") askRequests--;
          }),
        ),
      );
    });

  const change = (settings: Partial<ImprovementState>) =>
    lock.withPermits(1)(
      recover.pipe(Effect.flatMap((state) => host.store({ ...state, ...settings }))),
    );
  const setTests = (allowed: boolean) =>
    (allowed ? Effect.void : stop).pipe(Effect.andThen(change({ tests: allowed })));
  const setImproveWriter = (improveWriter: boolean) => change({ improveWriter });
  const setLocalTests = (localTests: boolean) => stop.pipe(Effect.andThen(change({ localTests })));

  const available = (project: ProjectId) =>
    load.pipe(
      // Without tests nothing uses the subscription.
      Effect.flatMap(({ localTests, tests }) =>
        host.readiness(project, localTests === true || !tests),
      ),
      Effect.map(
        (state) =>
          state !== undefined &&
          state.idle &&
          (state.billing === "local" ||
            (state.billing === "subscription" &&
              state.usedPercent.length > 0 &&
              state.usedPercent.every(
                (used) => used !== null && used >= 0 && used < MAX_USED_PERCENT,
              ))),
      ),
    );

  const launch = Effect.fn("SkillImprovement.launch")(function* <A>(
    project: ProjectId,
    work: () => Effect.Effect<A, E>,
  ) {
    const state = yield* load;
    const now = yield* host.now;
    const launches = state.launches.filter((at) => at > now - WEEK);
    if (
      turningOff() ||
      (yield* stopped) ||
      state.mode === "off" ||
      !state.tests ||
      launches.length >= runsPerWeek(state) ||
      !(yield* available(project))
    )
      return undefined;
    const round = active;
    if (!round) return undefined;
    const stopWaiting = Deferred.await(round.stop);
    const prepared = yield* Effect.raceFirst(
      host.prepareTrial(!round.started),
      stopWaiting.pipe(Effect.as(false)),
    );
    if (!prepared) return undefined;
    if (turningOff() || (yield* stopped) || !(yield* available(project))) return undefined;
    yield* host.store({ ...state, launches: [...launches, now] });
    if (turningOff() || (yield* stopped) || !(yield* available(project))) return undefined;
    round.started = true;
    const task = work().pipe(Effect.timeoutOption(`${MINUTES_PER_RUN} minutes`));
    const result = yield* Effect.raceFirst(task, stopWaiting.pipe(Effect.as(Option.none<A>())));
    return Option.getOrUndefined(result);
  });

  const hasBudget = (state: ImprovementState, now: number, count: number) =>
    state.launches.filter((at) => at > now - WEEK).length + count <= runsPerWeek(state);

  const playPair = Effect.fn("SkillImprovement.playPair")(function* (
    version: Version,
    task: ReplayCase,
    attempt: number,
  ) {
    if (!hasBudget(yield* load, yield* host.now, 2)) return;
    const replay = (skill: SavedSkillText) =>
      launch(version.projectId, () =>
        host.replay({
          project: version.projectId,
          task,
          attempt,
          speed: "standard",
          skill: {
            name: skill.name,
            description: skill.description,
            instructions: skill.instructions,
          },
        }),
      );
    const first = yield* replay(attempt === 1 ? version.before : version.after);
    if (first === undefined) return;
    const second = yield* replay(attempt === 1 ? version.after : version.before);
    if (second === undefined) return;
    return attempt === 1
      ? pairChecks(first.checks, second.checks)
      : pairChecks(second.checks, first.checks);
  });

  /** One source for a whole test: past work if there is enough, otherwise made-up faults. */
  const selectCases = Effect.fn("SkillImprovement.selectCases")(function* (
    project: ProjectId,
    name: string,
    after?: number,
  ) {
    if (!(yield* load).tests) return [];
    const all = yield* host.cases(project, name);
    const unique = [...new Map(all.map((task) => [task.id, task])).values()].filter(
      ({ finishedAt }) => after === undefined || (finishedAt !== undefined && finishedAt > after),
    );
    const from = (source: ReplayCase["source"]) =>
      unique.filter((task) => task.source === source).slice(0, 40);
    const past = from("past");
    const madeUp = after === undefined ? from("made-up") : [];
    return past.length >= MIN_TASKS || madeUp.length < MIN_TASKS ? past : madeUp;
  });

  const outcomeOf = (checks: ImprovementChecks): RunOutcome => {
    const outcomes = Object.values(checks);
    return outcomes.length === 0 || outcomes.includes("unavailable")
      ? "unavailable"
      : outcomes.includes("failed")
        ? "failed"
        : "passed";
  };

  /** Runs one test to its end, or until the limit. The next call goes on where it stopped. */
  const assess = Effect.fn("SkillImprovement.assess")(function* (
    version: Version,
    tasks: ReadonlyArray<ReplayCase>,
  ) {
    const alone = (yield* load).alone ?? {};
    const key = (id: string) => `${version.projectId.length}:${version.projectId}${id}`;
    const started = tasks.map(({ id }): TaskRecord => {
      const known = alone[key(id)];
      return (
        version.records?.find((record) => record.id === id) ?? {
          id,
          ...(known === undefined ? {} : { alone: known === 1 ? "passed" : "failed" }),
        }
      );
    });
    let attempt = 0;
    const result = yield* runTrial({
      records: started,
      run: Effect.fn("SkillImprovement.runTask")(function* (id, change) {
        const task = tasks.find((item) => item.id === id)!;
        const { name, description, instructions } = change ? version.after : version.before;
        const result = yield* launch(version.projectId, () =>
          host.replay({
            project: version.projectId,
            task,
            attempt: ++attempt,
            speed: "standard",
            skill: { name, description, instructions },
          }),
        );
        if (!result) return;
        const { checks, ...note } = result;
        return { ...note, outcome: outcomeOf(checks) };
      }),
      save: Effect.fn("SkillImprovement.saveRuns")(function* (records) {
        const current = yield* load;
        const known = records.flatMap(({ id, alone }) =>
          alone === "passed" || alone === "failed"
            ? [[key(id), alone === "passed" ? 1 : 0] as const]
            : [],
        );
        yield* replaceVersion(
          {
            ...current,
            alone: Object.fromEntries(
              [...Object.entries(current.alone ?? {}), ...known].slice(-255),
            ),
          },
          { ...version, records },
        );
      }),
    });
    if (!result) return;
    const { records } = result;
    if (turningOff() || (yield* stopped)) return;
    if (result.why === "blocked" && !version.writerId) {
      // Nothing was tested, so the change keeps its place and can be tried again.
      const { records: _runs, ...rest } = version;
      const reason = records.findLast(({ notes }) => notes)?.notes?.at(-1)?.reason;
      const blocked: Version = { ...rest, ...(reason ? { problem: reason } : {}) };
      yield* replaceVersion(yield* load, blocked);
      return entry(blocked);
    }
    const verdict =
      result.verdict === "helped" ? "kept" : result.verdict === "harmed" ? "refused" : "not-proven";
    const tested: Version = {
      ...version,
      ...countPairs(records),
      records,
      wins: records.flatMap(({ id, pair }) =>
        pair?.candidate === "passed" && !tasks.find((task) => task.id === id)?.hidden ? [id] : [],
      ),
      verdict,
      examSize: tasks.length,
      ...(tasks[0] ? { testedOn: tasks[0].source } : {}),
      ...(result.why === "too-easy" ? { tooEasy: true } : {}),
      // The result informs. The person decides, unless the change broke work.
      status: version.writerId ? "tested" : verdict === "refused" ? "dropped" : "ready",
    };
    const graded = gradeWriter(yield* load, tested, verdict);
    yield* replaceVersion(graded, tested);
    return entry(tested);
  });

  const round = Effect.fn("SkillImprovement.round")(function* (project: ProjectId, name: string) {
    const state = yield* recover;
    if (turningOff() || state.mode === "off" || !(yield* available(project))) return;
    if (state.versions.some(({ status }) => status === "ready" || status === "waiting")) return;
    const now = yield* host.now;
    if (!host.screen && !hasBudget(state, now, 3)) return;
    const before = yield* host.readSkill(project, name);
    if (!before) return;
    const experimental = state.improveWriter ? pendingWriter(state, project) : undefined;
    const context = experimental?.context;
    if (context && context.name !== name) return;
    if (
      experimental &&
      context &&
      (!sameSkill(before, context.before) || state.nextId !== context.gateNumber)
    ) {
      yield* host.store(discardWriterPair(state, experimental));
      return;
    }
    const latest = currentWriter(state, project);
    const pinned = context && (yield* host.cases(project, name, context.taskIds));
    const frozen =
      context && pinned
        ? context.taskIds.flatMap((id) => pinned.find((task) => task.id === id) ?? [])
        : undefined;
    if (experimental && context && frozen?.length !== context.taskIds.length) {
      yield* host.store(discardWriterPair(state, experimental));
      return;
    }
    const fresh =
      experimental && (frozen ? frozen : yield* selectCases(project, name, experimental.createdAt));
    const writer = fresh && fresh.length >= MIN_EXAM_TASKS ? experimental : undefined;
    const tasks = writer && fresh ? fresh : yield* selectCases(project, name);
    const examSize = tasks.length;
    const evidence = context?.evidence ?? (yield* host.evidence(project, name)).slice(0, 12);
    const previous = state.versions.find(
      ({ projectId, name: target }) => projectId === project && target === name,
    );
    if (
      !evidence.length ||
      (!context &&
        previous &&
        evidence.every(({ id }) =>
          (previous.seenEvidenceIds ?? previous.evidence.map((old) => old.id)).includes(id),
        ))
    )
      return;
    if (
      host.initialWriter &&
      state.improveWriter &&
      !experimental &&
      !(state.writers ?? []).some(
        (item) => item.projectId === project && item.status === "ready",
      ) &&
      previous?.verdict === "kept" &&
      !(state.writers ?? []).some(
        (item) => item.projectId === project && evidence.every(({ id }) => item.seen.includes(id)),
      )
    ) {
      const previousInstructions = latest?.instructions ?? host.initialWriter.instructions;
      const draft = yield* host.propose({
        project,
        speed: "standard",
        skill: { ...host.initialWriter, instructions: previousInstructions },
        evidence,
        visibleCases: [],
      });
      if (
        draft &&
        smallEdit(previousInstructions, draft.instructions) &&
        changesOneRule(previousInstructions, draft.instructions) &&
        respectsTrialRules(previousInstructions, draft.instructions) &&
        draft.evidenceIds.length > 0 &&
        draft.evidenceIds.every((id) => evidence.some((item) => item.id === id)) &&
        !(
          host.screen &&
          !(yield* host.screen({
            before: previousInstructions,
            after: draft.instructions,
            evidence,
          }))
        ) &&
        !turningOff() &&
        !(yield* stopped)
      ) {
        const current = yield* load;
        yield* host.store({
          ...current,
          nextId: current.nextId + 1,
          writers: [
            {
              id: String(current.nextId),
              projectId: project,
              name: host.initialWriter.name,
              ...(latest ? { parentId: latest.id } : {}),
              depth: (latest?.depth ?? 0) + 1,
              instructions: draft.instructions,
              previous: previousInstructions,
              summary: (draft.summary ?? draft.instructions)
                .replace(/[\r\n]+/gu, " ")
                .slice(0, 180),
              status: "waiting",
              createdAt: now,
              pairs: [],
              seen: evidence.map(({ id }) => id),
            },
            ...(current.writers ?? []),
          ],
        });
      }
    }
    const trialContext = context ?? {
      name,
      before,
      taskIds: tasks.map(({ id }) => id),
      evidence,
      gateNumber: (yield* load).nextId + 1,
    };
    const tail = writer?.pairs.at(-1);
    const newPair =
      tail === undefined || (tail.baseline !== undefined && tail.challenger !== undefined);
    const pair = newPair
      ? { fresh: true, challengerFirst: (yield* Random.nextIntBetween(0, 2)) === 0 }
      : tail;
    const challenger =
      pair.baseline === undefined && pair.challenger === undefined
        ? pair.challengerFirst
        : pair.challenger === undefined;
    const writerInstructions = writer
      ? challenger
        ? writer.instructions
        : writer.previous
      : latest?.instructions;
    const failedChild = Effect.gen(function* () {
      if (!writer || turningOff() || (yield* stopped)) return;
      const state = yield* load;
      const recorded = {
        ...writer,
        context: trialContext,
        seen: [...new Set([...writer.seen, ...evidence.map(({ id }) => id)])],
        pairs: newPair ? [...writer.pairs, pair] : writer.pairs,
      };
      const updated = updateWriter(state, recorded);
      const id = String(state.nextId);
      const failed: Version = {
        id,
        projectId: project,
        name,
        before,
        after: before,
        caseIds: [],
        evidence,
        baseline: 0,
        candidate: 0,
        status: "dropped",
        verdict: "not-proven",
        examSize,
        seenEvidenceIds: evidence.map(({ id }) => id),
        writerId: writer.id,
        gateNumber: trialContext.gateNumber,
        challenger,
      };
      const graded = gradeWriter(updated, failed, "not-proven");
      yield* host.store({
        ...graded,
        nextId: state.nextId + 1,
        versions: [failed, ...graded.versions],
      });
      return entry(failed);
    });
    const relatives = state.versions.filter(
      (version) =>
        version.family &&
        sameFamily(version, {
          projectId: project,
          name,
        }),
    );
    const picked = selectFamilyParent(
      relatives.map((version) => ({
        version,
        id: version.id,
        wins: version.wins ?? [],
        uses: state.versions.filter(({ parentId }) => parentId === version.id).length,
      })),
      tasks.filter(({ hidden }) => !hidden).map(({ id }) => id),
    )?.version;
    const parent = writer ? before : (picked?.after ?? before);
    const sibling =
      picked &&
      relatives.find(
        (version) =>
          version.id !== picked.id &&
          version.source === picked.source &&
          version.parentId === picked.parentId,
      );
    const merged =
      picked?.source !== undefined && sibling
        ? mergeRules(picked.source, picked.after.instructions, sibling.after.instructions)
        : undefined;
    const useMerge =
      writer === undefined &&
      merged !== undefined &&
      merged !== before.instructions &&
      state.versions.every(
        (version) =>
          !sameFamily(version, { projectId: project, name }) ||
          version.after.instructions !== merged,
      );
    const propose = () =>
      host.propose({
        project,
        speed: "standard",
        skill: {
          name: before.name,
          description: before.description,
          instructions: parent.instructions,
        },
        evidence,
        visibleCases: tasks.filter((task) => !task.hidden),
        ...(writerInstructions === undefined ? {} : { writerInstructions }),
      });
    const proposal = useMerge
      ? {
          instructions: merged,
          evidenceIds: evidence.map(({ id }) => id),
          summary: "Combine two rules.",
        }
      : yield* host.screen ? propose() : launch(project, propose);
    if (!proposal) return yield* failedChild;
    const cited = evidence.filter(({ id }) => proposal.evidenceIds.includes(id));
    if (
      !cited.length ||
      proposal.evidenceIds.some((id) => !evidence.some((item) => item.id === id))
    )
      return yield* failedChild;
    const decoded = decodeSkill({
      name: before.name,
      description: before.description,
      instructions: proposal.instructions,
    });
    if (
      decoded._tag === "None" ||
      decoded.value.instructions === before.instructions ||
      !respectsTrialRules(parent.instructions, decoded.value.instructions) ||
      (!useMerge &&
        (!smallEdit(parent.instructions, decoded.value.instructions) ||
          !changesOneRule(parent.instructions, decoded.value.instructions)))
    )
      return yield* failedChild;
    const after = decoded.value;
    if (
      host.screen &&
      !(yield* host.screen({
        before: before.instructions,
        after: after.instructions,
        evidence: cited,
      }))
    )
      return yield* failedChild;
    if (turningOff() || (yield* stopped)) return;
    const current = yield* load;
    const summary = proposal.summary?.trim();
    const version: Version = {
      id: String(current.nextId),
      projectId: project,
      name,
      before,
      after,
      caseIds: tasks.map(({ id }) => id),
      // Fox looks for tasks only when tests are allowed.
      ...(state.tests ? { examSize } : {}),
      source: parent.instructions,
      ...(writer ? { writerId: writer.id, gateNumber: trialContext.gateNumber, challenger } : {}),
      ...(picked ? { parentId: picked.id, depth: (picked.depth ?? 0) + 1 } : { depth: 0 }),
      evidence: cited,
      ...(summary && summary.length <= 180 && !/[\r\n]/u.test(summary) ? { summary } : {}),
      seenEvidenceIds: evidence.map(({ id }) => id),
      baseline: 0,
      candidate: 0,
      status: "waiting",
    };
    yield* host.store({
      ...current,
      nextId: current.nextId + 1,
      versions: [version, ...current.versions],
      ...(writer
        ? {
            writers: updateWriter(current, {
              ...writer,
              context: trialContext,
              seen: [...new Set([...writer.seen, ...evidence.map(({ id }) => id)])],
              pairs: newPair ? [...writer.pairs, pair] : writer.pairs,
            }).writers!,
          }
        : {}),
    });
    return current.mode === "automatic" && current.tests && tasks.length >= MIN_TASKS
      ? ((yield* assess(version, tasks)) ?? entry(version))
      : entry(version);
  }, withTrial);

  const tryProposal = Effect.fn("SkillImprovement.tryProposal")(function* (id: string) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    if (
      state.mode === "off" ||
      !state.tests ||
      turningOff() ||
      version?.status !== "waiting" ||
      !hasBudget(state, yield* host.now, 2) ||
      !(yield* available(version.projectId))
    )
      return;
    if (!sameSkill(yield* host.readSkill(version.projectId, version.name), version.before)) {
      yield* replaceVersion(discardChild(state, version), { ...version, status: "superseded" });
      return;
    }
    const { name, projectId } = version;
    const started =
      version.records && version.caseIds.length > 0
        ? yield* host.cases(projectId, name, version.caseIds)
        : [];
    const pinned = version.caseIds.flatMap(
      (caseId) => started.find(({ id }) => id === caseId) ?? [],
    );
    const goesOn = pinned.length > 0 && pinned.length === version.caseIds.length;
    const tasks = goesOn ? pinned : yield* selectCases(projectId, name);
    const { records, problem: _problem, ...rest } = version;
    const next = {
      ...rest,
      ...(goesOn && records ? { records } : {}),
      caseIds: tasks.map(({ id }) => id),
      examSize: tasks.length,
    };
    yield* replaceVersion(yield* load, next);
    return tasks.length < MIN_TASKS ? entry(next) : yield* assess(next, tasks);
  }, withTrial);

  const keep = Effect.fn("SkillImprovement.keep")(function* (id: string) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    const writer = state.writers?.find((item) => item.id === id);
    if (turningOff() || state.mode === "off") return false;
    if (writer?.status === "ready") {
      yield* host.store(updateWriter(state, { ...writer, status: "kept" }));
      return true;
    }
    if (version?.status !== "ready" && version?.status !== "waiting") return false;
    return yield* transition(state, version, "applying");
  }, withTrial);

  const drop = Effect.fn("SkillImprovement.drop")(function* (id: string) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    const writer = state.writers?.find((item) => item.id === id);
    if (writer?.status === "ready" || writer?.status === "waiting") {
      yield* host.store(updateWriter(state, { ...writer, status: "dismissed" }));
      return true;
    }
    if (version?.status !== "ready" && version?.status !== "waiting") return false;
    yield* replaceVersion(discardChild(state, version), { ...version, status: "dismissed" });
    return true;
  }, lock.withPermits(1));
  const undo = Effect.fn("SkillImprovement.undo")(function* (id: string) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    const writer = state.writers?.find((item) => item.id === id);
    if (writer?.status === "kept" && currentWriter(state, writer.projectId)?.id === id) {
      yield* host.store(updateWriter(state, { ...writer, status: "undone" }));
      return true;
    }
    if (version?.status !== "kept") return false;
    const latest = state.versions.find(
      (other) =>
        other.name === version.name &&
        other.projectId === version.projectId &&
        other.status === "kept",
    );
    if (latest?.id !== id) return false;
    return yield* transition(state, version, "reverting");
  }, lock.withPermits(1));

  const monitor = Effect.fn("SkillImprovement.monitor")(function* (
    project: ProjectId,
    name: string,
  ) {
    const state = yield* recover;
    const version = state.versions.find(
      (item) => item.projectId === project && item.name === name && item.status === "kept",
    );
    if (!version || turningOff() || state.mode === "off" || !(yield* available(project)))
      return false;
    const now = yield* host.now;
    if (!hasBudget(state, now, 4)) return false;
    if (!sameSkill(yield* host.readSkill(project, name), version.after)) return false;
    const seen = [...version.caseIds, ...(version.monitoredCaseIds ?? [])];
    if (version.keptAt === undefined) return false;
    const task = (yield* selectCases(project, name, version.keptAt)).find(
      ({ id }) => !seen.includes(id),
    );
    if (!task) return false;
    const pair = yield* playPair(version, task, 1);
    if (!pair || pair.baseline === "unavailable") return false;
    const repeat = lostTask(pair) ? yield* playPair(version, task, 2) : undefined;
    if (turningOff() || (yield* stopped) || (lostTask(pair) && !repeat)) return false;
    const current = yield* load;
    const tested = {
      ...version,
      monitoredCaseIds: [...(version.monitoredCaseIds ?? []), task.id],
    };
    if (repeat && lostTask(repeat)) return yield* transition(current, tested, "reverting", true);
    yield* replaceVersion(current, tested);
    return false;
  }, withTrial);

  return {
    setMode,
    setTests,
    setImproveWriter,
    setLocalTests,
    stop,
    isRunning: () => active !== undefined,
    tryProposal,
    round,
    keep,
    drop,
    undo,
    monitor,
    writerInstructions: (project: ProjectId) =>
      load.pipe(Effect.map((state) => currentWriter(state, project)?.instructions)),
    view: Effect.suspend(() =>
      Effect.all([active === undefined ? lock.withPermits(1)(recover) : load, host.now]).pipe(
        Effect.map(([state, now]) => ({ ...state, now })),
        Effect.map(({ mode, versions, writers, now, ...state }) => ({
          mode,
          tests: {
            allowed: state.tests === true,
            improveWriter: state.improveWriter === true,
            local: state.localTests === true,
            minutesPerRun: MINUTES_PER_RUN,
            runsPerWeek: state.runsPerWeek ?? RUNS_PER_WEEK,
            usedThisWeek: state.launches.filter((at) => at > now - WEEK).length,
          },
          entries: [
            ...versions.map(entry),
            ...(writers ?? []).map(
              ({ id, projectId, name, summary, status, depth, parentId, pairs }) => {
                const result = writerResult(pairs, Number(id));
                return {
                  id,
                  projectId,
                  name,
                  summary,
                  status,
                  depth,
                  writer: true,
                  ...(parentId === undefined ? {} : { parentId }),
                  evidence: [],
                  ...result,
                };
              },
            ),
          ].sort((a, b) => Number(b.id) - Number(a.id)),
        })),
      ),
    ),
  };
});
