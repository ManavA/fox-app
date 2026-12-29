import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import {
  makeSkillImprovement,
  type ImprovementState,
  type ReplayCase,
} from "./SkillImprovement.ts";

const projectId = ProjectId.make("project");
const oldSkill = { name: "checks", description: "Run checks", instructions: "Run the smoke test." };
const newSkill = { ...oldSkill, instructions: "Run the smoke and integration tests." };
const cases: ReadonlyArray<ReplayCase> = Array.from({ length: 12 }, (_, index) => ({
  id: `work-${index + 1}`,
  hidden: index >= 8,
  source: "past",
}));

const fixture = Effect.gen(function* () {
  let saved = oldSkill;
  // Fewer runs than one trial needs, so that every trial also covers waiting for the next week.
  let state: ImprovementState | undefined = {
    mode: "off",
    nextId: 1,
    launches: [],
    versions: [],
    runsPerWeek: 8,
  };
  let idle = true;
  let now = 1_000;
  let readiness: { billing: "subscription" | "api"; usedPercent: readonly number[] } = {
    billing: "subscription",
    usedPercent: [30],
  };
  let evidenceId = 1;
  let caseEpoch = 0;
  let reserve = Effect.void;
  let runReplay = Effect.void;
  let storeRollback = Effect.void;
  let signedIn = true;
  let blocked = false;
  let past = cases.length;
  let more: ReadonlyArray<ReplayCase> = [];
  const preparation: boolean[] = [];
  const visits: string[] = [];
  const proposals: string[][] = [];
  const regressions = new Set<string>();
  const gains = new Map([
    ["work-1", true],
    ["work-2", true],
    ["work-3", true],
  ]);
  const loop = yield* makeSkillImprovement({
    load: Effect.sync(() => state),
    store: (next) =>
      Effect.gen(function* () {
        if (next.launches.length > (state?.launches.length ?? 0)) yield* reserve;
        if (next.versions.some(({ status }) => status === "reverting")) yield* storeRollback;
        state = next;
      }),
    readSkill: () => Effect.sync(() => saved),
    replaceSkill: (_project, before, after, canReplace) =>
      Effect.sync(() => {
        if (canReplace && !canReplace()) return "canceled" as const;
        if (saved.instructions !== before.instructions) return false;
        saved = after;
        return true;
      }),
    readiness: () => Effect.sync(() => ({ idle, ...readiness })),
    evidence: () =>
      Effect.sync(() => [
        { id: `proof-${evidenceId}`, kind: "failed-check", detail: "integration" },
      ]),
    cases: () =>
      Effect.sync(() =>
        [...cases.slice(0, past), ...more].map((task) => ({
          ...task,
          finishedAt: 1_001 + caseEpoch * (7 * 24 * 60 * 60 * 1000),
          id: caseEpoch === 0 ? task.id : `${task.id}:${caseEpoch}`,
        })),
      ),
    prepareTrial: (startsRound: boolean) =>
      Effect.sync(() => {
        preparation.push(startsRound);
        return signedIn;
      }),
    propose: ({ skill, evidence, visibleCases }) =>
      Effect.sync(() => {
        proposals.push(visibleCases.map(({ id }) => id));
        return {
          instructions:
            skill.instructions === oldSkill.instructions
              ? newSkill.instructions
              : "Keep every change small.",
          evidenceIds: evidence.map(({ id }) => id),
        };
      }),
    replay: ({ task, skill, attempt }) =>
      runReplay.pipe(
        Effect.andThen(
          Effect.sync(() => {
            visits.push(`${task.id}:${skill.instructions}:${attempt}`);
            if (blocked) return { checks: {}, reason: "usage-limit" as const };
            return {
              did: {
                tokens: skill.instructions.startsWith("Keep every") ? 150 : 100,
                seconds: 1,
                steps: [],
                diff: "",
              },
              checks: {
                smoke:
                  regressions.has(task.id.split(":")[0]!) &&
                  skill.instructions === newSkill.instructions
                    ? "failed"
                    : "passed",
                integration:
                  skill === oldSkill ||
                  skill.instructions === oldSkill.instructions ||
                  gains.get(task.id.split(":")[0]!) === false
                    ? "failed"
                    : "passed",
              },
            } as const;
          }),
        ),
      ),
    now: Effect.sync(() => now),
  });
  yield* loop.setTests(true);
  return {
    loop,
    useRecorded: () => {
      past = 2;
    },
    blockRuns(value: boolean) {
      blocked = value;
    },
    addCases(added: ReadonlyArray<ReplayCase>, kept: number) {
      more = added;
      past = kept;
    },
    read: () => saved,
    duringReservation(effect: Effect.Effect<void>) {
      reserve = effect;
    },
    duringRollback(effect: Effect.Effect<void>) {
      storeRollback = effect;
    },
    duringReplay(effect: Effect.Effect<void>) {
      runReplay = effect;
    },
    edit(instructions: string) {
      saved = { ...saved, instructions };
    },
    visits,
    proposals,
    preparation,
    setSignedIn(value: boolean) {
      signedIn = value;
    },
    gains,
    regressions,
    setReadiness(value: typeof readiness) {
      readiness = value;
    },
    nextWeek(newCases = true) {
      now += 7 * 24 * 60 * 60 * 1000;
      if (newCases) caseEpoch++;
    },
    finishTrial: (id = "1") =>
      Effect.gen(function* () {
        now += 7 * 24 * 60 * 60 * 1000;
        return yield* loop.tryProposal(id);
      }),
    addEvidence() {
      evidenceId++;
    },
    setIdle: (value: boolean) => {
      idle = value;
    },
  };
});

