// oxlint-disable-next-line effecttsgo/node-builtin-import -- A stable ID in the pure ledger update.
import * as NodeCrypto from "node:crypto";

import { SkillImprovementEvidence } from "@t3tools/contracts/savedSkills";
import * as Schema from "effect/Schema";

import type { LearningCheck } from "./improvementEvidence.ts";
import { CHANCE, MIN_TASKS, RUNS_PER_TRIAL } from "./trialDecision.ts";

const day = 86_400_000;
const expiry = 90 * day;
const limit = 30;
/** The samples after which the test of a rule ends, so that many looks do not pass chance off as an effect. */
const MOST_SAMPLES = 64;
export const lessonDailyLimit = 5;

const LessonEffect = Schema.Literals(["insufficient", "helped", "no-effect", "harmful"]);
const Sample = Schema.Struct({
  threadId: Schema.String,
  runId: Schema.optionalKey(Schema.String),
  given: Schema.Boolean,
  failed: Schema.Boolean,
});
const Fact = Schema.Struct({ id: Schema.String, kind: SkillImprovementEvidence.fields.kind });
const Source = Schema.Struct({
  threadId: Schema.String,
  runId: Schema.String,
  evidenceId: Schema.String,
  facts: Schema.optionalKey(Schema.Array(Fact)),
});
const Note = Schema.String.check(Schema.isPattern(/^g:[\da-f]+$/u));

const Lesson = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  text: Schema.String,
  command: Schema.String,
  sources: Schema.Array(Source),
  writer: Schema.String,
  createdAt: Schema.Number,
  seenAt: Schema.Number,
  samples: Schema.Array(Sample),
  effect: LessonEffect,
  /** The person turned it on. Fox never does this itself. */
  on: Schema.optionalKey(Schema.Boolean),
  /** Passed on past tasks. Only such a rule is copied to fox-db. */
  tested: Schema.optionalKey(Schema.Literal(true)),
  /** Removed by the person, or by Fox as harmful. Stays here so that Fox does not learn it again. */
  disabled: Schema.Boolean,
  note: Schema.optionalKey(Note),
  publishing: Schema.optionalKey(Schema.Literal(true)),
});
export type Lesson = typeof Lesson.Type;

const Observation = Schema.Struct({
  projectId: Schema.String,
  command: Schema.String,
  source: Source,
  at: Schema.Number,
});

export const Ledger = Schema.Struct({
  lessons: Schema.Array(Lesson),
  removed: Schema.Array(
    Schema.Struct({
      projectId: Schema.String,
      note: Note,
      lesson: Schema.optionalKey(Schema.String),
    }),
  ),
  observations: Schema.Array(Observation),
  abandoned: Schema.optionalKey(Schema.Array(Lesson)),
  facts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        projectId: Schema.String,
        threadId: Schema.String,
        runId: Schema.String,
        facts: Schema.Array(Fact),
      }),
    ),
  ),
  date: Schema.Number,
  attempts: Schema.Number,
});
export type Ledger = typeof Ledger.Type;
export const emptyLedger = (): Ledger => ({
  lessons: [],
  removed: [],
  observations: [],
  date: -1,
  attempts: 0,
});

export interface LearningCandidate {
  readonly id: string;
  readonly kind: "lesson" | "skill-change" | "writer-instruction" | "lesson-order";
  readonly projectId: string;
  readonly parent: string | null;
  readonly text: string;
  readonly evidence: ReadonlyArray<typeof Source.Type>;
  readonly measured: {
    readonly given: number;
    readonly givenFailures: number;
    readonly heldOut: number;
    readonly heldOutFailures: number;
    readonly effect: typeof LessonEffect.Type;
  };
}

export function counts(samples: Lesson["samples"]) {
  const given = samples.filter((sample) => sample.given);
  const held = samples.filter((sample) => !sample.given);
  return {
    given: given.length,
    givenFailures: given.filter((sample) => sample.failed).length,
    heldOut: held.length,
    heldOutFailures: held.filter((sample) => sample.failed).length,
  };
}

function gain(stats: ReturnType<typeof counts>) {
  return stats.given < 3 || stats.heldOut < 2
    ? undefined
    : stats.heldOutFailures / stats.heldOut - stats.givenFailures / stats.given;
}

