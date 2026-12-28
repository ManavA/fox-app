import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SkillImprovementEntry,
  type SkillImprovementEvidence,
  SkillImprovementMode,
  SavedSkillText,
} from "@t3tools/contracts/savedSkills";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  compareImprovementAttempts,
  type ImprovementAttempt,
  type ImprovementChecks,
} from "./improvementChecks.ts";

export interface ReplayCase {
  readonly id: string;
  readonly hidden: boolean;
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
});
type Version = typeof Version.Type;
export const ImprovementState = Schema.Struct({
  mode: SkillImprovementMode,
  nextId: Schema.Number,
  launches: Schema.Array(Schema.Number),
  versions: Schema.Array(Version),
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
  readonly cases: (project: ProjectId) => Effect.Effect<ReadonlyArray<ReplayCase>, E>;
  readonly prepareTrial: (startsRound: boolean) => Effect.Effect<boolean, E>;
  readonly propose: (input: {
    readonly project: ProjectId;
    readonly speed: "standard";
    readonly skill: SavedSkillText;
    readonly evidence: ReadonlyArray<SkillImprovementEvidence>;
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
const ATTEMPTS_PER_CASE = 2;
const REPLAY_LAUNCHES = CASES_PER_TRIAL * ATTEMPTS_PER_CASE * 2;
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
      ...(status === "kept" ? { keptAt: yield* host.now } : {}),
    };
    yield* replaceVersion(state, completed);
    return completed;
  });

  const recover = Effect.gen(function* () {
    const state = yield* load;
    const pending = state.versions.find(
      ({ status }) => status === "applying" || status === "reverting",
    );
    if (!pending) return state;
    yield* finish(state, pending, true);
    return yield* load;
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

  const pairedChecks = Effect.fn("SkillImprovement.pairedChecks")(function* (
    project: ProjectId,
    tasks: ReadonlyArray<ReplayCase>,
    before: SavedSkillText,
    after: SavedSkillText,
  ) {
    let total = 0;
    let baseline = 0;
    let candidate = 0;
    let regression = false;
    let repeatableGain = false;
    let repeatableRegression = false;
    for (const task of tasks) {
      const attempts: ImprovementAttempt[] = [];
      for (let attempt = 1; attempt <= ATTEMPTS_PER_CASE; attempt++) {
        const replay = (skill: SavedSkillText) =>
          launch(project, () =>
            host.replay({
              project,
              task,
              skill: {
                name: skill.name,
                description: skill.description,
                instructions: skill.instructions,
              },
              attempt,
              speed: "standard",
            }),
          );
        const first = yield* replay(attempt === 1 ? before : after);
        if (first === undefined) return undefined;
        const second = yield* replay(attempt === 1 ? after : before);
        if (second === undefined) return undefined;
        attempts.push(
          attempt === 1
            ? { baseline: first, candidate: second }
            : { baseline: second, candidate: first },
        );
      }
      const result = compareImprovementAttempts(attempts);
      if (!result) return null;
      total += Object.keys(attempts[0]!.baseline).length * attempts.length;
      baseline += result.baseline;
      candidate += result.candidate;
      regression ||= result.regression;
      repeatableGain ||= task.hidden && result.repeatableGain;
      repeatableRegression ||= result.repeatableRegression;
    }
    return { total, baseline, candidate, regression, repeatableGain, repeatableRegression };
  });

  const selectCases = Effect.fn("SkillImprovement.selectCases")(function* (
    project: ProjectId,
    excluded: ReadonlyArray<string> = [],
    after?: number,
  ) {
    const tasks = (yield* host.cases(project)).filter(
      ({ id, finishedAt }) =>
        !excluded.includes(id) &&
        (after === undefined || (finishedAt !== undefined && finishedAt > after)),
    );
    const hidden = tasks.find((task) => task.hidden);
    const visible = [
      ...new Map(
        tasks
          .filter((task) => !task.hidden && task.id !== hidden?.id)
          .map((task) => [task.id, task]),
      ).values(),
    ].slice(0, CASES_PER_TRIAL - 1);
    return hidden && visible.length === CASES_PER_TRIAL - 1 ? [...visible, hidden] : undefined;
  });

  const hasBudget = (state: ImprovementState, now: number, count: number) =>
    state.launches.filter((at) => at > now - WEEK).length + count <= MAX_LAUNCHES;

  const assess = Effect.fn("SkillImprovement.assess")(function* (
    version: Version,
    tasks: ReadonlyArray<ReplayCase>,
    automatic: boolean,
  ) {
    const result = yield* pairedChecks(version.projectId, tasks, version.before, version.after);
    if (result === undefined || turningOff() || (yield* stopped)) return;
    if (result === null) {
      const dropped = { ...version, status: "dropped" } as const;
      yield* replaceVersion(yield* load, dropped);
      return entry(dropped);
    }
    if (automatic && !(yield* available(version.projectId))) return;
    const ready = !result.regression && result.repeatableGain && result.candidate > result.baseline;
    const current = yield* load;
    const tested: Version = {
      ...version,
      total: result.total,
      baseline: result.baseline,
      candidate: result.candidate,
      status: !ready ? "dropped" : automatic ? "applying" : "ready",
      automaticApply: ready && automatic,
    };
    yield* replaceVersion(current, tested);
    return entry(tested.status === "applying" ? yield* finish(current, tested) : tested);
  });

  const round = Effect.fn("SkillImprovement.round")(function* (project: ProjectId, name: string) {
    const state = yield* recover;
    if (turningOff() || state.mode === "off" || !(yield* available(project))) return;
    if (state.versions.some(({ status }) => status === "ready" || status === "waiting")) return;
    const now = yield* host.now;
    if (!hasBudget(state, now, REPLAY_LAUNCHES + 1)) return;
    const before = yield* host.readSkill(project, name);
    if (!before) return;
    const tasks = yield* selectCases(project);
    if (!tasks) return;
    const evidence = (yield* host.evidence(project, name)).slice(0, 12);
    const previous = state.versions.find(
      ({ projectId, name: target }) => projectId === project && target === name,
    );
    if (
      !evidence.length ||
      (previous &&
        evidence.every(({ id }) =>
          (previous.seenEvidenceIds ?? previous.evidence.map((old) => old.id)).includes(id),
        ))
    )
      return;
    const proposal = yield* launch(project, () =>
      host.propose({
        project,
        speed: "standard",
        skill: {
          name: before.name,
          description: before.description,
          instructions: before.instructions,
        },
        evidence,
        visibleCases: tasks.filter((task) => !task.hidden),
      }),
    );
    if (!proposal) return;
    const cited = evidence.filter(({ id }) => proposal.evidenceIds.includes(id));
    if (
      !cited.length ||
      proposal.evidenceIds.some((id) => !evidence.some((item) => item.id === id))
    )
      return;
    const decoded = decodeSkill({
      name: before.name,
      description: before.description,
      instructions: proposal.instructions,
    });
    if (decoded._tag === "None" || !smallEdit(before.instructions, decoded.value.instructions))
      return;
    const after = decoded.value;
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
      !hasBudget(state, yield* host.now, REPLAY_LAUNCHES) ||
      !(yield* available(version.projectId))
    )
      return;
    if (!sameSkill(yield* host.readSkill(version.projectId, version.name), version.before)) {
      yield* replaceVersion(state, { ...version, status: "superseded" });
      return;
    }
    const availableCases = yield* host.cases(version.projectId);
    const tasks = version.caseIds.map((caseId) =>
      availableCases.find((task) => task.id === caseId),
    );
    if (tasks.length !== CASES_PER_TRIAL || tasks.some((task) => task === undefined)) {
      const unavailable = { ...version, status: "dropped" } as const;
      yield* replaceVersion(state, unavailable);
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
    if (turningOff() || state.mode === "off" || version?.status !== "ready") return false;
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
            if (version?.status !== "ready" && version?.status !== "waiting") return false;
            yield* replaceVersion(state, { ...version, status: "dismissed" });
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
    if (!hasBudget(state, now, REPLAY_LAUNCHES)) return false;
    if (!sameSkill(yield* host.readSkill(project, name), version.after)) return false;
    const seen = [...version.caseIds, ...(version.monitoredCaseIds ?? [])];
    if (version.keptAt === undefined) return false;
    const tasks = yield* selectCases(project, seen, version.keptAt);
    if (!tasks) return false;
    const result = yield* pairedChecks(project, tasks, version.before, version.after);
    if (!result || turningOff() || (yield* stopped)) return false;
    const current = yield* load;
    const tested = {
      ...version,
      monitoredCaseIds: [...(version.monitoredCaseIds ?? []), ...tasks.map(({ id }) => id)],
    };
    if (result.repeatableRegression) return yield* transition(current, tested, "reverting", true);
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
    view: Effect.suspend(() =>
      (active === undefined ? lock.withPermits(1)(recover) : load).pipe(
        Effect.map(({ mode, versions }) => ({
          mode,
          entries: versions.map(entry),
        })),
      ),
    ),
  };
});
