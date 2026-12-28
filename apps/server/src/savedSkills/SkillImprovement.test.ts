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
];

const fixture = Effect.gen(function* () {
  let saved = oldSkill;
  let state: ImprovementState | undefined;
  let idle = true;
  let readiness: { billing: "subscription" | "api"; usedPercent: readonly number[] } = {
    billing: "subscription",
    usedPercent: [30],
  };
  let evidenceId = 1;
  let reserve = Effect.void;
  const visits: string[] = [];
  const proposals: string[][] = [];
  const regressions = new Set<string>();
  const gains = new Map([
    ["work-1", true],
    ["work-2", true],
  ]);
  const loop = yield* makeSkillImprovement({
    load: Effect.sync(() => state),
    store: (next) =>
      Effect.gen(function* () {
        if (next.launches.length > (state?.launches.length ?? 0)) yield* reserve;
        state = next;
      }),
    readSkill: () => Effect.sync(() => saved),
    replaceSkill: (_project, before, after) =>
      Effect.sync(() => {
        if (saved.instructions !== before.instructions) return false;
        saved = after;
        return true;
      }),
    readiness: () => Effect.sync(() => ({ idle, ...readiness })),
    evidence: () =>
      Effect.sync(() => [
        { id: `proof-${evidenceId}`, kind: "failed-check", detail: "integration" },
      ]),
    cases: () => Effect.succeed(cases),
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
      Effect.sync(() => {
        visits.push(`${task.id}:${skill.instructions}:${attempt}`);
        return {
          smoke:
            regressions.has(task.id) && skill.instructions === newSkill.instructions
              ? "failed"
              : "passed",
          integration:
            skill === oldSkill ||
            skill.instructions === oldSkill.instructions ||
            !gains.get(task.id)
              ? "failed"
              : "passed",
        } as const;
      }),
    now: Effect.succeed(1_000),
  });
  return {
    loop,
    read: () => saved,
    duringReservation(effect: Effect.Effect<void>) {
      reserve = effect;
    },
    edit(instructions: string) {
      saved = { ...saved, instructions };
    },
    visits,
    proposals,
    gains,
    regressions,
    setReadiness(value: typeof readiness) {
      readiness = value;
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
  "keeps a skill only after paired project checks, then restores its previous version",
  () =>
    Effect.gen(function* () {
      const { loop, read, visits, proposals } = yield* fixture;
      expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
      yield* loop.setMode("ask");
      expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({
        status: "ready",
        baseline: 4,
        candidate: 8,
      });
      expect(read()).toEqual(oldSkill);
      expect(proposals).toEqual([["work-1"]]);
      expect(new Set(visits).size).toBe(8);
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
    const { loop, read, regressions } = yield* fixture;
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "kept" });
    expect(read()).toEqual(newSkill);
    regressions.add("work-2");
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
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "dropped" });
    addEvidence();
    expect(yield* loop.round(projectId, oldSkill.name)).toBeUndefined();
    expect(visits).toHaveLength(16);
  }),
);

it.effect("does not take credit for a matching edit the person made before approval", () =>
  Effect.gen(function* () {
    const { loop, read, edit } = yield* fixture;
    yield* loop.setMode("ask");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "ready" });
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
    const { loop, read, addEvidence } = yield* fixture;
    yield* loop.setMode("automatic");
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({ status: "kept" });
    expect(read()).toEqual(newSkill);
    addEvidence();
    expect(yield* loop.round(projectId, oldSkill.name)).toMatchObject({
      status: "dropped",
      baseline: 8,
      candidate: 8,
    });
    expect(read()).toEqual(newSkill);
  }),
);
