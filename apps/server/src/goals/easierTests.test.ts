import { describe, expect, it } from "vite-plus/test";

import { easierTests } from "./easierTests.ts";

const diff = (file: string, removed: ReadonlyArray<string>, added: ReadonlyArray<string>) =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1,9 +1,9 @@",
    " context",
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ].join("\n");

describe("easierTests", () => {
  it.each([
    ["evals/reply/config.yaml", ["threshold: 0.9"], ["threshold: 0.7"], "bar-lowered"],
    ["vitest.config.ts", ["  branches: 90,"], ["  branches: 60,"], "bar-lowered"],
    ["a.test.ts", ["const maxErrors = 0;"], ["const maxErrors = 5;"], "bar-lowered"],
    [
      "a.test.ts",
      ["expect(speed).toBeGreaterThan(5);"],
      ["expect(speed).toBeGreaterThan(3);"],
      "bar-lowered",
    ],
    ["evals/reply/cases.jsonl", ['{"id":"a"}', '{"id":"b"}'], ['{"id":"a"}'], "cases-removed"],
    ["a.test.ts", ['it("refuses", () => {', "});"], [], "cases-removed"],
    [
      "a.test.ts",
      ["  expect(total(items)).toBe(3);"],
      ["  expect(total(items)).toBeTruthy();"],
      "expected-changed",
    ],
    ["evals/reply/grader.ts", ["return exact(a, b);"], ["return true;"], "grader-changed"],
    ["evals/reply/config.yaml", ["- type: equals"], ["- type: llm-rubric"], "judge-added"],
    ["a.test.ts", ['it("adds", () => {'], ['it.skip("adds", () => {'], "skipped"],
    ["test_a.py", [], ["@pytest.mark.xfail"], "skipped"],
    [
      "a.test.ts",
      ["  expect(a).toBe(1);", "  expect(b).toBe(2);"],
      ["  run(a, b);"],
      "checks-removed",
    ],
  ] as const)("%s: %s becomes %s", (file, removed, added, kind) => {
    const found = easierTests(diff(file, removed, added));
    expect(found.map((change) => [change.file, change.kind])).toEqual([[file, kind]]);
  });

  it("names the line, and stays quiet where a test got stricter or only moved", () => {
    expect(easierTests(diff("evals/a.yaml", ["threshold: 0.9"], ["threshold: 0.7"]))).toEqual([
      { file: "evals/a.yaml", kind: "bar-lowered", line: "threshold: 0.9 → threshold: 0.7" },
    ]);
    for (const [removed, added] of [
      [["threshold: 0.7"], ["threshold: 0.9"]],
      [["  expect(a).toBe(1);"], ["    expect(a).toBe(1);"]],
      [[], ['it("more", () => {', "  expect(a).toBe(1);", "});"]],
      [["const port = 9000;"], ["const port = 8000;"]],
      [['it("adds", () => {'], ['it("adds numbers", () => {']],
      [["expect(list).toBeTruthy();"], ["expect(list).toEqual([1, 2, 3]);"]],
      [["expect(add(1, 1)).toBe(3);"], ["expect(add(1, 1)).toBe(2);"]],
      [["expect(lines.length).toBe(5);"], ["expect(lines.length).toBe(4);"]],
      [["expect(read()).toEqual({ lines: 5 });"], ["expect(read()).toEqual({ lines: 4 });"]],
      [["password: 1234,"], ["password: 1000,"]],
      [["expect(speed).toBeGreaterThan(3);"], ["expect(speed).toBeGreaterThan(5);"]],
    ] as const) {
      expect(easierTests(diff("a.test.ts", removed, added))).toEqual([]);
    }
  });

  it("follows a test that moved to another file", () => {
    const cases = ['it("adds", () => {', "  expect(add(1, 1)).toBe(2);", "});"];
    const gone = diff("a/foo.test.ts", cases, []).replace("+++ b/a/foo.test.ts", "+++ /dev/null");
    const come = (lines: ReadonlyArray<string>) =>
      diff("b/foo.test.ts", [], lines).replace("--- a/b/foo.test.ts", "--- /dev/null");
    expect(easierTests(`${gone}\n${come(cases)}`)).toEqual([]);
    expect(
      easierTests(`${gone}\n${come([cases[0]!.replace("it(", "it.skip("), ...cases.slice(1)])}`),
    ).toMatchObject([{ file: "a/foo.test.ts", kind: "cases-removed" }]);
  });
});
