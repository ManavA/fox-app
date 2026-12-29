import { expect, it } from "@effect/vitest";

import {
  changedRustTests,
  isJudgeFile,
  isTestFile,
  isWorkFile,
  readOutcome,
  testCheck,
  withTestsOf,
} from "./trialChecks.ts";

const run = (test: string, files: Record<string, string>, names?: readonly string[]) => {
  const check = testCheck(test, (file) => files[file], names);
  return check && [check.dir, check.command.join(" ")];
};

it("finds the command for each language, also in a package of a monorepo", () => {
  const manifest = (test: string) => JSON.stringify({ scripts: { test } });
  expect(
    run("packages/a/src/x.test.ts", {
      "package.json": manifest("turbo test"),
      "packages/a/package.json": manifest("vitest run --config v.ts --coverage"),
    }),
  ).toEqual(["packages/a", "vitest run --config v.ts src/x.test.ts"]);
  expect(run("src/x.test.js", { "package.json": manifest("jest") })).toEqual([
    "",
    "jest --ci --runTestsByPath src/x.test.js",
  ]);
  expect(
    run("a/x.test.mjs", { "package.json": "{}", "a/x.test.mjs": 'import "node:test"' }),
  ).toEqual(["", "node --test --test-reporter=tap -- a/x.test.mjs"]);
  expect(run("py/tests/test_x.py", { "py/pyproject.toml": "" })?.[0]).toBe("py");
  expect(run("svc/util/x_test.go", { "svc/go.mod": "" })).toEqual([
    "svc",
    "go test -count=1 ./util",
  ]);
  expect(run("tests/crew.rs", { "Cargo.toml": "" }, ["starts"])).toEqual([
    "",
    "cargo test --offline --test crew -- starts",
  ]);
  expect(run("src/a/sync_tests.rs", { "Cargo.toml": "", "src/lib.rs": "" })).toEqual([
    "",
    "cargo test --offline --lib -- a::sync::",
  ]);
  expect(run("Tests/AppTests/FooTests.swift", { "Package.swift": "" })?.[1]).toContain(
    "--filter FooTests",
  );
});

it("separates tests, what an agent may change, and everything else", () => {
  expect(isTestFile("src/page.browser.test.tsx")).toBe(false);
  for (const file of ["tests/helper.py", "a/testdata/x.json", "conftest.py", "a_test.go"]) {
    expect([file, isJudgeFile(file), isWorkFile(file)]).toEqual([file, true, false]);
  }
  for (const file of ["package.json", "Cargo.toml", ".github/x.ts", "README.md", "../x.ts"]) {
    expect([file, isWorkFile(file)]).toEqual([file, false]);
  }
  expect(isWorkFile("src/routes/$id.tsx")).toBe(true);
});

it("tells a failed test from code that did not build and from a missing tool", () => {
  expect(readOutcome("vitest", 0, "      Tests  3 passed (3)")).toBe("passed");
  expect(readOutcome("vitest", 1, "      Tests  1 failed | 2 passed (3)")).toBe("failed");
  expect(readOutcome("vitest", 1, " Test Files  1 failed (1)\n      Tests  no tests")).toBe(
    "broken",
  );
  expect(readOutcome("jest", 1, "Tests:       1 failed, 2 passed, 3 total")).toBe("failed");
  expect(readOutcome("pytest", 1, "2 failed, 1 passed in 0.1s")).toBe("failed");
  expect(readOutcome("pytest", 2, "1 error in 0.1s")).toBe("broken");
  expect(readOutcome("cargo", 101, "error: could not compile `a`")).toBe("broken");
  expect(readOutcome("cargo", 101, "test result: FAILED. 1 passed; 2 failed; 0 ignored")).toBe(
    "failed",
  );
  expect(readOutcome("cargo", 0, "test result: ok. 0 passed; 0 failed")).toBe("unavailable");
  expect(readOutcome("go", 1, "FAIL\tx [build failed]")).toBe("broken");
  expect(readOutcome("go", 0, "ok  \tx\t0.1s")).toBe("passed");
  expect(readOutcome("swift", 1, "Executed 3 tests, with 1 failure (0 unexpected)")).toBe("failed");
  expect(readOutcome("node", 127, "")).toBe("unavailable");
});

it("judges an agent's Rust code with the later tests of the same file", () => {
  const file = (code: string, test: string) =>
    `${code}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn ${test}\n}`;
  const later = file("fn a() {}", "new() { b(); }");
  expect(withTestsOf(file("fn mine() {}", "old() {}"), later)).toBe(
    file("fn mine() {}", "new() { b(); }"),
  );
  expect(withTestsOf("fn mine() {}", later)).toBe(file("fn mine() {}", "new() { b(); }"));
  expect(changedRustTests(later, file("", "new() { a(); }"))).toEqual(["new"]);
  expect(changedRustTests(later, later)).toEqual([]);
});
