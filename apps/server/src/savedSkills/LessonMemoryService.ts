import { lessonRelevanceRequest } from "../decisionEngine/requests.ts";
import type { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { SavedSkillError, type SkillImprovementEvidence } from "@t3tools/contracts/savedSkills";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import type { LearningCheck } from "./improvementEvidence.ts";
import {
  actOnLesson,
  emptyLedger,
  expireLessons,
  isRemoving,
  Ledger,
  offerLessons,
  recordLessonOutcome,
  reserveLessonAttempt,
  saveLesson,
  settleLessons,
  toCandidate,
  counts,
  type LearningCandidate,
  type Lesson,
  type LessonOffer,
} from "./lessonMemory.ts";
import { createLessonWriter } from "./lessonWriting.ts";

export interface LessonSession {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly checks: ReadonlyArray<LearningCheck>;
  readonly undone: boolean;
  readonly evidence?: ReadonlyArray<Pick<SkillImprovementEvidence, "id" | "kind">>;
}

const filesError = (cause: unknown) => new SavedSkillError({ reason: "files", cause });
const LedgerJson = Schema.fromJsonString(Ledger);
const readLedger = Schema.decodeUnknownEffect(LedgerJson);
const writeLedger = Schema.encodeEffect(LedgerJson);

export class LessonMemoryService extends Context.Service<
  LessonMemoryService,
  {
    readonly enable: (enabled: boolean) => Effect.Effect<void>;
    readonly hints: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly prompt: string;
    }) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly text: string }>>;
    readonly observe: (
      input: LessonSession,
      readWriter: Effect.Effect<string | undefined>,
      idle: Effect.Effect<boolean>,
    ) => Effect.Effect<void, SavedSkillError>;
    readonly lessons: Effect.Effect<
      ReadonlyArray<
        Lesson & {
          readonly on: boolean;
          readonly removing: boolean;
          readonly uses: ReturnType<typeof counts>;
        }
      >
    >;
    readonly candidates: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<LearningCandidate>>;
    readonly act: (
      id: string,
      action: "use" | "disable" | "forget",
    ) => Effect.Effect<void, SavedSkillError>;
    readonly model: Effect.Effect<string | null | undefined>;
    readonly test: Effect.Effect<void>;
    /** Lets the next sync try fox-db again at once. */
    readonly retry: Effect.Effect<void>;
    readonly sync: (host: {
      readonly prepare: (
        lesson: Lesson,
      ) => Effect.Effect<Effect.Effect<string | undefined> | undefined>;
      readonly remove: (projectId: string, note: string) => Effect.Effect<boolean>;
    }) => Effect.Effect<void, SavedSkillError>;
  }
>()("t3/savedSkills/LessonMemoryService") {}