it.effect(
  "blocks a round without confirmed sign-in and renews before a separate replay round",
  () =>
    Effect.gen(function* () {
      const { loop, setSignedIn, proposals, visits, preparation, finishTrial } = yield* fixture;
      yield* loop.setMode("ask");
      setSignedIn(false);
      expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
      expect(proposals).toEqual([]);
      setSignedIn(true);
      expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
      expect(yield* loop.tryProposal("1")).toBeUndefined();
      expect(yield* finishTrial()).toMatchObject({ status: "ready" });
      expect(preparation.filter(Boolean)).toHaveLength(4);
      expect(visits).toHaveLength(11);
    }),
);

it.effect(
  "keeps a skill only after paired project checks, then restores its previous version",
  () =>
    Effect.gen(function* () {
      const { loop, read, visits, proposals, finishTrial } = yield* fixture;
      expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
      yield* loop.setMode("ask");
      expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
      expect(visits).toEqual([]);
      expect(yield* loop.tryProposal("1")).toBeUndefined();
      expect(yield* finishTrial()).toMatchObject({
        status: "ready",
        baseline: 0,
        candidate: 5,
        total: 5,
        testedOn: "past",
      });
      expect(read()).toEqual(oldSkill);
      expect(proposals).toEqual([cases.slice(0, 8).map(({ id }) => id)]);
      expect(visits).toHaveLength(11);
      expect(yield* loop.keep("1")).toBe(true);
      expect(read()).toEqual(newSkill);
      expect(yield* loop.undo("1")).toBe(true);
      expect(read()).toEqual(oldSkill);
      expect(yield* loop.undo("1")).toBe(false);
    }),
);

it.effect("runs no test until the person allows tests, and stops when they are turned off", () =>
  Effect.gen(function* () {
    const { loop, visits, preparation, finishTrial } = yield* fixture;
    yield* loop.setTests(false);
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    expect(yield* finishTrial()).toBeUndefined();
    expect(visits).toEqual([]);
    expect(preparation).toEqual([]);
    expect((yield* loop.view).tests).toEqual({
      allowed: false,
      improveWriter: false,
      local: false,
      minutesPerRun: 5,
      runsPerWeek: 8,
      usedThisWeek: 0,
    });
    yield* loop.setTests(true);
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
    expect(visits).not.toEqual([]);
    expect((yield* loop.view).tests.usedThisWeek).toBeGreaterThan(0);
  }),
);

it.effect(
  "leaves an inconclusive change to the person and never launches while the workspace is in use",
  () =>
    Effect.gen(function* () {
      const { loop, read, visits, gains, setIdle, finishTrial } = yield* fixture;
      yield* loop.setMode("automatic");
      setIdle(false);
      expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
      expect(visits).toEqual([]);
      setIdle(true);
      for (const { id } of cases) gains.set(id, false);
      expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
      expect(yield* finishTrial()).toMatchObject({ status: "ready", verdict: "not-proven" });
      expect(read()).toEqual(oldSkill);
    }),
);

