import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SkillImprovementEntry,
  SkillImprovementEvidence,
  SkillImprovementMode,
  SavedSkillText,
} from "@t3tools/contracts/savedSkills";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  changesOneRule,
  familyMembers,
  mergeRules,
  selectFamilyParent,
} from "./improvementFamily.ts";
import { WriterPair, writerResult } from "./improvementWriter.ts";
import type { ImprovementChecks } from "./improvementChecks.ts";
import {
  improvementGate,
  lostTask,
  MIN_EXAM_TASKS,
  minimumWriterPairs,
  pairChecks,
  respectsTrialRules,
} from "./improvementGate.ts";

const outcome = Schema.Literals(["failed", "passed", "unavailable"]);
const Pair = Schema.Struct({
  baseline: outcome,
  candidate: outcome,
  lostCheck: Schema.optionalKey(Schema.Boolean),
});
const TrialTask = Schema.Struct({
  ...Pair.fields,
  repeat: Schema.optionalKey(Pair),
  excluded: Schema.optionalKey(Schema.Boolean),
  baselineMs: Schema.Number,
  candidateMs: Schema.Number,
});

export interface ReplayCase {
  readonly id: string;
  readonly hidden: boolean;
  readonly exam?: boolean;
  readonly checks?: number;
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
  automaticApply: Schema.optionalKey(Schema.Boolean),
  keptAt: Schema.optionalKey(Schema.Number),
  trial: Schema.optionalKey(Schema.Array(TrialTask)),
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
  unassisted: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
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
  readonly readiness: (project: ProjectId) => Effect.Effect<
    | {
        readonly idle: boolean;
        readonly billing: "subscription" | "api" | "unknown";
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
  readonly unassisted?: (task: ReplayCase) => Effect.Effect<ImprovementChecks, E>;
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
  }) => Effect.Effect<ImprovementChecks, E>;
}