export const toCandidate = (lesson: Lesson): LearningCandidate => ({
  id: lesson.id,
  kind: "lesson",
  projectId: lesson.projectId,
  parent: lesson.writer,
  text: lesson.text,
  evidence: lesson.sources,
  measured: { ...counts(lesson.samples), effect: lesson.effect },
});

/** Fisher's exact test: how often chance alone puts at least these `failures` in the worse group. */
function byChance(failures: number, size: number, otherFailures: number, otherSize: number) {
  const choose = (from: number, take: number) => {
    let ways = 1;
    for (let index = 0; index < take; index++) ways = (ways * (from - index)) / (index + 1);
    return take > from ? 0 : ways;
  };
  const all = failures + otherFailures;
  let tail = 0;
  for (let count = failures; count <= Math.min(all, size); count++)
    tail += choose(size, count) * choose(otherSize, all - count);
  return tail / choose(size + otherSize, all);
}

function judge(lesson: Lesson, samples: Lesson["samples"]): Lesson["effect"] {
  if (samples.length < MIN_TASKS) return "insufficient";
  // A look after every chat would take chance for an effect sooner or later.
  if (samples.length % MIN_TASKS !== 0) return lesson.effect;
  const { given, givenFailures, heldOut, heldOutFailures } = counts(samples);
  if (byChance(heldOutFailures, heldOut, givenFailures, given) <= CHANCE) return "helped";
  if (byChance(givenFailures, given, heldOutFailures, heldOut) <= CHANCE) return "harmful";
  return samples.length >= RUNS_PER_TRIAL ? "no-effect" : "insufficient";
}

function value(lesson: Lesson) {
  return gain(counts(lesson.samples)) ?? 0;
}

/** Queues the copy in fox-db for deletion. */
function withdraw(state: Ledger, lesson: Lesson): Ledger {
  if (lesson.note === undefined && !lesson.publishing) return state;
  const { note: _note, publishing: _publishing, ...rest } = lesson;
  return {
    ...state,
    lessons: state.lessons.map((item) => (item.id === lesson.id ? rest : item)),
    ...(lesson.publishing && lesson.note === undefined
      ? { abandoned: [...(state.abandoned ?? []), lesson] }
      : {}),
    removed:
      lesson.note === undefined
        ? state.removed
        : [...state.removed, { projectId: lesson.projectId, note: lesson.note, lesson: lesson.id }],
  };
}

function remove(state: Ledger, lesson: Lesson): Ledger {
  const next = withdraw(state, lesson);
  return {
    ...next,
    observations: next.observations.filter(
      ({ projectId, command }) => projectId !== lesson.projectId || command !== lesson.command,
    ),
    lessons: next.lessons.filter(({ id }) => id !== lesson.id),
  };
}

/** Only a tested rule in use has a copy in fox-db. Earlier releases copied every rule. */
export const settleLessons = (state: Ledger): Ledger =>
  state.lessons.filter(({ tested, disabled }) => !tested || disabled).reduce(withdraw, state);

export const isRemoving = (state: Ledger, id: string) =>
  state.removed.some(({ lesson }) => lesson === id) ||
  (state.abandoned ?? []).some((lesson) => lesson.id === id);

export function expireLessons(state: Ledger, now: number): Ledger {
  return state.lessons
    .filter(({ seenAt, disabled }) => !disabled && now - seenAt >= expiry)
    .reduce(remove, state);
}

export function actOnLesson(
  state: Ledger,
  id: string,
  action: "use" | "disable" | "forget",
  now: number,
): Ledger {
  const lesson = state.lessons.find((item) => item.id === id);
  if (lesson === undefined) return state;
  if (action === "forget") return remove(state, lesson);
  if (action === "use" && !lesson.disabled && lesson.on) return state;
  const next = action === "disable" ? withdraw(state, lesson) : state;
  return {
    ...next,
    lessons: next.lessons.map((item) =>
      item.id !== id
        ? item
        : action === "use"
          ? { ...item, on: true, disabled: false, samples: [], effect: "insufficient", seenAt: now }
          : { ...item, on: false, disabled: true },
    ),
  };
}

