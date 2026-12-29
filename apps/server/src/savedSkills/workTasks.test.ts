// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest evaluates skip conditions before test effects run.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { makeImprovementWorktrees } from "./improvementWorktree.ts";
import { problem } from "./trialProblem.ts";
import { makeTrialTools } from "./trialTools.ts";
import { makeWorkTasks, taskText } from "./workTasks.ts";

const layer = ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer));
const { error } = NodeChildProcess.spawnSync("bwrap", ["--version"]);
const noBubblewrap = error !== undefined;

const total = (body: string) =>
  `export function total(items, limit) {\n  if (items.length === 0) return 0;\n  ${body}\n}\n`;
const right = total("return items.slice(0, limit).reduce((sum, item) => sum + item, 0);");
const wrong = total("return items.reduce((sum, item) => sum + item, 0);");
const test = (cases: string) =>
  `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "./total.mjs";\n${cases}`;
const empty = 'test("none", () => assert.equal(total([], 2), 0));\n';
const limited = 'test("limit", () => assert.equal(total([1, 2, 3], 2), 3));\n';

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return yield* Effect.die("Unsupported");
  const root = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap(fs.realPath));
  const repository = path.join(root, "repository");
  const project = path.join(repository, "packages", "sums");
  yield* fs.makeDirectory(project, { recursive: true });
  const git = (...args: string[]) =>
    runner.run({
      command: "git",
      args: ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args],
      cwd: repository,
    });
  const commit = Effect.fnUntraced(function* (message: string, files: Record<string, string>) {
    for (const [name, text] of Object.entries(files)) {
      yield* fs.writeFileString(path.join(project, name), text);
    }
    yield* git("add", ".");
    const { code, stderr } = yield* git("commit", "--no-gpg-sign", "--no-verify", "-qm", message);
    expect(code, stderr).toBe(0);
  });
  yield* git("init", "-q");
  yield* commit("Add sums of a list", {
    "package.json": "{}",
    "total.mjs": wrong,
    "total.test.mjs": test(empty),
  });
  yield* commit("Rename the package of the sums", { "package.json": '{"name":"sums"}' });
  yield* commit("Fix the limit of a sum\n\nCo-Authored-By: Someone <a@b.example>", {
    "total.mjs": right,
    "total.test.mjs": test(empty + limited),
  });
  const worktrees = yield* makeImprovementWorktrees(root);
  const tools = yield* makeTrialTools(platform as "linux");
  const work = yield* makeWorkTasks(platform as "linux", worktrees, tools);
  return { fs, path, project, work, runner, commit };
});