export const layer = Layer.effect(
  LessonMemoryService,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const engine = Option.getOrUndefined(
      yield* Effect.serviceOption(DecisionEngine.DecisionEngine),
    );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const env = yield* HostProcess.Environment;
    const file = path.join(stateDir, "learning-lessons.json");
    const writer = createLessonWriter(env.FOX_LEARNING_MODEL_URL);
    const changes = yield* Semaphore.make(1);
    const syncSlot = yield* Semaphore.make(1);
    let enabled = false;
    let settingsRevision = 0;
    let ledger = emptyLedger();
    let loaded = false;
    const offers = new Map<RunId, ReadonlyArray<LessonOffer>>();
    const syncAttempts = new Map<string, number>();

    const store = Effect.fn("LessonMemory.store")(function* (json: string) {
      const temporary = yield* fs.makeTempFileScoped({ directory: stateDir, prefix: ".lessons-" });
      yield* fs.writeFileString(temporary, json, { mode: 0o600 });
      yield* fs.rename(temporary, file);
    }, Effect.scoped);
    const load = Effect.gen(function* () {
      if (loaded) return;
      if (yield* fs.exists(file)) {
        const saved = yield* fs.readFileString(file);
        const settled = settleLessons(yield* readLedger(saved));
        const json = yield* writeLedger(settled);
        if (json !== saved) yield* store(json);
        ledger = settled;
      }
      loaded = true;
    }).pipe(Effect.mapError(filesError));
    const change = (update: (current: Ledger) => Ledger) =>
      changes.withPermits(1)(
        Effect.gen(function* () {
          yield* load;
          const next = update(ledger);
          if (next === ledger) return;
          const json = yield* writeLedger(next);
          yield* store(json).pipe(
            Effect.andThen(
              Effect.sync(() => {
                ledger = next;
              }),
            ),
            Effect.uninterruptible,
          );
        }).pipe(Effect.mapError(filesError)),
      );
    const loadOnce = changes.withPermits(1)(load).pipe(Effect.ignore);
    const test = syncSlot.withPermits(1)(
      Effect.promise((signal) => writer.test(signal)).pipe(Effect.asVoid),
    );

    return LessonMemoryService.of({
      enable: Effect.fn("LessonMemoryService.enable")((value) =>
        Effect.sync(() => {
          if (enabled !== value) settingsRevision++;
          enabled = value;
          if (!value) offers.clear();
        }),
      ),
      lessons: Effect.gen(function* () {
        yield* loadOnce;
        const now = yield* Clock.currentTimeMillis;
        return expireLessons(ledger, now).lessons.map((lesson) => ({
          ...lesson,
          on: lesson.on === true && !lesson.disabled,
          removing: isRemoving(ledger, lesson.id),
          uses: counts(lesson.samples),
        }));
      }),
      candidates: Effect.fn("LessonMemory.candidates")(function* (projectId) {
        yield* loadOnce;
        const now = yield* Clock.currentTimeMillis;
        return expireLessons(ledger, now)
          .lessons.filter(
            (lesson) => lesson.projectId === projectId && lesson.on && !lesson.disabled,
          )
          .map(toCandidate);
      }),
      hints: Effect.fn("LessonMemory.hints")(function* ({ projectId, runId, prompt }) {
        if (!enabled || prompt.trimStart().startsWith("/")) return [];
        yield* loadOnce;
        const now = yield* Clock.currentTimeMillis;
        if (!enabled) return [];
        const revision = settingsRevision;
        const task = prompt.slice(0, 8_000);
        const previous = offers.get(runId);
        let selected = previous ?? offerLessons(ledger, projectId, task, now);
        if (engine && !previous) {
          const exact = selected[0];
          const candidate =
            exact ?? offerLessons(ledger, projectId, task, now, Math.random, "unmatched")[0];
          if (candidate) {
            const answer = yield* engine.decide(
              lessonRelevanceRequest(task, candidate.lesson.text, exact !== undefined),
            );
            if (!enabled || settingsRevision !== revision) return [];
            if (!exact && answer.choice === "relevant") selected = [candidate];
          }
        }
        if (selected.length === 0) return [];
        if (offers.size >= 200) {
          const oldest = offers.keys().next();
          if (!oldest.done) offers.delete(oldest.value);
        }
        offers.set(runId, selected);
        return selected
          .filter(
            ({ given, lesson }) =>
              given &&
              ledger.lessons.some(({ id, on, disabled }) => id === lesson.id && on && !disabled),
          )
          .map(({ lesson }) => ({
            key: `fox_lesson_${lesson.id}`,
            text: `Optional project hint.${lesson.tested ? "" : " Not tested."} Use only if it fits the task: ${lesson.text}`,
          }));
      }),
      observe: Effect.fn("LessonMemory.observe")(function* (input, readWriter, idle) {
        if (!enabled || !(yield* idle)) return;
        const { projectId, threadId, runId, checks, undone } = input;
        const now = yield* Clock.currentTimeMillis;
        const selected = offers.get(runId) ?? [];
        const sourceFor = (check: LearningCheck) => ({
          threadId,
          runId,
          evidenceId: check.evidenceId,
          ...(input.evidence === undefined ? {} : { facts: input.evidence }),
        });
        let candidate: LearningCheck | undefined;
        yield* change((state) => {
          if (!enabled) return state;
          const current = expireLessons(state, now);
          let scored =
            selected.length === 0
              ? current
              : recordLessonOutcome(
                  current,
                  selected,
                  threadId,
                  undone ? checks.map((check) => ({ ...check, firstFailed: true })) : checks,
                  now,
                  undone ? runId : undefined,
                  runId,
                );
          if (undone && selected.length === 0) {
            scored = recordLessonOutcome(scored, [], threadId, [], now, runId);
          }
          if (input.evidence?.length) {
            const facts = (scored.facts ?? []).filter((entry) => entry.runId !== runId);
            scored = {
              ...scored,
              facts: [...facts.slice(-99), { projectId, threadId, runId, facts: input.evidence }],
            };
          }
          if (undone) return scored;
          const failed = checks.filter(({ failures }) => failures > 0);
          const observations = [...scored.observations];
          for (const check of failed) {
            const source = sourceFor(check);
            const existing = scored.lessons.find(
              (lesson) => lesson.projectId === projectId && lesson.command === check.command,
            );
            if (existing) {
              const offered = selected.find(({ lesson }) => lesson.id === existing.id);
              if (!offered?.given && !existing.disabled) {
                scored = saveLesson(
                  scored,
                  {
                    projectId,
                    check,
                    source,
                    text: existing.text,
                    writer: existing.writer,
                  },
                  now,
                );
              }
              continue;
            }
            const repeated = observations.some(
              (item) =>
                item.projectId === projectId &&
                item.command === check.command &&
                item.source.runId !== runId,
            );
            if (!candidate && (check.recovered || check.failures > 1 || repeated))
              candidate = check;
            if (
              !observations.some(
                (item) => item.source.runId === runId && item.command === check.command,
              )
            ) {
              observations.push({ projectId, command: check.command, source, at: now });
            }
          }
          if (observations.length === scored.observations.length) return scored;
          return { ...scored, observations: observations.slice(-256) };
        });

        offers.delete(runId);
        const check = candidate;
        if (!check || !enabled || !(yield* idle)) return;
        yield* syncSlot.withPermits(1)(
          Effect.gen(function* () {
            if (!enabled || !(yield* idle)) return;
            let reserved = false;
            yield* change((state) => {
              const next = reserveLessonAttempt(state, now);
              reserved = next !== undefined;
              return next ?? state;
            });
            if (!reserved || !enabled || !(yield* idle)) return;
            const instructions = yield* readWriter;
            if (!enabled || !(yield* idle)) return;
            const result = yield* Effect.promise((signal) =>
              writer.write(check, instructions, signal),
            );
            if (!enabled || !(yield* idle) || !result) return;
            yield* change((state) =>
              enabled
                ? saveLesson(
                    state,
                    {
                      projectId,
                      check,
                      source: sourceFor(check),
                      ...result,
                    },
                    now,
                  )
                : state,
            );
          }),
        );
      }),
      act: Effect.fn("LessonMemory.act")(function* (id, action) {
        const now = yield* Clock.currentTimeMillis;
        yield* change((state) => actOnLesson(state, id, action, now));
      }),
      model: Effect.sync(writer.model),
      retry: Effect.sync(() => syncAttempts.clear()),
      test,
      sync: Effect.fn("LessonMemory.sync")(function* (host) {
        yield* loadOnce;
        const now = yield* Clock.currentTimeMillis;
        yield* change((state) => expireLessons(state, now));
        for (const [id, retryAt] of syncAttempts) {
          if (retryAt <= now) syncAttempts.delete(id);
        }
        const removals = ledger.removed.filter(
          ({ projectId, note }) => !syncAttempts.has(`delete:${projectId}:${note}`),
        );
        for (const stale of removals) {
          if (yield* host.remove(stale.projectId, stale.note)) {
            yield* change((state) => ({
              ...state,
              removed: state.removed.filter(
                (item) => item.note !== stale.note || item.projectId !== stale.projectId,
              ),
            }));
          } else {
            syncAttempts.set(`delete:${stale.projectId}:${stale.note}`, now + 10 * 60_000);
          }
        }
        const abandoned = ledger.abandoned?.find(({ id }) => !syncAttempts.has(id));
        const lesson =
          abandoned ??
          (enabled
            ? ledger.lessons.find(
                ({ id, note, on, tested, disabled }) =>
                  tested && on && note === undefined && !disabled && !syncAttempts.has(id),
              )
            : undefined);
        if (!lesson) return;
        const publish = yield* host.prepare(lesson);
        if (!publish) {
          syncAttempts.set(lesson.id, now + 10 * 60_000);
          return;
        }
        if (!abandoned && !lesson.publishing) {
          yield* change((state) => ({
            ...state,
            lessons: state.lessons.map((item) =>
              item.id === lesson.id ? { ...item, publishing: true as const } : item,
            ),
          }));
          if (!ledger.lessons.some(({ id, disabled }) => id === lesson.id && !disabled)) return;
        }
        // Replaying the same proposal uses the same FoxDB note key, even after an interruption.
        const note = yield* publish;
        if (note === undefined) {
          syncAttempts.set(lesson.id, now + 10 * 60_000);
          return;
        }
        yield* change((state) => {
          const active =
            !abandoned && state.lessons.some(({ id, disabled }) => id === lesson.id && !disabled);
          return {
            ...state,
            ...(state.abandoned === undefined
              ? {}
              : {
                  abandoned: state.abandoned.filter(({ id }) => id !== lesson.id),
                }),
            lessons: active
              ? state.lessons.map((item) => {
                  if (item.id !== lesson.id) return item;
                  const { publishing: _, ...rest } = item;
                  return { ...rest, note };
                })
              : state.lessons,
            removed: active
              ? state.removed
              : [...state.removed, { projectId: lesson.projectId, note, lesson: lesson.id }],
          };
        });
      }),
    });
  }),
);
