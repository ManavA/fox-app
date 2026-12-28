import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SkillImprovementEntry,
  type SkillImprovementEvidence,
  SkillImprovementMode,
  SavedSkillText,
} from "@t3tools/contracts/savedSkills";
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
}

const Version = Schema.Struct({
  ...SkillImprovementEntry.fields,
  before: SavedSkillText,
  after: SavedSkillText,
  caseIds: Schema.Array(Schema.String),
  automaticUndo: Schema.optionalKey(Schema.Boolean),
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
  ) => Effect.Effect<SavedSkillText | undefined, E>;
  readonly replaceSkill: (
    project: ProjectId,
    before: SavedSkillText,
    after: SavedSkillText,
  ) => Effect.Effect<boolean, E>;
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
  readonly propose: (input: {
    readonly project: ProjectId;
    readonly speed: "standard";
    readonly skill: SavedSkillText;
    readonly evidence: ReadonlyArray<SkillImprovementEvidence>;
    readonly visibleCases: ReadonlyArray<ReplayCase>;
  }) => Effect.Effect<
    { readonly instructions: string; readonly evidenceIds: ReadonlyArray<string> } | undefined,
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
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_EDIT = 1_200;
const MAX_USED_PERCENT = 80;
const INITIAL: ImprovementState = { mode: "off", nextId: 1, launches: [], versions: [] };
const decodeSkill = Schema.decodeUnknownOption(SavedSkillText);
const sameSkill = (a: SavedSkillText | undefined, b: SavedSkillText) =>
  a?.name === b.name && a.description === b.description && a.instructions === b.instructions;

function entry({
  before: _before,
  after: _after,
  caseIds: _cases,
  automaticUndo: _undo,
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
    if (!undo && !alreadyChanged && (turningOff() || state.mode === "off")) {
      const paused = { ...version, status: "ready" } as const;
      yield* replaceVersion(state, paused);
      return paused;
    }
    const changed = alreadyChanged || (yield* host.replaceSkill(version.projectId, before, after));
    const status = !changed
      ? "superseded"
      : !undo
        ? "kept"
        : version.automaticUndo
          ? "reverted"
          : "undone";
    const completed: Version = { ...version, status };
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
    const pending = { ...version, status, automaticUndo };
    yield* replaceVersion(state, pending);
    const completed = yield* finish(state, pending);
    return (
      completed.status === "kept" ||
      completed.status === "undone" ||
      completed.status === "reverted"
    );
  });

  const setMode = (mode: SkillImprovementMode) =>
    Effect.suspend(() => {
      if (mode === "off") offRequests++;
      return lock
        .withPermits(1)(
          Effect.gen(function* () {
            const state = yield* recover;
            yield* host.store({ ...state, mode });
          }),
        )
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (mode === "off") offRequests--;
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
      state.mode === "off" ||
      launches.length >= MAX_LAUNCHES ||
      !(yield* available(project))
    )
      return undefined;
    yield* host.store({ ...state, launches: [...launches, now] });
    if (turningOff()) return undefined;
    const result = yield* work().pipe(Effect.timeoutOption("2 minutes"));
    return Option.getOrUndefined(result);
  });

  const pairedChecks = Effect.fn("SkillImprovement.pairedChecks")(function* (
    project: ProjectId,
    tasks: ReadonlyArray<ReplayCase>,
    before: SavedSkillText,
    after: SavedSkillText,
  ) {
    let baseline = 0;
    let candidate = 0;
    let regression = false;
    let repeatableGain = false;
    let repeatableRegression = false;
    for (const task of tasks) {
      const attempts: ImprovementAttempt[] = [];
      for (const attempt of [1, 2]) {
        const replay = (skill: SavedSkillText) =>
          launch(project, () => host.replay({ project, task, skill, attempt, speed: "standard" }));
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
      if (!result) return undefined;
      baseline += result.baseline;
      candidate += result.candidate;
      regression ||= result.regression;
      repeatableGain ||= task.hidden && result.repeatableGain;
      repeatableRegression ||= result.repeatableRegression;
    }
    return { baseline, candidate, regression, repeatableGain, repeatableRegression };
  });

  const selectCases = Effect.fn("SkillImprovement.selectCases")(function* (project: ProjectId) {
    const tasks = yield* host.cases(project);
    const hidden = tasks.find((task) => task.hidden);
    const visible = tasks.find((task) => !task.hidden && task.id !== hidden?.id);
    return hidden && visible ? [visible, hidden] : undefined;
  });

  const round = Effect.fn("SkillImprovement.round")(function* (project: ProjectId, name: string) {
    const state = yield* recover;
    if (turningOff() || state.mode === "off" || !(yield* available(project))) return;
    if (state.versions.some(({ status }) => status === "ready")) return;
    const now = yield* host.now;
    if (state.launches.filter((at) => at > now - WEEK).length + 9 > MAX_LAUNCHES) return;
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
      (previous && evidence.every(({ id }) => previous.evidence.some((old) => old.id === id)))
    )
      return;
    const proposal = yield* launch(project, () =>
      host.propose({
        project,
        speed: "standard",
        skill: before,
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
    const decoded = decodeSkill({ ...before, instructions: proposal.instructions });
    if (decoded._tag === "None" || !smallEdit(before.instructions, decoded.value.instructions))
      return;
    const after = decoded.value;
    const result = yield* pairedChecks(project, tasks, before, after);
    if (!result || turningOff()) return;
    const ready = !result.regression && result.repeatableGain && result.candidate > result.baseline;
    const current = yield* load;
    const automatic = ready && current.mode === "automatic" && !turningOff();
    const version: Version = {
      id: String(current.nextId),
      projectId: project,
      name,
      before,
      after,
      caseIds: tasks.map(({ id }) => id),
      evidence: cited,
      baseline: result.baseline,
      candidate: result.candidate,
      status: automatic ? "applying" : ready ? "ready" : "dropped",
    };
    const next = {
      ...current,
      nextId: current.nextId + 1,
      versions: [version, ...current.versions],
    };
    yield* host.store(next);
    return entry(automatic ? yield* finish(next, version) : version);
  }, lock.withPermits(1));

  const keep = Effect.fn("SkillImprovement.keep")(function* (id: string) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    if (turningOff() || state.mode === "off" || version?.status !== "ready") return false;
    return yield* transition(state, version, "applying");
  }, lock.withPermits(1));

  const drop = Effect.fn("SkillImprovement.drop")(function* (id: string) {
    const state = yield* recover;
    const version = state.versions.find((item) => item.id === id);
    if (version?.status !== "ready") return false;
    yield* replaceVersion(state, { ...version, status: "dropped" });
    return true;
  }, lock.withPermits(1));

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
    if (state.launches.filter((at) => at > now - WEEK).length + 8 > MAX_LAUNCHES) return false;
    if (!sameSkill(yield* host.readSkill(project, name), version.after)) return false;
    const tasks = yield* selectCases(project);
    if (!tasks) return false;
    const result = yield* pairedChecks(project, tasks, version.before, version.after);
    if (!result?.repeatableRegression || turningOff()) return false;
    return yield* transition(yield* load, version, "reverting", true);
  }, lock.withPermits(1));

  return {
    setMode,
    round,
    keep,
    drop,
    undo,
    monitor,
    view: lock.withPermits(1)(
      recover.pipe(
        Effect.map(({ mode, versions }) => ({
          mode,
          entries: versions.map(entry),
        })),
      ),
    ),
  };
});
