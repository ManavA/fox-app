import { expect, it } from "@effect/vitest";

import { recordedReplayCheck, recordedReplayTest } from "./improvementHistory.ts";

it("accepts a fixed, project-local Node test without interpreting shell syntax", () => {
  expect(recordedReplayTest("node --test tests/task.test.mjs")).toBe("tests/task.test.mjs");
  expect(recordedReplayTest("node --test ../outside.test.mjs")).toBeUndefined();
  expect(recordedReplayTest("node --test /outside.test.mjs")).toBeUndefined();
  expect(recordedReplayTest("node --test tests/task.test.mjs && true")).toBeUndefined();
  expect(recordedReplayTest("node --test tests/*.mjs")).toBeUndefined();
  expect(recordedReplayTest("node --test --test-name-pattern=everything")).toBeUndefined();
});

it("records fixed build, lint and acceptance scripts without allowing shell commands", () => {
  expect(recordedReplayCheck("npm run build")).toBe("npm:build");
  expect(recordedReplayCheck("npm run lint")).toBe("npm:lint");
  expect(recordedReplayCheck("npm run acceptance")).toBe("npm:acceptance");
  expect(recordedReplayCheck("npm run acceptance -- --skip-checks")).toBeUndefined();
  expect(recordedReplayCheck("npm run custom")).toBeUndefined();
});
