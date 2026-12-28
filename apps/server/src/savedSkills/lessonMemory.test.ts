import { expect, it } from "@effect/vitest";

import { emptyLedger, offerLessons, recordLessonOutcome, saveLesson } from "./lessonMemory.ts";

const check = {
  command: "node --test tests/release.test.mjs",
  firstFailed: true,
  failures: 3,
  recovered: true,
  evidenceId: "check",
};
const draft = {
  projectId: "project",
  check,
  source: { threadId: "source", runId: "run", evidenceId: check.evidenceId },
  text: "If node --test tests/release.test.mjs fails, fix the reported error before running it again.",
  writer: "local",
};
const now = 50;
const start = (random: number) =>
  offerLessons(
    saveLesson(emptyLedger(), draft, now),
    "project",
    "Update tests/release.test.mjs",
    now,
    () => random,
  );

it("assigns applicable hints and a holdout without leaking them across projects", () => {
  expect(start(0.5).map(({ given }) => given)).toEqual([true]);
  expect(start(0.1).map(({ given }) => given)).toEqual([false]);
  const state = saveLesson(emptyLedger(), draft, now);
  expect(offerLessons(state, "other", check.command, now, () => 0.5)).toEqual([]);
  expect(offerLessons(state, "project", "Write prose", now, () => 0.5)).toEqual([]);
});

it("requires measured check results from different chats in both groups", () => {
  let state = saveLesson(emptyLedger(), draft, now);
  const pass = { ...check, firstFailed: false, failures: 0, recovered: false };
  const measure = (name: string, given: boolean, observation: typeof check) => {
    state = recordLessonOutcome(state, start(given ? 0.5 : 0.1), name, [observation], now);
  };
  measure("one", true, pass);
  measure("one", true, pass);
  measure("two", true, pass);
  measure("control", false, check);
  expect(state.lessons[0]?.effect).toBe("insufficient");
  measure("three", true, pass);
  measure("another-control", false, check);
  expect(state.lessons[0]?.effect).toBe("helped");
  expect(state.lessons[0]?.samples).toHaveLength(5);
});

it("turns off a harmful hint and expires lessons that are no longer used", () => {
  let state = saveLesson(emptyLedger(), draft, now);
  for (const id of ["a", "b", "c"])
    state = recordLessonOutcome(state, start(0.5), id, [check], now);
  for (const id of ["d", "e"])
    state = recordLessonOutcome(state, start(0.1), id, [{ ...check, firstFailed: false }], now);
  expect(state.lessons[0]?.effect).toBe("harmful");
  expect(offerLessons(state, "project", check.command, now, () => 0.5)).toEqual([]);
  expect(
    offerLessons(
      saveLesson(emptyLedger(), draft, now),
      "project",
      check.command,
      now + 91 * 86_400_000,
      () => 0.5,
    ),
  ).toEqual([]);
});

it("merges repeated observations and caps the project at thirty lessons", () => {
  let state = saveLesson(emptyLedger(), draft, now);
  state = saveLesson(state, draft, now + 1);
  expect(state.lessons).toHaveLength(1);
  for (let index = 0; index < 32; index++) {
    state = saveLesson(
      state,
      {
        ...draft,
        check: { ...check, command: `node --test tests/${index}.test.mjs` },
        text: `Before finishing, run node --test tests/${index}.test.mjs and fix any failures.`,
        source: { ...draft.source, runId: `run-${index}` },
      },
      now + index + 2,
    );
  }
  expect(state.lessons).toHaveLength(30);
  expect(
    offerLessons(
      state,
      "project",
      state.lessons.map(({ command }) => command).join(" "),
      now + 40,
      () => 0.5,
    ),
  ).toHaveLength(3);
});