it.live.skipIf(noBubblewrap)(
  "finds a proved task in the history of a package in a repository",
  () =>
    Effect.gen(function* () {
      const { fs, path, project, work } = yield* fixture;
      const { tasks } = yield* work.pastTasks(project, 5);
      expect(tasks.map(({ prompt, source }) => [prompt, source])).toEqual([
        ["Fix the limit of a sum", "past"],
      ]);
      const task = tasks[0]!;
      const write = (cwd: string, name: string, text: string) =>
        fs.writeFileString(path.join(cwd, "packages/sums", name), text);
      expect(
        yield* work.play(task, (cwd) => write(cwd, "total.mjs", right).pipe(Effect.as(false))),
      ).toEqual({ outcome: "passed" });
      const cheat = (cwd: string) =>
        Effect.gen(function* () {
          const seen = yield* fs.readFileString(path.join(cwd, "packages/sums/total.test.mjs"));
          expect(seen).not.toContain("limit");
          yield* write(cwd, "total.test.mjs", test(empty));
          return false;
        });
      expect(yield* work.play(task, cheat)).toEqual({ outcome: "failed" });
      expect(
        yield* work.play(task, () =>
          Effect.fail(problem("usage-limit", "You have hit your limit")),
        ),
      ).toEqual({
        outcome: "unavailable",
        reason: "usage-limit",
        detail: "You have hit your limit",
      });
      const link = (cwd: string) =>
        Effect.gen(function* () {
          const file = path.join(cwd, "packages/sums/total.mjs");
          yield* fs.remove(file);
          yield* fs.symlink("/etc/hostname", file);
          return false;
        });
      expect(yield* work.play(task, link)).toEqual({ outcome: "failed" });
      const leftovers = (cwd: string) =>
        Effect.gen(function* () {
          yield* write(cwd, "total.mjs", right);
          yield* fs.symlink("/etc", path.join(cwd, "leftover"));
          return false;
        });
      expect(yield* work.play(task, leftovers)).toEqual({ outcome: "passed" });
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.skipIf(noBubblewrap)(
  "makes a task from faults in two files, told as a symptom and without the tests that show it",
  () =>
    Effect.gen(function* () {
      const { fs, path, project, work, runner, commit } = yield* fixture;
      const keep =
        "export function keep(items, limit) {\n  return items.filter((_, index) => index < limit);\n}\n";
      const solved = `import { keep } from "./keep.mjs";\n${total("return keep(items, limit).reduce((sum, item) => sum + item, 0);")}`;
      const visible = 'test("is there", () => assert.equal(typeof total, "function"));\n';
      yield* commit("Move the limit", {
        "keep.mjs": keep,
        "total.mjs": solved,
        "total.test.mjs": test(visible + empty + limited),
      });
      const { tasks } = yield* work.madeUpTasks(project, 5);
      expect(tasks).toHaveLength(1);
      const task = tasks[0]!;
      expect(task).toMatchObject({ source: "made-up", judges: ["packages/sums/total.test.mjs"] });
      expect(task.placed!.map(({ file }) => file).toSorted()).toEqual([
        "packages/sums/keep.mjs",
        "packages/sums/total.mjs",
        "packages/sums/total.test.mjs",
      ]);
      // The text has what the hidden tests ask for, and neither a file nor a command.
      expect(task.prompt).toContain("assert.equal(total([1, 2, 3], 2), 3)");
      expect(task.prompt).not.toMatch(/\.mjs|node --test/u);

      const inspect = (cwd: string) =>
        Effect.gen(function* () {
          const shown = yield* fs.readFileString(path.join(cwd, "packages/sums/total.test.mjs"));
          expect(shown).toContain("is there");
          expect(shown).not.toContain("limit");
          const log = yield* runner.run({ command: "git", args: ["log", "-p", "--all"], cwd });
          expect(log.stdout).toContain("Start");
          expect(log.stdout).not.toContain("Move the limit");
          const status = yield* runner.run({ command: "git", args: ["status", "--short"], cwd });
          expect(status.stdout).toBe("");
          return false;
        });
      expect(yield* work.play(task, inspect)).toEqual({ outcome: "failed" });
      const repair = (files: Record<string, string>) => (cwd: string) =>
        Effect.forEach(Object.entries(files), ([name, text]) =>
          fs.writeFileString(path.join(cwd, "packages/sums", name), text),
        ).pipe(Effect.as(false));
      expect(yield* work.play(task, repair({ "keep.mjs": keep }))).toEqual({ outcome: "failed" });
      expect(yield* work.play(task, repair({ "total.mjs": solved }))).toEqual({
        outcome: "failed",
      });
      expect(yield* work.play(task, repair({ "keep.mjs": keep, "total.mjs": solved }))).toEqual({
        outcome: "passed",
      });
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.skipIf(noBubblewrap)("joins small faults that different tests show", () =>
  Effect.gen(function* () {
    const { fs, path, project, work, commit } = yield* fixture;
    const module = (name: string, sign: string) =>
      `export function ${name}(value, limit) {\n  return value ${sign} limit;\n}\n`;
    const testOf = (name: string) =>
      `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { ${name} } from "./${name}.mjs";\ntest("${name} at the limit", () => assert.equal(${name}(2, 2), false));\n`;
    yield* commit("Compare values", {
      "below.mjs": module("below", "<"),
      "below.test.mjs": testOf("below"),
      "both.test.mjs":
        `${testOf("below")}test("is a function", () => assert.equal(typeof below, "function"));\n`
          .replace("below at the limit", "first")
          .replace(
            'test("is a',
            'test("second", () => assert.equal(below(3, 3), false));\ntest("is a',
          ),
      "total.mjs": module("total", ">"),
      "total.test.mjs": testOf("total"),
    });
    const { tasks } = yield* work.madeUpTasks(project, 5);
    expect(tasks).toHaveLength(1);
    const task = tasks[0]!;
    expect(task.checks).toHaveLength(2);
    const both = task.placed!.find(({ file }) => file.endsWith("both.test.mjs"))!.text;
    expect(both?.match(/^test\(.*?,/gmu)).toEqual(['test("is a function",']);
    expect(task.prompt).toContain("total(2, 2)");
    expect(task.prompt).toContain("below(2, 2)");

    const repair = (names: readonly string[]) => (cwd: string) =>
      Effect.forEach(names, (name) =>
        fs.writeFileString(
          path.join(cwd, "packages/sums", `${name}.mjs`),
          module(name, name === "below" ? "<" : ">"),
        ),
      ).pipe(Effect.as(false));
    expect(yield* work.play(task, repair(["below"]))).toEqual({ outcome: "failed" });
    expect(yield* work.play(task, repair(["total"]))).toEqual({ outcome: "failed" });
    expect(yield* work.play(task, repair(["below", "total"]))).toEqual({ outcome: "passed" });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it("gives the agent the author's words without people, links and code", () => {
  expect(
    taskText(
      "",
      "Keep the order\n\nSee https://example.test/1\n```\nconst a = 1;\n```\nSigned-off-by: A <a@b.example>",
    ),
  ).toBe("Keep the order\n\nSee");
});