const MAX_LAUNCHES = 18;
const CASES_PER_TRIAL = 3;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_EDIT = 1_200;
const MAX_USED_PERCENT = 80;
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
  automaticApply: _apply,
  keptAt: _keptAt,
  trial: _trial,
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
  return result;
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
  const dismissals = new Map<string, number>();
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
    const automatic = undo ? version.automaticUndo : version.automaticApply;
    const canReplace = () => {
      if (undo && !automatic) return true;
      if (turningOff() || state.mode === "off") return false;
      if (automatic && active && Deferred.isDoneUnsafe(active.stop)) return false;
      return (
        undo ||
        !automatic ||
        (state.mode === "automatic" && askRequests === 0 && !dismissals.has(version.id))
      );
    };
    const changed = alreadyChanged
      ? true
      : !canReplace() || (!undo && automatic && !(yield* available(version.projectId)))
        ? "canceled"
        : yield* host.replaceSkill(version.projectId, before, after, canReplace);
    if (changed === "canceled") {
      const paused = {
        ...version,
        status: undo ? "kept" : "ready",
        automaticApply: false,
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
    if (
      !state.versions.some(({ status, verdict }) => status === "ready" && verdict === undefined)
    ) {
      return state;
    }
    const migrated: ImprovementState = {
      ...state,
      versions: state.versions.map((version) =>
        version.status === "ready" && version.verdict === undefined
          ? { ...version, status: "dropped", verdict: "not-proven" }
          : version,
      ),
    };
    yield* host.store(migrated);
    return migrated;
  });

  const transition = Effect.fn("SkillImprovement.transition")(function* (
    state: ImprovementState,
    version: Version,
    status: "applying" | "reverting",
    automaticUndo = false,
  ) {
    const pending = { ...version, status, automaticUndo, automaticApply: false };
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

  const available = (project: ProjectId) =>
    host
      .readiness(project)
      .pipe(
        Effect.map(
          (state) =>
            state !== undefined &&
            state.idle &&
            state.billing === "subscription" &&
            state.usedPercent.length > 0 &&
            state.usedPercent.every(
              (used) => used !== null && used >= 0 && used < MAX_USED_PERCENT,
            ),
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
      launches.length >= MAX_LAUNCHES ||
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
    const task = work().pipe(Effect.timeoutOption("2 minutes"));
    const result = yield* Effect.raceFirst(task, stopWaiting.pipe(Effect.as(Option.none<A>())));
    return Option.getOrUndefined(result);
  });

  const hasBudget = (state: ImprovementState, now: number, count: number) =>
    state.launches.filter((at) => at > now - WEEK).length + count <= MAX_LAUNCHES;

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
    const start = yield* host.now;
    const first = yield* replay(attempt === 1 ? version.before : version.after);
    const middle = yield* host.now;
    if (first === undefined) return;
    const second = yield* replay(attempt === 1 ? version.after : version.before);
    const end = yield* host.now;
    if (second === undefined) return;
    return attempt === 1
      ? { ...pairChecks(first, second), baselineMs: middle - start, candidateMs: end - middle }
      : { ...pairChecks(second, first), baselineMs: end - middle, candidateMs: middle - start };
  });

  const selectCases = Effect.fn("SkillImprovement.selectCases")(function* (
    project: ProjectId,
    excluded: ReadonlyArray<string> = [],
    after?: number,
  ) {
    const all = yield* host.cases(project);
    const unique = [...new Map(all.map((task) => [task.id, task])).values()];
    const exam = unique.filter(({ exam }) => exam);
    const suitable = (task: ReplayCase) =>
      !excluded.includes(task.id) &&
      (after === undefined || (task.finishedAt !== undefined && task.finishedAt > after));
    const tasks = (
      exam.length >= MIN_EXAM_TASKS ? exam : unique.filter(({ exam }) => !exam)
    ).filter(suitable);
    const visible = tasks.filter(({ hidden }) => !hidden);
    const cheap = visible.toSorted((a, b) => (a.checks ?? 1) - (b.checks ?? 1)).slice(0, 2);
    const sampled = new Set(cheap.map(({ id }) => id));
    const hidden = tasks.filter((task) => task.hidden);
    return {
      examSize: exam.filter(suitable).length,
      tasks:
        exam.length >= MIN_EXAM_TASKS
          ? [...cheap, ...visible.filter(({ id }) => !sampled.has(id)), ...hidden]
          : [...visible.slice(0, CASES_PER_TRIAL - 1), ...hidden.slice(0, 1)],
    };
  });

  const canUseTask = Effect.fn("SkillImprovement.canUseTask")(function* (
    project: ProjectId,
    task: ReplayCase,
  ) {
    const run = host.unassisted;
    if (!task.exam || !run) return true;
    const key = `${project.length}:${project}${task.id}`;
    let count = (yield* load).unassisted?.[key] ?? 0;
    while (count >= 0 && count < 3) {
      const checks = yield* launch(project, () => run(task));
      if (!checks) return undefined;
      const values = Object.values(checks);
      count =
        !values.length || values.includes("unavailable")
          ? -2
          : values.includes("failed")
            ? -1
            : count + 1;
      const current = yield* load;
      const attempts = Object.fromEntries(Object.entries(current.unassisted ?? {}).slice(-255));
      yield* host.store({ ...current, unassisted: { ...attempts, [key]: count } });
    }
    return count === -1;
  });

  const assess = Effect.fn("SkillImprovement.assess")(function* (
    version: Version,
    tasks: ReadonlyArray<ReplayCase>,
    automatic: boolean,
  ) {
    const trial = [...(version.trial ?? [])];
    const scored = () => trial.filter(({ excluded }) => !excluded);
    const limits = () => ({
      candidate: version.gateNumber ?? Number(version.id),
      examSize: (version.examSize ?? 0) - trial.filter(({ excluded }) => excluded).length,
      baselineMs: trial.reduce((sum, pair) => sum + pair.baselineMs, 0),
      candidateMs: trial.reduce((sum, pair) => sum + pair.candidateMs, 0),
    });
    const saveTrial = Effect.fn("SkillImprovement.saveTrial")(function* () {
      yield* replaceVersion(yield* load, { ...version, trial: [...trial] });
    });
    for (const [index, task] of tasks.entries()) {
      let pair = trial[index];
      if (pair === undefined) {
        const usable = yield* canUseTask(version.projectId, task);
        if (usable === undefined) return;
        pair = usable
          ? yield* playPair(version, task, 1)
          : {
              excluded: true,
              baseline: "unavailable",
              candidate: "unavailable",
              baselineMs: 0,
              candidateMs: 0,
            };
        if (!pair) return;
        trial[index] = pair;
        yield* saveTrial();
      }
      if (pair.excluded && limits().examSize < MIN_EXAM_TASKS) {
        const recorded = (yield* host.cases(version.projectId)).filter(({ exam }) => !exam);
        const fallback = [
          ...recorded.filter(({ hidden }) => !hidden).slice(0, 2),
          ...recorded.filter(({ hidden }) => hidden).slice(0, 1),
        ];
        const next: Version = {
          ...version,
          caseIds: fallback.map(({ id }) => id),
          examSize: limits().examSize,
          trial: [],
          ...(fallback.length === 0 ? { status: "dropped", verdict: "not-proven" } : {}),
        };
        const current = yield* load;
        yield* replaceVersion(fallback.length ? current : discardChild(current, version), next);
        return fallback.length ? undefined : entry(next);
      }
      if (lostTask(pair) && pair.repeat === undefined) {
        const repeat = yield* playPair(version, task, 2);
        if (!repeat) return;
        trial[index] = {
          ...pair,
          repeat,
          baselineMs: pair.baselineMs + repeat.baselineMs,
          candidateMs: pair.candidateMs + repeat.candidateMs,
        };
        yield* saveTrial();
      }
      if (improvementGate(scored(), limits()) === "refused") break;
      if (
        scored().length >= 2 &&
        scored()
          .slice(0, 2)
          .every(
            ({ baseline, candidate }) => baseline === "unavailable" || candidate === "unavailable",
          )
      )
        break;
    }
    if (turningOff() || (yield* stopped)) return;
    const measured = improvementGate(scored(), limits());
    const hiddenGain = trial.some(
      ({ excluded, baseline, candidate }, index) =>
        !excluded && baseline === "failed" && candidate === "passed" && tasks[index]?.hidden,
    );
    const verdict = measured === "kept" && !hiddenGain ? "not-proven" : measured;
    const current = yield* load;
    const tested: Version = {
      ...version,
      trial,
      wins: trial.flatMap(({ candidate, excluded }, index) =>
        candidate === "passed" && !excluded && tasks[index] && !tasks[index].hidden
          ? [tasks[index].id]
          : [],
      ),
      verdict,
      examSize: limits().examSize,
      total: scored().length,
      baseline: trial.filter(({ baseline }) => baseline === "passed").length,
      candidate: trial.filter(({ candidate }) => candidate === "passed").length,
      status:
        verdict !== "kept"
          ? "dropped"
          : version.writerId
            ? "tested"
            : automatic
              ? "applying"
              : "ready",
      automaticApply: verdict === "kept" && !version.writerId && automatic,
    };
    const graded = gradeWriter(current, tested, verdict);
    yield* replaceVersion(graded, tested);
    return entry(tested.status === "applying" ? yield* finish(graded, tested) : tested);
  });

  const round = Effect.fn("SkillImprovement.round")(function* (project: ProjectId, name: string) {
    const state = yield* recover;
    if (turningOff() || state.mode === "off" || !(yield* available(project))) return;
    if (state.versions.some(({ status }) => status === "ready" || status === "waiting")) return;
    const now = yield* host.now;
    if (!hasBudget(state, now, 3)) return;
    const before = yield* host.readSkill(project, name);
    if (!before) return;
    const experimental = pendingWriter(state, project);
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
    const pinned = context && (yield* host.cases(project, context.taskIds));
    const frozen =
      context && pinned
        ? context.taskIds.flatMap((id) => pinned.find((task) => task.id === id) ?? [])
        : undefined;
    if (experimental && context && frozen?.length !== context.taskIds.length) {
      yield* host.store(discardWriterPair(state, experimental));
      return;
    }
    const fresh =
      experimental &&
      (frozen
        ? { tasks: frozen, examSize: frozen.length }
        : yield* selectCases(project, [], experimental.createdAt));
    const writer = fresh && fresh.examSize >= MIN_EXAM_TASKS ? experimental : undefined;
    const { tasks, examSize } = writer && fresh ? fresh : yield* selectCases(project);
    if (!tasks.length) return;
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
      examSize,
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
    return current.mode === "automatic"
      ? ((yield* assess(version, tasks, true)) ?? entry(version))
      : entry(version);
  }, withTrial);

  const tryProposal = Effect.fn("SkillImprovement.tryProposal")(function* (id: string) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    if (
      state.mode === "off" ||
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
    const availableCases = yield* host.cases(version.projectId, version.caseIds);
    const tasks = version.caseIds.map((caseId) =>
      availableCases.find((task) => task.id === caseId),
    );
    if (version.examSize === undefined || tasks.some((task) => task === undefined)) {
      const unavailable = { ...version, status: "dropped", verdict: "not-proven" } as const;
      yield* replaceVersion(discardChild(state, version), unavailable);
      return entry(unavailable);
    }
    return yield* assess(
      version,
      tasks.filter((task) => task !== undefined),
      state.mode === "automatic",
    );
  }, withTrial);

  const keep = Effect.fn("SkillImprovement.keep")(function* (id: string, automatic = false) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    const writer = state.writers?.find((item) => item.id === id);
    if (turningOff() || state.mode === "off") return false;
    if (writer?.status === "ready") {
      yield* host.store(updateWriter(state, { ...writer, status: "kept" }));
      return true;
    }
    if (version?.status !== "ready" || version.verdict !== "kept") return false;
    if (!automatic) return yield* transition(state, version, "applying");
    if (state.mode !== "automatic" || !(yield* available(version.projectId))) return false;
    const pending = { ...version, status: "applying", automaticApply: true } as const;
    yield* replaceVersion(state, pending);
    return (yield* finish(state, pending)).status === "kept";
  }, withTrial);

  const drop = Effect.fn("SkillImprovement.drop")(function* (id: string) {
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => dismissals.set(id, (dismissals.get(id) ?? 0) + 1)),
      () =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            const state = yield* recover;
            const version = state.versions.find((item) => item.id === id);
            const writer = state.writers?.find((item) => item.id === id);
            if (writer?.status === "ready" || writer?.status === "waiting") {
              yield* host.store(updateWriter(state, { ...writer, status: "dismissed" }));
              return true;
            }
            if (version?.status !== "ready" && version?.status !== "waiting") return false;
            yield* replaceVersion(discardChild(state, version), {
              ...version,
              status: "dismissed",
            });
            return true;
          }),
        ),
      () =>
        Effect.sync(() => {
          const remaining = (dismissals.get(id) ?? 1) - 1;
          if (remaining === 0) dismissals.delete(id);
          else dismissals.set(id, remaining);
        }),
    );
  });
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
    const { tasks } = yield* selectCases(project, seen, version.keptAt);
    const task = tasks[0];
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
      (active === undefined ? lock.withPermits(1)(recover) : load).pipe(
        Effect.map(({ mode, versions, writers }) => ({
          mode,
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