export function saveLesson(
  state: Ledger,
  draft: {
    readonly projectId: string;
    readonly check: LearningCheck;
    readonly source: typeof Source.Type;
    readonly text: string;
    readonly writer: string;
  },
  now: number,
): Ledger {
  const current = expireLessons(state, now);
  const local = current.lessons.filter(({ projectId }) => projectId === draft.projectId);
  const previous = local.find(({ command }) => command === draft.check.command);
  if (previous) {
    if (previous.sources.some(({ runId }) => runId === draft.source.runId)) return current;
    return {
      ...current,
      lessons: current.lessons.map((lesson) =>
        lesson.id === previous.id
          ? {
              ...lesson,
              seenAt: now,
              sources: [...lesson.sources.slice(-7), draft.source],
            }
          : lesson,
      ),
    };
  }
  const active = local.filter(({ disabled }) => !disabled);
  // A rule that the person turned on is theirs to remove.
  const weakest =
    active.length < limit
      ? undefined
      : active
          .filter(({ on }) => !on)
          .toSorted((a, b) => value(a) - value(b) || a.seenAt - b.seenAt)[0];
  if (active.length >= limit && !weakest) return current;
  const next = weakest ? remove(current, weakest) : current;
  const id = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([draft.projectId, draft.source.runId, draft.check.command]))
    .digest("hex")
    .slice(0, 24);
  return {
    ...next,
    lessons: [
      ...next.lessons,
      {
        id,
        projectId: draft.projectId,
        text: draft.text,
        command: draft.check.command,
        sources: [draft.source],
        writer: draft.writer,
        createdAt: now,
        seenAt: now,
        samples: [],
        effect: "insufficient",
        disabled: false,
      },
    ],
  };
}

export interface LessonOffer {
  readonly lesson: Lesson;
  readonly given: boolean;
}

function fits(command: string, prompt: string) {
  const file = command.startsWith("node --test ") ? command.slice("node --test ".length) : null;
  const normalized = prompt.toLowerCase().replace(/\bnpm\s+run\s+test\b/gu, "npm test");
  const tokens = new Set(normalized.match(/[\w./-]+/gu));
  return (
    normalized.includes(command.toLowerCase()) ||
    (file !== null &&
      (tokens.has(file.toLowerCase()) || tokens.has(file.split("/").at(-1)?.toLowerCase() ?? "")))
  );
}

export function offerLessons(
  state: Ledger,
  projectId: string,
  prompt: string,
  now: number,
  random = Math.random,
  match: "exact" | "unmatched" = "exact",
): ReadonlyArray<LessonOffer> {
  return state.lessons
    .filter(
      (lesson) =>
        lesson.projectId === projectId &&
        lesson.on === true &&
        !lesson.disabled &&
        now - lesson.seenAt < expiry &&
        fits(lesson.command, prompt) === (match === "exact"),
    )
    .toSorted((a, b) => value(b) - value(a) || b.seenAt - a.seenAt)
    .slice(0, 3)
    .map((lesson) => ({ lesson, given: random() >= (value(lesson) < 0 ? 0.5 : 0.25) }));
}

export function recordLessonOutcome(
  state: Ledger,
  offers: ReadonlyArray<LessonOffer>,
  threadId: string,
  checks: ReadonlyArray<LearningCheck>,
  now: number,
  rollbackRunId?: string,
  runId?: string,
): Ledger {
  return settleLessons({
    ...state,
    lessons: state.lessons.map((lesson) => {
      if (lesson.disabled || !lesson.on) return lesson;
      const offer = offers.find((entry) => entry.lesson.id === lesson.id);
      const check = checks.find(({ command }) => command === lesson.command);
      const previous = lesson.samples.find((sample) => sample.threadId === threadId);
      const rollback =
        previous !== undefined && previous.runId === rollbackRunId && rollbackRunId !== undefined;
      const samples = rollback
        ? lesson.samples.map((sample) =>
            sample === previous ? { ...sample, failed: true } : sample,
          )
        : previous || !offer || !check
          ? undefined
          : lesson.samples.length >= MOST_SAMPLES
            ? lesson.samples
            : [
                ...lesson.samples,
                {
                  threadId,
                  given: offer.given,
                  failed: check.firstFailed,
                  ...(runId === undefined ? {} : { runId }),
                },
              ];
      if (samples === undefined) return lesson;
      if (samples === lesson.samples) return { ...lesson, seenAt: now };
      const effect = judge(lesson, samples);
      return { ...lesson, samples, effect, disabled: effect === "harmful", seenAt: now };
    }),
  });
}

export function reserveLessonAttempt(state: Ledger, now: number) {
  const date = Math.floor(now / day);
  const attempts = state.date === date ? state.attempts : 0;
  return attempts >= lessonDailyLimit ? undefined : { ...state, date, attempts: attempts + 1 };
}
