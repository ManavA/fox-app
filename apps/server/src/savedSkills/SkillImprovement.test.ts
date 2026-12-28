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
const cases: ReadonlyArray<ReplayCase> = [
  { id: "work-1", hidden: false },
  { id: "work-2", hidden: true },
  { id: "work-3", hidden: false },
];

const fixture = Effect.gen(function* () {
  let saved = oldSkill;
  let state: ImprovementState | undefined;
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
        cases.map((task) => ({
          ...task,
          finishedAt: now,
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
              : "Run every test.",
          evidenceIds: evidence.map(({ id }) => id),
        };
      }),
    replay: ({ task, skill, attempt }) =>
      runReplay.pipe(
        Effect.andThen(
          Effect.sync(() => {
            visits.push(`${task.id}:${skill.instructions}:${attempt}`);
            return {
              smoke:
                regressions.has(task.id.split(":")[0]!) &&
                skill.instructions === newSkill.instructions
                  ? "failed"
                  : "passed",
              integration:
                skill === oldSkill ||
                skill.instructions === oldSkill.instructions ||
                !gains.get(task.id.split(":")[0]!)
                  ? "failed"
                  : "passed",
            } as const;
          }),
        ),
      ),
    now: Effect.sync(() => now),
  });
  return {
    loop,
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
      const { loop, setSignedIn, proposals, visits, preparation } = yield* fixture;
      yield* loop.setMode("ask");
      setSignedIn(false);
      expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
      expect(proposals).toEqual([]);
      setSignedIn(true);
      expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
      expect(yield* loop.tryProposal("1")).toMatchObject({ status: "ready" });
      expect(preparation).toEqual([true, true, true, ...Array<boolean>(11).fill(false)]);
      expect(visits).toHaveLength(12);
    }),
);

it.effect(
  "keeps a skill only after paired project checks, then restores its previous version",
  () =>
    Effect.gen(function* () {
      const { loop, read, visits, proposals } = yield* fixture;
      expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
      yield* loop.setMode("ask");
      expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
      expect(visits).toEqual([]);
      expect(yield* loop.keep("1")).toBe(false);
      expect(yield* loop.tryProposal("1")).toMatchObject({
        status: "ready",
        baseline: 6,
        candidate: 12,
        total: 12,
      });
      expect(read()).toEqual(oldSkill);
      expect(proposals).toEqual([["work-1", "work-3"]]);
      expect(new Set(visits).size).toBe(12);
      expect(yield* loop.keep("1")).toBe(true);
      expect(read()).toEqual(newSkill);
      expect(yield* loop.undo("1")).toBe(true);
      expect(read()).toEqual(oldSkill);
      expect(yield* loop.undo("1")).toBe(false);
    }),
);

it.effect("drops an inconclusive round and never launches while the workspace is in use", () =>
  Effect.gen(function* () {
    const { loop, read, visits, gains, setIdle } = yield* fixture;
    yield* loop.setMode("automatic");
    setIdle(false);
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    expect(visits).toEqual([]);
    setIdle(true);
    gains.set("work-1", false);
    gains.set("work-2", false);
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "dropped" });
    expect(read()).toEqual(oldSkill);
  }),
);

it.effect("automatically reverts a kept change when later checks repeatedly regress", () =>
  Effect.gen(function* () {
    const { loop, read, regressions, nextWeek } = yield* fixture;
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "kept" });
    expect(read()).toEqual(newSkill);
    regressions.add("work-2");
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
    const { loop, setReadiness, visits, addEvidence, gains } = yield* fixture;
    yield* loop.setMode("automatic");
    setReadiness({ billing: "api", usedPercent: [20] });
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    setReadiness({ billing: "subscription", usedPercent: [] });
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    setReadiness({ billing: "subscription", usedPercent: [80] });
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    expect(visits).toEqual([]);
    setReadiness({ billing: "subscription", usedPercent: [15, 30] });
    gains.set("work-2", false);
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "dropped" });
    addEvidence();
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    expect(visits).toHaveLength(12);
  }),
);

it.effect("does not take credit for a matching edit the person made before approval", () =>
  Effect.gen(function* () {
    const { loop, read, edit } = yield* fixture;
    yield* loop.setMode("ask");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "waiting" });
    expect(yield* loop.tryProposal("1")).toMatchObject({ status: "ready" });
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

it.effect("uses the kept version as the baseline for the next round", () =>
  Effect.gen(function* () {
    const { loop, read, addEvidence, nextWeek } = yield* fixture;
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "kept" });
    expect(read()).toEqual(newSkill);
    addEvidence();
    nextWeek();
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({
      status: "dropped",
      baseline: 12,
      candidate: 12,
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
      expect((yield* loop.view).entries[0]?.status).toBe(action === "ask" ? "ready" : "dismissed");
    }),
);

it.effect("turning off during rollback intent leaves the kept skill available for Undo", () =>
  Effect.gen(function* () {
    const { loop, read, regressions, nextWeek, duringRollback } = yield* fixture;
    yield* loop.setMode("automatic");
    yield* loop.round(projectId, oldSkill.name);
    regressions.add("work-2");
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