it.effect("asks before it keeps a change, then reverts it when later checks regress", () =>
  Effect.gen(function* () {
    const { loop, read, regressions, nextWeek, finishTrial } = yield* fixture;
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
    expect(yield* finishTrial()).toMatchObject({
      status: "ready",
      removed: oldSkill.instructions,
      added: newSkill.instructions,
    });
    expect(read()).toEqual(oldSkill);
    expect(yield* loop.keep("1")).toBe(true);
    expect(read()).toEqual(newSkill);
    regressions.add("work-1");
    nextWeek(false);
    expect(yield* loop.monitor(projectId, oldSkill.name)).toBe(false);
    nextWeek();
    expect(yield* loop.monitor(projectId, oldSkill.name)).toBe(true);
    expect(read()).toEqual(oldSkill);
    expect((yield* loop.view).entries[0]?.status).toBe("reverted");
  }),
);

it.effect("requires subscription headroom and reserves every launch against the weekly limit", () =>
  Effect.gen(function* () {
    const { loop, setReadiness, visits, addEvidence } = yield* fixture;
    yield* loop.setMode("automatic");
    setReadiness({ billing: "api", usedPercent: [20] });
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    setReadiness({ billing: "subscription", usedPercent: [] });
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    setReadiness({ billing: "subscription", usedPercent: [80] });
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    expect(visits).toEqual([]);
    setReadiness({ billing: "subscription", usedPercent: [15, 30] });
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
    addEvidence();
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    expect(yield* loop.tryProposal("1")).toBeUndefined();
    expect(visits).toHaveLength(7);
  }),
);

it.effect("does not take credit for a matching edit the person made before approval", () =>
  Effect.gen(function* () {
    const { loop, read, edit, finishTrial } = yield* fixture;
    yield* loop.setMode("ask");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
    expect(yield* loop.tryProposal("1")).toBeUndefined();
    expect(yield* finishTrial()).toMatchObject({ status: "ready" });
    edit(newSkill.instructions);
    expect(yield* loop.keep("1")).toBe(false);
    expect(yield* loop.undo("1")).toBe(false);
    expect(read()).toEqual(newSkill);
    expect((yield* loop.view).entries[0]?.status).toBe("superseded");
  }),
);

it.effect("turning off while a launch is reserved prevents that provider call", () =>
  Effect.gen(function* () {
    const { loop, proposals, duringReservation } = yield* fixture;
    const reserving = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    duringReservation(
      Deferred.succeed(reserving, undefined).pipe(Effect.andThen(Deferred.await(release))),
    );
    yield* loop.setMode("automatic");
    const round = yield* Effect.forkChild(loop.round(projectId, oldSkill.name));
    yield* Deferred.await(reserving);
    const stop = yield* Effect.forkChild(loop.setMode("off"), { startImmediately: true });
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(round)).toBeUndefined();
    yield* Fiber.join(stop);
    expect(proposals).toEqual([]);
    expect((yield* loop.view).mode).toBe("off");
  }),
);

it.effect("compares the next change with the kept version, and leaves a costly one off", () =>
  Effect.gen(function* () {
    const { loop, read, addEvidence, nextWeek, finishTrial } = yield* fixture;
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
    expect(yield* finishTrial()).toMatchObject({ status: "ready" });
    expect(yield* loop.keep("1")).toBe(true);
    expect(read()).toEqual(newSkill);
    addEvidence();
    nextWeek();
    // The skill now solves every task, so only the work can differ.
    yield* loop.round(projectId, oldSkill.name);
    yield* finishTrial("2");
    expect(yield* finishTrial("2")).toMatchObject({
      status: "ready",
      verdict: "costs-more",
      measure: { by: "work", count: 10, of: 10, percent: 50 },
    });
    expect(read()).toEqual(newSkill);
  }),
);

it.effect("interrupts a provider call when learning is turned off", () =>
  Effect.gen(function* () {
    const { loop, duringReplay, visits } = yield* fixture;
    const started = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    duringReplay(
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
      ),
    );
    yield* loop.setMode("automatic");
    const trial = yield* Effect.forkChild(loop.round(projectId, oldSkill.name));
    yield* Deferred.await(started);
    yield* loop.setMode("off");
    yield* Deferred.await(interrupted);
    expect(yield* Fiber.join(trial)).toMatchObject({ status: "waiting" });
    expect(visits).toEqual([]);
    expect((yield* loop.view).mode).toBe("off");
  }),
);

