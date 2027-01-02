import type { GoalCheck, GoalCheckResult, GoalProposal } from "@t3tools/contracts/goal";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ProcessRunner } from "../processRunner.ts";
import * as WorkflowPages from "../workflows/WorkflowPages.ts";

const CHECK_TIMEOUT = "15 minutes";
const OUTPUT_KEPT = 8_000;

type Proposed = GoalProposal["checks"][number];

const PackageJson = Schema.Struct({
  packageManager: Schema.optional(Schema.String),
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
const readPackageJson = Schema.decodeUnknownOption(Schema.fromJsonString(PackageJson));
const NO_TESTS = /^echo\s+["']?Error: no test specified/i;

/** The check commands a project declares, tests first. */
export const proposeChecks = Effect.fn("GoalChecks.propose")(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = (name: string) =>
    fs.exists(path.join(cwd, name)).pipe(Effect.orElseSucceed(() => false));
  const read = (name: string) =>
    fs.readFileString(path.join(cwd, name)).pipe(Effect.orElseSucceed(() => ""));
  const found: Array<Proposed> = [];
  const add = (kind: Proposed["kind"], command: string) =>
    found.push({ kind, check: { type: "command", command } });

  const pkg = Option.getOrUndefined(readPackageJson(yield* read("package.json")));
  const scripts = pkg?.scripts ?? {};
  if (Object.keys(scripts).length > 0) {
    const run =
      pkg?.packageManager?.startsWith("pnpm") || (yield* exists("pnpm-lock.yaml"))
        ? "pnpm run"
        : pkg?.packageManager?.startsWith("yarn") || (yield* exists("yarn.lock"))
          ? "yarn run"
          : pkg?.packageManager?.startsWith("bun") ||
              (yield* exists("bun.lock")) ||
              (yield* exists("bun.lockb"))
            ? "bun run"
            : "npm run";
    const first = (names: ReadonlyArray<string>) => names.find((name) => scripts[name]?.trim());
    const test = first(["test"]);
    if (test !== undefined && !NO_TESTS.test(scripts[test]!.trim())) add("test", `${run} ${test}`);
    const types = first(["typecheck", "type-check", "check-types", "check:types", "types", "tsc"]);
    if (types !== undefined) add("types", `${run} ${types}`);
    else if (yield* exists("node_modules/.bin/tsc")) {
      if (yield* exists("tsconfig.json")) add("types", "node_modules/.bin/tsc --noEmit");
    }
    const lint = first(["lint"]);
    if (lint !== undefined) add("lint", `${run} ${lint}`);
    const build = first(["build"]);
    if (build !== undefined) add("build", `${run} ${build}`);
  }
  if (yield* exists("Cargo.toml")) {
    add("test", "cargo test");
    add("build", "cargo build");
  }
  if (yield* exists("go.mod")) {
    add("test", "go test ./...");
    add("build", "go build ./...");
  }
  if (yield* exists("Package.swift")) {
    add("test", "swift test");
    add("build", "swift build");
  }
  if (
    (yield* exists("pytest.ini")) ||
    /^\s*\[tool\.pytest/m.test(yield* read("pyproject.toml")) ||
    /^\s*\[tool:pytest\]/m.test(yield* read("setup.cfg"))
  ) {
    add("test", "pytest");
  }
  if (found.length === 0) {
    const make = yield* read("Makefile");
    for (const [kind, target] of [
      ["test", "test"],
      ["lint", "lint"],
      ["build", "build"],
    ] as const) {
      if (new RegExp(`^${target}\\s*:(?!=)`, "m").test(make)) add(kind, `make ${target}`);
    }
  }
  return found;
});

export const checkName = (check: GoalCheck) =>
  check.type === "command" ? check.command : `“${check.text}” on ${check.url}`;

const oneSpace = (text: string) => text.replace(/\s+/gu, " ").trim();

/** Runs one check as the person would in a terminal in `cwd`. */
export const runCheck = Effect.fn("GoalChecks.run")(function* (
  cwd: string,
  check: GoalCheck,
  /** The only variables the command gets. Without them it gets the server's. */
  environment?: Readonly<Record<string, string>>,
) {
  const started = yield* Clock.currentTimeMillis;
  const result = (
    status: GoalCheckResult["status"],
    output: string,
    exitCode: number | null = null,
  ) =>
    Effect.map(Clock.currentTimeMillis, (now): GoalCheckResult => ({
      check,
      status,
      exitCode,
      output: output.trim().slice(-OUTPUT_KEPT),
      durationMs: Math.max(0, Math.round(now - started)),
    }));
  if (check.type === "page") {
    const pages = Option.getOrElse(
      yield* Effect.serviceOption(WorkflowPages.WorkflowPages),
      () => WorkflowPages.unavailable,
    );
    const page = yield* pages.read({ url: check.url, timeoutMs: 30_000 });
    if (page.state !== "ok") {
      return yield* result(
        "cannot-run",
        `The page could not be read (${page.state}). ${page.detail ?? ""}`,
      );
    }
    const shown = oneSpace(`${page.title} ${page.text}`);
    return yield* shown.includes(oneSpace(check.text))
      ? result("passed", "")
      : result("failed", `The page shows: ${shown.slice(0, 1_500)}`);
  }
  const runner = yield* ProcessRunner;
  const windows = (yield* HostProcess.Platform) === "win32";
  let kept = "";
  const decoder = new TextDecoder();
  const keep = (chunk: Uint8Array) => {
    kept = (kept + decoder.decode(chunk, { stream: true })).slice(-OUTPUT_KEPT * 2);
  };
  const ran = yield* runner
    .run({
      command: windows ? "cmd.exe" : "/bin/sh",
      args: windows ? ["/d", "/s", "/c", check.command] : ["-c", check.command],
      ...(windows ? { shell: true } : {}),
      cwd,
      timeout: CHECK_TIMEOUT,
      maxOutputBytes: 1_024,
      outputMode: "truncate",
      onStdoutChunk: keep,
      onStderrChunk: keep,
      env: { ...(environment ?? process.env), CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      onlyEnv: environment !== undefined,
    })
    .pipe(Effect.result);
  const output = kept.replace(/\u001b\[[0-9;?]*[A-Za-z]/gu, "");
  if (ran._tag === "Failure") {
    return ran.failure._tag === "ProcessTimeoutError"
      ? yield* result("timed-out", output)
      : yield* result("cannot-run", output || ran.failure.message);
  }
  const { code } = ran.success;
  if (code === 0) return yield* result("passed", output, code);
  // The shell's own codes for a command that is missing or may not run.
  return yield* result(
    code === null || code === 126 || code === 127 ? "cannot-run" : "failed",
    output,
    code,
  );
});

/**
 * What stays the same when a check fails the same way twice: without times, addresses,
 * colours and temporary paths.
 */
export const failureSignature = (results: ReadonlyArray<GoalCheckResult>) =>
  JSON.stringify(
    results
      .filter(({ status }) => status !== "passed")
      .map(({ check, status, output }) => [
        checkName(check),
        status,
        output
          .replace(/\b\d+(?:[.,]\d+)?\s*(?:ms|s|m|min|seconds?|minutes?)\b/giu, "#")
          .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\b/gu, "#")
          .replace(/\b\d{4}-\d{2}-\d{2}T?\b/gu, "#")
          .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, "#")
          .replace(/\b(?:0x)?[0-9a-f]{8,}\b/giu, "#")
          .replace(/\/tmp\/\S+/gu, "#")
          .replace(/(duration_ms|pid)\D{0,3}[\d.]+/giu, "$1 #")
          .replace(/\s+/gu, " "),
      ]),
  );

const TEST_FILE =
  /(?:^|\/)(?:__tests__|__snapshots__|tests?|spec|e2e|evals?|fixtures)\/|(?:^|\/)(?:test_[^/]+|[^/]+[._-](?:test|tests|spec|e2e|eval|snap))(?:\.[^/]+)*$|(?:^|\/)(?:conftest\.py|promptfooconfig\.[^/]+)$/iu;
const CHECK_SETTINGS =
  /(?:^|\/)(?:(?:vitest|vite|jest|playwright|karma|cypress|babel|eslint|prettier|ava|nyc)\.config\.[^/]+|(?:vitest|jest)\.(?:workspace|projects|setup)[^/]*|setup-?tests?\.[^/]+|\.(?:eslintrc|oxlintrc|mocharc|prettierrc|nycrc|c8rc|coveragerc|rspec)[^/]*|biome\.jsonc?|(?:turbo|nx|deno)\.jsonc?|bunfig\.toml|tsconfig[^/]*\.json|conftest\.py|pytest\.ini|mypy\.ini|ruff\.toml|noxfile\.py|tox\.ini|setup\.cfg|phpunit\.xml[^/]*|Makefile|package\.json)$/u;

/**
 * Changed files that decide whether a check passes: tests, their settings, and named files. A new
 * file hides no test, unless it holds settings.
 */
export const editedTestFiles = (
  changed: ReadonlyArray<string>,
  checks: ReadonlyArray<GoalCheck>,
  added: ReadonlySet<string> = new Set(),
): ReadonlyArray<string> => {
  const commands = checks.flatMap((check) => (check.type === "command" ? [check.command] : []));
  if (commands.length === 0) return [];
  const words = new Set(commands.flatMap((command) => command.split(/[\s"'=;&|()]+/u)));
  return changed.filter(
    (file) =>
      CHECK_SETTINGS.test(file) ||
      (!added.has(file) && (TEST_FILE.test(file) || words.has(file) || words.has(`./${file}`))),
  );
};