it.effect.each(["ask", "dismiss"] as const)(
  "%s during replay prevents an automatic edit",
  (action) =>
    Effect.gen(function* () {
      const { loop, read, duringReplay } = yield* fixture;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      duringReplay(
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
      );
      yield* loop.setMode("automatic");
      const trial = yield* Effect.forkChild(loop.round(projectId, oldSkill.name));
      yield* Deferred.await(started);
      const change = yield* Effect.forkChild(
        action === "ask"
          ? loop.setMode("ask")
          : loop.drop("1").pipe(
              Effect.tap((dropped) =>
                Effect.sync(() => {
                  expect(dropped).toBe(true);
                }),
              ),
              Effect.asVoid,
            ),
        { startImmediately: true },
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(trial);
      yield* Fiber.join(change);
      expect(read()).toEqual(oldSkill);
      expect((yield* loop.view).entries[0]?.status).toBe(
        action === "ask" ? "waiting" : "dismissed",
      );
    }),
);

it.effect("turning off during rollback intent leaves the kept skill available for Undo", () =>
  Effect.gen(function* () {
    const { loop, read, regressions, nextWeek, duringRollback, finishTrial } = yield* fixture;
    yield* loop.setMode("automatic");
    yield* loop.round(projectId, oldSkill.name);
    yield* finishTrial();
    expect(yield* loop.keep("1")).toBe(true);
    regressions.add("work-1");
    nextWeek();
    const storing = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    duringRollback(
      Deferred.succeed(storing, undefined).pipe(Effect.andThen(Deferred.await(release))),
    );
    const monitor = yield* Effect.forkChild(loop.monitor(projectId, oldSkill.name));
    yield* Deferred.await(storing);
    const off = yield* Effect.forkChild(loop.setMode("off"), { startImmediately: true });
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(monitor)).toBe(false);
    yield* Fiber.join(off);
    expect(read()).toEqual(newSkill);
    expect((yield* loop.view).entries[0]?.status).toBe("kept");
    expect(yield* loop.undo("1")).toBe(true);
    expect(read()).toEqual(oldSkill);
  }),
);

it.effect("spends no run on too few tasks, and lets the person keep an untested change", () =>
  Effect.gen(function* () {
    const { loop, read, visits, useRecorded, finishTrial } = yield* fixture;
    useRecorded();
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({
      status: "waiting",
      examSize: 2,
    });
    expect(yield* finishTrial()).toMatchObject({ status: "waiting" });
    expect(visits).toEqual([]);
    expect(read()).toEqual(oldSkill);
    expect(yield* loop.keep("1")).toBe(true);
    expect(read()).toEqual(newSkill);
  }),
);

it.effect("tests on made-up faults only without enough past work, and says so", () =>
  Effect.gen(function* () {
    const { loop, finishTrial, visits, addCases } = yield* fixture;
    addCases(
      Array.from({ length: 9 }, (_, index) => ({
        id: `fault-${index}`,
        hidden: false,
        source: "made-up" as const,
      })),
      3,
    );
    yield* loop.setMode("ask");
    yield* loop.round(projectId, oldSkill.name);
    yield* loop.tryProposal("1");
    expect(yield* finishTrial()).toMatchObject({ testedOn: "made-up", candidate: 5 });
    expect(visits.every((visit) => visit.startsWith("fault-"))).toBe(true);
  }),
);

it.effect("says why a test could not run, and lets the person try again", () =>
  Effect.gen(function* () {
    const { loop, finishTrial, blockRuns, visits } = yield* fixture;
    blockRuns(true);
    yield* loop.setMode("ask");
    yield* loop.round(projectId, oldSkill.name);
    expect(yield* loop.tryProposal("1")).toMatchObject({
      status: "waiting",
      problem: "usage-limit",
    });
    expect(visits).toHaveLength(3);
    blockRuns(false);
    yield* finishTrial();
    const result = yield* finishTrial();
    expect(result).toMatchObject({ status: "ready", verdict: "kept" });
    expect(result?.problem).toBeUndefined();
  }),
);
