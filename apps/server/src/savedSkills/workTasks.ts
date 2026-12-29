import type { SkillTrialProblem } from "@t3tools/contracts/savedSkills";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import { examGit } from "./improvementExam.ts";
import { trialCommand } from "./improvementSandbox.ts";
import type { makeImprovementWorktrees } from "./improvementWorktree.ts";
import {
  changedRustTests,
  isCode,
  isJudgeFile,
  isTestFile,
  isWorkFile,
  readOutcome,
  rustTestsBegin,
  testCheck,
  wholeSuite,
  withTestsOf,
  type CheckOutcome,
  type TrialCheck,
} from "./trialChecks.ts";
import { keepsTypes, possibleFaults, withFaults, type Fault } from "./trialFaults.ts";
import { isHeldOut } from "./trialCases.ts";
import { makeCarry } from "./trialCarry.ts";
import { asProblem, problem, withoutResult } from "./trialProblem.ts";
import {
  exampleOf,
  failedTests,
  findTest,
  symptomText,
  withoutTests,
  type Block,
  type FailedTest,
} from "./trialExamples.ts";
import type { makeTrialTools } from "./trialTools.ts";

const Check = Schema.Struct({
  runner: Schema.Literals(["vitest", "jest", "node", "pytest", "cargo", "go", "swift"]),
  dir: Schema.String,
  command: Schema.Array(Schema.String),
  test: Schema.String,
});

/** A proved coding task: its checks fail three times at the start and pass three times when solved. */
/** What the run of all tests shows without a fault, and how long it may take. */
interface Suite {
  readonly usual: ReadonlySet<string>;
  readonly limit: number;
}

/** A proved fault, with the test that shows it. */
interface FoundFault {
  readonly file: string;
  readonly fault: Fault;
  readonly lines: number;
  readonly effort: number;
  readonly test: string;
  readonly check: TrialCheck;
  readonly limit: number;
}

export const WorkTask = Schema.Struct({
  id: Schema.String,
  /** Real past work, or working code with faults that Fox put in. Results never mix the two. */
  source: Schema.Literals(["past", "made-up"]),
  repository: Schema.String,
  start: Schema.String,
  end: Schema.String,
  prompt: Schema.String,
  /** Files of the solution that decide the result. The agent does not see them. */
  judges: Schema.Array(Schema.String),
  checks: Schema.Array(Check),
  /** Files with faults, and visible tests without the ones that show the faults. */
  placed: Schema.optionalKey(
    Schema.Array(Schema.Struct({ file: Schema.String, text: Schema.NullOr(Schema.String) })),
  ),
  /** `file:line` of each fault, so that no other task uses it again. */
  faults: Schema.optionalKey(Schema.Array(Schema.String)),
  /** More is harder: changed lines of past work, or the number and size of faults. */
  effort: Schema.optionalKey(Schema.Number),
  finishedAt: Schema.Number,
  hidden: Schema.Boolean,
});
export type WorkTask = typeof WorkTask.Type;

/** Why a commit or a file gives no task. */
export type WorkGap =
  | "no-tests"
  | "too-large"
  | "unknown-names"
  | "no-command"
  | "cannot-run"
  | "passes-before"
  | "fails-after"
  | "unstable"
  | "no-fault"
  | "found-by-build"
  | "no-example"
  | "too-easy"
  | "shown-elsewhere";

export interface WorkCount {
  readonly tasks: ReadonlyArray<WorkTask>;
  readonly looked: number;
  readonly gaps: Readonly<Partial<Record<WorkGap, number>>>;
}

/** What an earlier search found, so that a search that was stopped goes on where it was. */
export interface Known {
  readonly past: (commit: string) => WorkTask | WorkGap | undefined;
  readonly madeUp: (file: string) => WorkTask | WorkGap | undefined;
  readonly keep: (
    source: WorkTask["source"],
    key: string,
    result: WorkTask | WorkGap,
  ) => Effect.Effect<void>;
}
const noMemory: Known = {
  past: () => undefined,
  madeUp: () => undefined,
  keep: () => Effect.void,
};

const MAX_COMMITS = 600;
const MAX_SOURCES = 8;
const MAX_TESTS = 4;
const MAX_LINES = 400;
const MAX_NAMES = 12;
const FAULTS_PER_FILE = 8;
const FILES_PER_TASK = 5;
const MAX_FAULTS = 3;
const MAX_TRIES = 24;
const SEARCH_TIME = 5 * 60_000;
/** One fault alone is worth a run only if it is silent and several lines are missing. */
const SINGLE_EFFORT = 106;
const FAULT_DISTANCE = 50;
const MAX_EXAMPLES = 5;
const MAX_PROMPT = 9_000;
const MAX_OTHER_TESTS = 12;
const MAX_NEAR_FILES = 6;
const crash =
  /\b(?!Assertion)\w+(?:Error|Exception)\b|is not a function|panic: |not iterable|Cannot read|unwrap\(\)|index out of|overflow/u;
const fixes =
  /\b(?:fix\w*|bug|crash\w*|wrong\w*|error|fail\w*|regress\w*|keep|stop|prevent|correct\w*|avoid|leak\w*|race)\b/iu;

/** Runs a command in one package, with the programs of that package and of the repository first. */
const inPackage = (dir: string, command: readonly string[], touch: boolean) => [
  "/bin/sh",
  "-c",
  [
    "root=$PWD",
    // Cargo compares times, and a checkout made earlier would look unchanged.
    ...(touch ? ["find . -name node_modules -prune -o -type f -exec touch -c {} +"] : []),
    'cd "$1" && shift',
    "PATH=$PWD/node_modules/.bin:$root/node_modules/.bin:$PATH",
    "export PATH",
    'exec "$@"',
  ].join("\n"),
  "sh",
  dir || ".",
  ...command,
];

const declaration =
  /^(\s*)(?:export |default |pub(?:\(\w+\))? |static |private |public |async )*(?:def|class|function\*?|func(?: \([^)]*\))?|fn|impl|const|let)\s+(\w+)/u;

/** A few faults of a file: in code that the test names, long branches first, then mixed kinds. */
function chooseFaults(faults: readonly Fault[], source: string, test: string) {
  const used = words(test);
  const lines = source.split("\n");
  const named = lines.map(() => 0);
  const open: Array<{ readonly indent: number; readonly used: boolean }> = [];
  for (const [index, line] of lines.entries()) {
    const match = declaration.exec(line);
    if (match) {
      const indent = match[1]!.length;
      while (open.length > 0 && open.at(-1)!.indent >= indent) open.pop();
      open.push({ indent, used: used.has(match[2]!) });
    }
    named[index] = open.filter((item) => item.used).length;
  }
  const rank = (fault: Fault) => (fault.line * 7_919) % 1_009;
  const near = (fault: Fault) => named[fault.line - 1] ?? 0;
  const mixed = faults.toSorted((a, b) => near(b) - near(a) || rank(a) - rank(b));
  const kinds = Map.groupBy(mixed, ({ kind }) => kind);
  const place = (fault: Fault) => kinds.get(fault.kind)!.indexOf(fault);
  const length = (fault: Fault) => lines.length - fault.text.split("\n").length;
  const small = (fault: Fault) => -Math.floor(length(fault) / 4);
  return faults
    .toSorted(
      (a, b) =>
        near(b) - near(a) || place(a) - place(b) || small(a) - small(b) || rank(a) - rank(b),
    )
    .slice(0, FAULTS_PER_FILE);
}

const worst = (outcomes: readonly CheckOutcome[]): CheckOutcome =>
  (["unavailable", "broken", "failed"] as const).find((item) => outcomes.includes(item)) ??
  "passed";

const words = (text: string) => new Set(text.match(/[A-Za-z_]\w{3,}/gu) ?? []);
const texts = (text: string) =>
  new Set(
    [...text.matchAll(/"([^"\\\n]{3,80})"|'([^'\\\n]{3,80})'|`([^`\\\n$]{3,80})`/gu)]
      .map((match) => match[1] ?? match[2] ?? match[3] ?? "")
      .filter((item) => /[a-z]{3}/iu.test(item)),
  );

/** The task as its author described it, without names of people, links or code. */
export function taskText(subject: string, body: string) {
  const lines = body
    .replace(/```[\s\S]*?```/gu, "")
    .split("\n")
    .filter((line) => !/^[\w-]+-by:|^(?:Claude-Session|Change-Id|Reviewed-on):/iu.test(line));
  return scrubPersonalText([subject, ...lines].join("\n"))
    .replace(/https?:\/\/\S+/gu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim()
    .slice(0, 1_500);
}

export const makeWorkTasks = Effect.fn("SkillImprovement.workTasks")(function* (
  platform: "linux" | "darwin",
  worktrees: Effect.Success<ReturnType<typeof makeImprovementWorktrees>>,
  tools: Effect.Success<ReturnType<typeof makeTrialTools>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const home = yield* HostProcess.HomeDirectory;
  const realHome = yield* fs.realPath(home).pipe(Effect.orElseSucceed(() => home));
  const read = (file: string) =>
    fs.readFileString(file).pipe(Effect.orElseSucceed((): string | undefined => undefined));
  const git = (cwd: string, args: readonly string[], bytes = 4_194_304) =>
    examGit(runner, platform, cwd, args, bytes);

  /** Build results, shared by the runs of one test and removed after it. */
  let cache: string | undefined;
  const release = Effect.suspend(() => {
    const folder = cache;
    cache = undefined;
    return folder === undefined
      ? Effect.void
      : fs.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore);
  });
  const cacheFolder = Effect.gen(function* () {
    cache ??= yield* worktrees.lastingDirectory;
    return cache;
  });

  const carry = yield* makeCarry;

  const checkFor = Effect.fnUntraced(function* (
    cwd: string,
    test: string,
    names: readonly string[] = [],
  ) {
    const found = new Map<string, string>();
    const folders = test.split("/").map((_, index, parts) => parts.slice(0, index).join("/"));
    for (const file of [
      test,
      ...folders.flatMap((folder) =>
        [
          "package.json",
          "Cargo.toml",
          "src/lib.rs",
          "go.mod",
          "Package.swift",
          "pyproject.toml",
          "pytest.ini",
          "setup.cfg",
          "setup.py",
          "tox.ini",
        ].map((name) => (folder ? `${folder}/${name}` : name)),
      ),
    ]) {
      const text = yield* read(path.join(cwd, file));
      if (text !== undefined) found.set(file, text);
    }
    return testCheck(test, (file) => found.get(file), names);
  });

  const inJudge = Effect.fn("SkillImprovement.inJudge")(function* (
    repository: string,
    cwd: string,
    check: Pick<TrialCheck, "runner" | "dir" | "command">,
    fresh: boolean,
    limit?: number,
  ) {
    const kit = yield* tools.toolchain(check.runner, repository, check.dir, yield* cacheFolder);
    if (!kit) return yield* problem("tools", check.runner);
    const usesPackages = ["vitest", "jest", "node"].includes(check.runner);
    const dependencies = usesPackages ? yield* tools.dependencies(repository, cwd, true) : [];
    if (!dependencies) return yield* problem("packages");
    const temp = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap(fs.realPath));
    const result = yield* runner
      .run({
        ...trialCommand(
          platform,
          { kind: "judge", cwd, home: realHome, temp, writable: true, tools: kit, dependencies },
          inPackage(check.dir, check.command, fresh && check.runner === "cargo"),
        ),
        cwd,
        timeout:
          limit ??
          (check.runner === "cargo" || check.runner === "swift" ? "15 minutes" : "2 minutes"),
        maxOutputBytes: 4_194_304,
        outputMode: "truncate",
      })
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "ProcessTimeoutError"
            ? problem("judge-timeout", check.command.join(" "))
            : problem("sandbox", cause.message),
        ),
      );
    const output = `${result.stdout}\n${result.stderr}`;
    if (/^bwrap: /mu.test(result.stderr)) return yield* problem("sandbox", result.stderr);
    if (result.code === null) return yield* problem("judge-silent", output);
    return { code: result.code, output };
  }, Effect.scoped);

  interface Judged {
    readonly outcome: CheckOutcome;
    readonly output: string;
    readonly reason?: SkillTrialProblem;
  }
  const judgeAll = Effect.fn("SkillImprovement.judgeAll")(function* (
    repository: string,
    cwd: string,
    checks: readonly TrialCheck[],
    fresh: boolean,
    limit?: number,
  ) {
    const results: Judged[] = [];
    for (const [index, check] of checks.entries()) {
      const result = yield* inJudge(repository, cwd, check, fresh && index === 0, limit).pipe(
        Effect.map(({ code, output }): Judged => {
          const outcome = readOutcome(check.runner, code, output);
          const missing = code === 126 || code === 127;
          return {
            outcome,
            output,
            ...(outcome === "unavailable" ? { reason: missing ? "tools" : "judge-silent" } : {}),
          };
        }),
        Effect.catchTags({
          TrialProblem: ({ reason, detail = "" }) =>
            Effect.succeed<Judged>({ outcome: "unavailable", output: detail, reason }),
        }),
      );
      if (result.outcome === "unavailable") return result;
      results.push(result);
    }
    return {
      outcome: worst(results.map(({ outcome }) => outcome)),
      output: results.map(({ output }) => output).join("\n"),
    } satisfies Judged as Judged;
  });
  const runChecks = (...input: Parameters<typeof judgeAll>) =>
    judgeAll(...input).pipe(Effect.map(({ outcome }) => outcome));

  const place = Effect.fnUntraced(function* (cwd: string, files: WorkTask["placed"]) {
    for (const { file, text } of files ?? []) {
      const target = path.join(cwd, file);
      yield* text === null ? fs.remove(target, { force: true }) : fs.writeFileString(target, text);
    }
  });

  /** A clean checkout of the start with the given work and the later tests. */
  const withJudge = <A, E, R>(
    task: Omit<WorkTask, "prompt" | "finishedAt" | "hidden">,
    end: string,
    work: { readonly from: string; readonly files: readonly string[] },
    use: (cwd: string) => Effect.Effect<A, E, R>,
  ) =>
    worktrees.checkout(task.repository, task.start, (cwd) =>
      Effect.gen(function* () {
        yield* place(cwd, task.placed);
        yield* carry(work.from, cwd, work.files);
        const mixed = task.judges.filter((file) => !isJudgeFile(file));
        if (!(yield* carry(end, cwd, task.judges.filter(isJudgeFile)))) return;
        // A Rust file can hold its own tests: the agent's code stays, the later tests go in.
        for (const file of mixed) {
          const judge = yield* read(path.join(end, file));
          const source = yield* read(path.join(cwd, file));
          if (judge === undefined || source === undefined) continue;
          yield* fs.writeFileString(path.join(cwd, file), withTestsOf(source, judge));
        }
        return yield* use(cwd);
      }),
    );

  /** What the later tests need to know and the start does not say. */
  const newNames = Effect.fnUntraced(function* (
    repository: string,
    base: string,
    prompt: string,
    added: { readonly source: string; readonly test: string },
  ) {
    const absent = Effect.fnUntraced(function* (items: Iterable<string>, whole: boolean) {
      const missing: string[] = [];
      for (const item of items) {
        if (prompt.includes(item)) continue;
        const found = yield* git(repository, [
          "grep",
          "-qF",
          ...(whole ? ["-w"] : []),
          "-e",
          item,
          base,
        ]);
        if (found === undefined) missing.push(item);
        if (missing.length > MAX_NAMES) break;
      }
      return missing;
    });
    const testWords = words(added.test);
    const testTexts = texts(added.test);
    const names = yield* absent(
      [...words(added.source.replace(/"(?:[^"\\]|\\.)*"/gu, ""))].filter((word) =>
        testWords.has(word),
      ),
      true,
    );
    const messages = yield* absent(
      [...texts(added.source)].filter((text) => testTexts.has(text)),
      false,
    );
    if (names.length + messages.length > MAX_NAMES) return;
    const declared = names.map((name) => {
      const line = added.source
        .split("\n")
        .find((item) =>
          new RegExp(
            `\\b(?:function|const|class|interface|type|fn|struct|enum|trait|def|func)\\s+(?:\\([^)]*\\)\\s*)?${name}\\b`,
            "u",
          ).test(item),
        );
      return line
        ? line
            .replace(/\s*(?:\{|=>|= ).*$/u, "")
            .trim()
            .slice(0, 200)
        : name;
    });
    return [
      ...(declared.length > 0
        ? [`Other code expects these new names: ${[...new Set(declared)].join("; ")}`]
        : []),
      ...(messages.length > 0
        ? [
            `Other code expects these exact texts: ${messages.map((item) => JSON.stringify(item)).join("; ")}`,
          ]
        : []),
    ].join("\n");
  });

  interface Commit {
    readonly id: string;
    readonly base: string;
    readonly finishedAt: number;
    readonly prompt: string;
    readonly tests: readonly string[];
    readonly sources: readonly string[];
    readonly judges: readonly string[];
    readonly effort: number;
  }

  const readCommits = Effect.fn("SkillImprovement.readCommits")(function* (
    repository: string,
    scope: string,
  ) {
    const log = yield* git(
      repository,
      [
        "-c",
        "core.quotePath=false",
        "log",
        "--first-parent",
        "--diff-merges=first-parent",
        "--no-renames",
        "--numstat",
        `--max-count=${MAX_COMMITS}`,
        "--format=%x01%H%x00%P%x00%ct%x00%s%x00%b%x00",
        "HEAD",
        "--",
        scope || ".",
      ],
      16_777_216,
    );
    const commits: Commit[] = [];
    const gaps: WorkGap[] = [];
    for (const entry of log?.split("\x01").slice(1) ?? []) {
      const [id = "", parents = "", date = "", subject = "", body = "", stats = ""] =
        entry.split("\0");
      const base = parents.split(" ")[0] ?? "";
      // The title of a merge names a branch, not a task.
      const prompt = taskText(parents.includes(" ") ? "" : subject, body);
      const files = stats.split("\n").flatMap((line) => {
        const [plus, minus, file] = line.split("\t");
        return file ? [{ file, lines: Number(plus) + Number(minus) }] : [];
      });
      const sources = files.filter(({ file }) => isWorkFile(file));
      if (!base || prompt.length < 12 || !sources.some(({ file }) => isCode(file))) continue;
      const tests = files.map(({ file }) => file).filter(isTestFile);
      const effort = sources.reduce((sum, { lines }) => sum + lines, 0);
      const rust = sources.map(({ file }) => file).filter((file) => file.endsWith(".rs"));
      if (tests.length === 0 && rust.length === 0) {
        gaps.push("no-tests");
        continue;
      }
      if (sources.length > MAX_SOURCES || tests.length > MAX_TESTS || !(effort <= MAX_LINES)) {
        gaps.push("too-large");
        continue;
      }
      commits.push({
        id,
        base,
        finishedAt: Number(date) * 1000,
        prompt,
        tests,
        sources: sources.map(({ file }) => file),
        judges: [...files.map(({ file }) => file).filter(isJudgeFile), ...rust],
        effort,
      });
    }
    return {
      gaps,
      commits: commits.toSorted(
        (a, b) =>
          Number(fixes.test(b.prompt.split("\n")[0]!)) -
            Number(fixes.test(a.prompt.split("\n")[0]!)) || b.finishedAt - a.finishedAt,
      ),
    };
  });

  const proveCommit = Effect.fn("SkillImprovement.proveCommit")(
    function* (repository: string, commit: Commit) {
      const show = (revision: string, file: string) =>
        git(repository, ["show", `${revision}:${file}`]);
      return yield* worktrees.checkout(repository, commit.id, (end) =>
        Effect.gen(function* () {
          const checks: TrialCheck[] = [];
          const addedTests: string[] = [];
          for (const file of new Set([...commit.tests, ...commit.judges])) {
            const inside = !isJudgeFile(file);
            if (!inside && !commit.tests.includes(file)) continue;
            const text = yield* read(path.join(end, file));
            if (text === undefined) continue;
            const begin = inside ? rustTestsBegin(text) : 0;
            if (begin === undefined) continue;
            const earlier = (yield* show(commit.base, file)) ?? "";
            let names: readonly string[] = [];
            if (file.endsWith(".rs")) {
              names = changedRustTests(text, earlier);
              if (names.length === 0) continue;
            }
            const known = new Set(earlier.split("\n"));
            addedTests.push(
              ...text
                .split("\n")
                .slice(begin)
                .filter((line) => !known.has(line)),
            );
            const check = yield* checkFor(end, file, names);
            if (!check) return "no-command" as const;
            checks.push(check);
          }
          if (checks.length === 0) return "no-tests" as const;
          const addedSource: string[] = [];
          for (const file of commit.sources) {
            const text = (yield* read(path.join(end, file))) ?? "";
            const known = new Set(((yield* show(commit.base, file)) ?? "").split("\n"));
            addedSource.push(
              ...text
                .split("\n")
                .slice(0, file.endsWith(".rs") ? rustTestsBegin(text) : undefined)
                .filter((line) => !known.has(line)),
            );
          }
          const names = yield* newNames(repository, commit.base, commit.prompt, {
            source: addedSource.join("\n"),
            test: addedTests.join("\n"),
          });
          if (names === undefined) return "unknown-names" as const;
          const task: WorkTask = {
            id: commit.id,
            source: "past",
            repository,
            start: commit.base,
            end: commit.id,
            prompt: [commit.prompt, names].filter(Boolean).join("\n\n"),
            judges: commit.judges,
            checks,
            finishedAt: commit.finishedAt,
            hidden: isHeldOut(commit.id),
            effort: commit.effort,
          };
          const gap = yield* withJudge(task, end, { from: end, files: [] }, (before) =>
            Effect.gen(function* () {
              const first = yield* runChecks(repository, before, checks, true);
              if (first === "unavailable") return "cannot-run" as const;
              if (first === "passed") return "passes-before" as const;
              return yield* withJudge(task, end, { from: end, files: commit.sources }, (after) =>
                Effect.gen(function* () {
                  for (let repetition = 0; repetition < 3; repetition++) {
                    const outcome = yield* runChecks(repository, after, checks, repetition === 0);
                    // Code that worked for its author and does not build here lacks older packages.
                    if (outcome === "unavailable" || outcome === "broken") {
                      return "cannot-run" as const;
                    }
                    if (outcome !== "passed") {
                      return repetition === 0 ? ("fails-after" as const) : ("unstable" as const);
                    }
                  }
                  for (let repetition = 0; repetition < 2; repetition++) {
                    const outcome = yield* runChecks(repository, before, checks, repetition === 0);
                    if (outcome !== first) return "unstable" as const;
                  }
                  return "proved" as const;
                }),
              );
            }),
          );
          return gap === "proved" ? task : (gap ?? ("cannot-run" as const));
        }),
      );
    },
    Effect.orElseSucceed((): WorkTask | WorkGap => "cannot-run"),
  );

  /** Whether the project's own type check finds the fault. `undefined` if it has none that works. */
  const findsFault = Effect.fnUntraced(function* (
    repository: string,
    cwd: string,
    file: string,
    known: Map<string, readonly string[] | null>,
    placeAgain: Effect.Effect<void, PlatformError.PlatformError>,
    restore: Effect.Effect<void, PlatformError.PlatformError>,
  ) {
    if (!/\.[cm]?tsx?$/u.test(file)) return undefined;
    const folders = file
      .split("/")
      .map((_, index, parts) => parts.slice(0, -index - 1).join("/"))
      .slice(0, -1);
    let dir = "";
    for (const folder of [...folders, ""]) {
      if (yield* fs.exists(path.join(cwd, folder, "tsconfig.json"))) {
        dir = folder;
        break;
      }
    }
    const run = (command: readonly string[]) =>
      inJudge(repository, cwd, { runner: "node", dir: "", command }, false).pipe(
        Effect.map(({ code }): number | undefined => code),
        Effect.catchTags({ TrialProblem: () => Effect.undefined }),
      );
    const commands = [
      ["tsc", "--noEmit", "-p", dir || "."],
      ["tsgo", "--noEmit", "-p", dir || "."],
      ["effect-tsgo", "vp", "check", "--no-fmt", file],
      ["vp", "check", "--no-fmt", file],
    ];
    const key = dir;
    let command = known.get(key);
    if (command === undefined) {
      yield* restore;
      command = null;
      for (const item of commands) {
        if ((yield* run(item)) === 0) {
          command = item;
          break;
        }
      }
      known.set(key, command);
      yield* placeAgain;
    }
    if (command === null) return undefined;
    return (
      (yield* run(
        command.map((part) => (part.endsWith(".ts") || part.endsWith(".tsx") ? file : part)),
      )) !== 0
    );
  });

  /** The files that a file imports from its own project, nearest first. */
  const importsOf = (file: string, text: string, sources: readonly string[]) => {
    const folder = path.dirname(file);
    if (file.endsWith(".go")) return sources.filter((item) => path.dirname(item) === folder);
    const stems = new Set<string>();
    const exact = new Set<string>();
    for (const line of text.split("\n")) {
      for (const [, target] of line.matchAll(
        /(?:from|import|require)\s*\(?\s*["'](\.[^"']+)["']/gu,
      )) {
        exact.add(path.join(folder, target!).replace(/\.[cm]?[jt]sx?$/u, ""));
      }
      if (file.endsWith(".py") && /^\s*(?:from|import)\s/u.test(line)) {
        for (const [word] of line.matchAll(/\w+/gu)) stems.add(word);
      }
      if (file.endsWith(".rs")) {
        for (const [, word] of line.matchAll(/\b(?:crate|super|self)::(\w+)/gu)) stems.add(word!);
      }
    }
    const bare = (item: string) => item.replace(/(?:\/(?:mod|index))?\.\w+$/u, "");
    return sources
      .filter(
        (item) =>
          item !== file && path.extname(item).slice(1, 3) === path.extname(file).slice(1, 3),
      )
      .filter(
        (item) =>
          exact.has(bare(item)) ||
          exact.has(item.replace(/\.\w+$/u, "")) ||
          stems.has(path.basename(bare(item))),
      )
      .toSorted((a, b) => Number(path.dirname(b) === folder) - Number(path.dirname(a) === folder));
  };

  const order = (text: string) =>
    [...text].reduce((hash, char) => (Math.imul(hash, 33) ^ char.charCodeAt(0)) >>> 0, 5381);

  /** Test files, those that `prefer` names first. A Rust file with its own tests is one too. */
  const testFiles = (files: readonly string[], rust: readonly string[], prefer: string) => {
    const mentioned = (file: string) =>
      prefer.includes(file) || prefer.includes(path.basename(file));
    return [...files.filter(isTestFile), ...rust].toSorted(
      (a, b) => Number(mentioned(b)) - Number(mentioned(a)) || order(a) - order(b),
    );
  };

  /** The source files that a test works with, the one it is named after first. */
  const coveredBy = Effect.fnUntraced(function* (
    cwd: string,
    test: string,
    text: string,
    sources: readonly string[],
  ) {
    const name = path
      .basename(test)
      .replace(/\.(?:test|spec)\.\w+$|_test\.(?:py|go)$|Tests?\.swift$|\.\w+$/u, "")
      .replace(/^test_/u, "");
    const same = sources.filter(
      (file) =>
        path.basename(file).replace(/\.\w+$/u, "") === name &&
        path.extname(file).slice(1, 3) === path.extname(test).slice(1, 3),
    );
    const named = isJudgeFile(test) ? same.slice(0, same.length === 1 ? 1 : 0) : [test];
    const first = named[0];
    const direct = importsOf(test, text, sources);
    const next = first ? importsOf(first, (yield* read(path.join(cwd, first))) ?? "", sources) : [];
    let found = [...new Set([...named, ...direct, ...next])];
    if (found.length === 0 && test.endsWith(".py")) {
      // `import package` says nothing about the file, so the names that a test uses decide.
      const used = words(text);
      const scored: Array<readonly [string, number]> = [];
      for (const file of sources.filter((item) => item.endsWith(".py")).slice(0, 200)) {
        const source = (yield* read(path.join(cwd, file))) ?? "";
        const names = [...source.matchAll(/^(?:def|class) (\w+)/gmu)].map((match) => match[1]!);
        scored.push([file, names.filter((item) => used.has(item)).length]);
      }
      found = scored
        .filter(([, score]) => score > 0)
        .toSorted(([, a], [, b]) => b - a)
        .map(([file]) => file);
    }
    return found.slice(0, FILES_PER_TASK);
  });

  /** The other tests that a fault breaks: all tests where one command runs them, else the nearest. */
  const othersThatFail = Effect.fn("SkillImprovement.othersThatFail")(function* (
    repository: string,
    cwd: string,
    check: TrialCheck,
    faults: ReadonlyArray<{ readonly file: string }>,
    tests: readonly string[],
    suites: Map<string, Suite>,
  ) {
    const suite = suites.get(check.dir);
    const failing = (one: TrialCheck) =>
      judgeAll(repository, cwd, [one], true, suite?.limit).pipe(
        Effect.map(({ outcome, output, reason }) =>
          outcome === "broken" || reason === "judge-timeout"
            ? ["\0broken"]
            : failedTests(one.runner, output).map(({ name }) => name),
        ),
      );
    // Parametrized tests fail once for each case, so names are fewer than failures.
    const command = suite && wholeSuite(check, (suite.usual.size + MAX_OTHER_TESTS) * 10);
    if (command) {
      return [...new Set(yield* failing({ ...check, command }))].filter(
        (name) => !suite.usual.has(name),
      );
    }
    const reached = faults.map(({ file }) => file);
    const near: string[] = [];
    for (const file of tests) {
      if (near.length === MAX_NEAR_FILES) break;
      const text = file === check.test ? undefined : yield* read(path.join(cwd, file));
      if (text !== undefined && importsOf(file, text, reached).length > 0) near.push(file);
    }
    const found: string[] = [];
    for (const file of near) {
      const other = yield* checkFor(cwd, file);
      if (other) found.push(...(yield* failing(other)));
    }
    return [...new Set(found)];
  });

  /**
   * Faults in up to three files that one test needs, each of which makes that test fail alone. So
   * the work is done only when all are repaired. The tests that show them are taken out and put
   * into words.
   */
  const makeFaults = Effect.fn("SkillImprovement.makeFaults")(
    function* (
      repository: string,
      head: string,
      finishedAt: number,
      cwd: string,
      test: string,
      files: { readonly sources: readonly string[]; readonly tests: readonly string[] },
      typeChecks: Map<string, readonly string[] | null>,
      suites: Map<string, Suite>,
      used: Set<string>,
      spare: FoundFault[],
    ) {
      const originals = new Map<string, string>();
      const original = Effect.fnUntraced(function* (file: string) {
        const text = originals.get(file) ?? (yield* read(path.join(cwd, file)));
        if (text !== undefined) originals.set(file, text);
        return text;
      });
      const put = (file: string, text: string | null) => place(cwd, [{ file, text }]);
      const restore = Effect.suspend(() =>
        Effect.forEach(originals, ([file, text]) => put(file, text), { discard: true }),
      );
      const testText = yield* original(test);
      if (testText === undefined) return "no-fault" as const;
      const check = yield* checkFor(cwd, test);
      if (!check) return "no-command" as const;
      let limit: number | undefined;
      const run = (one = check) => judgeAll(repository, cwd, [one], true, limit);
      const covered = yield* coveredBy(cwd, test, testText, files.sources);
      if (covered.length === 0) return "no-fault" as const;
      const begun = yield* Clock.currentTimeMillis;
      if ((yield* run()).outcome !== "passed") return "cannot-run" as const;
      const took = (yield* Clock.currentTimeMillis) - begun;
      const suite = wholeSuite(check);
      if (suite && !suites.has(check.dir)) {
        const start = yield* Clock.currentTimeMillis;
        const { outcome, output } = yield* run({ ...check, command: suite });
        if (outcome === "passed" || outcome === "failed") {
          suites.set(check.dir, {
            usual: new Set(failedTests(check.runner, output).map(({ name }) => name)),
            limit: 20_000 + ((yield* Clock.currentTimeMillis) - start) * 3,
          });
        }
      }

      // A fault can make a test wait for ever. The first run also filled the build cache.
      limit = 20_000 + took * 3;

      return yield* Effect.gen(function* () {
        const near = files.tests.filter(
          (file) =>
            file === test || (test.endsWith(".go") && path.dirname(file) === path.dirname(test)),
        );
        const time = limit!;
        /** The failed tests as a report. `undefined` if a reader could not go by it. */
        const describe = Effect.fnUntraced(function* (output: string, places = near) {
          // A panic in Go ends the run, so the other failing tests stay unknown.
          if (check.runner === "go" && /^panic: /mu.test(output)) return;
          const failures = failedTests(check.runner, output);
          if (failures.length === 0 || failures.length > MAX_EXAMPLES) return;
          const blocks = new Map<string, Block[]>();
          const examples: Array<FailedTest & { example: string }> = [];
          for (const failure of failures) {
            for (const file of places) {
              const text = yield* original(file);
              const block = text === undefined ? undefined : findTest(file, text, failure.name);
              const example = block && exampleOf(text!, block, failure.name);
              if (!block || example === undefined) continue;
              blocks.set(file, [...(blocks.get(file) ?? []), block]);
              examples.push({ ...failure, example });
              break;
            }
          }
          if (examples.length !== failures.length) return;
          const prompt = symptomText(examples);
          if (prompt.length > MAX_PROMPT) return;
          return { blocks, prompt, crashes: failures.some(({ message }) => crash.test(message)) };
        });

        const until = (yield* Clock.currentTimeMillis) + SEARCH_TIME;
        const seen = new Set<WorkGap>();
        let tries = 0;
        const faults: FoundFault[] = [];
        const kept = new Set(spare.map(({ file, fault }) => `${file}:${fault.line}`));
        // Different files first. A second fault in the same file is better than one alone.
        for (const [round, file] of [...covered, ...covered].entries()) {
          if (faults.length === MAX_FAULTS || tries >= MAX_TRIES) break;
          if (round >= covered.length && faults.length > 1) break;
          const source = yield* original(file);
          if (source === undefined) continue;
          // An error that names its place is easier than a wrong result, so it comes second.
          let loud: (typeof faults)[number] | undefined;
          for (const fault of chooseFaults(
            possibleFaults(file, source, rustTestsBegin(source)).filter(
              // Tasks with the same fault would count one finding twice.
              ({ line }) => !used.has(`${file}:${line}`) && !kept.has(`${file}:${line}`),
            ),
            source,
            testText,
          )) {
            const close = faults.some(
              (item) =>
                item.file === file && Math.abs(item.fault.line - fault.line) < FAULT_DISTANCE,
            );
            if (close) continue;
            if (tries++ >= MAX_TRIES || (yield* Clock.currentTimeMillis) > until) break;
            const putFault = put(file, fault.text);
            yield* putFault;
            const { outcome, output } = yield* run();
            const told = outcome === "failed" ? yield* describe(output) : undefined;
            const found =
              told &&
              (yield* findsFault(repository, cwd, file, typeChecks, putFault, put(file, source)));
            yield* put(file, source);
            if (outcome === "passed" || outcome === "unavailable") continue;
            if (outcome !== "failed") seen.add("found-by-build");
            else if (!told) seen.add("no-example");
            else if (
              found ||
              (found === undefined && /\.[cm]?tsx?$/u.test(file) && !keepsTypes(fault))
            ) {
              seen.add("found-by-build");
            } else {
              yield* putFault;
              const one = [{ file }];
              const all = yield* othersThatFail(repository, cwd, check, one, files.tests, suites);
              yield* put(file, source);
              if (all.length > MAX_OTHER_TESTS) {
                seen.add("shown-elsewhere");
                continue;
              }
              const lines = source.split("\n").length - fault.text.split("\n").length;
              const effort = lines + (told.crashes ? 40 : 100);
              const found = { file, fault, lines, effort, test, check, limit: time };
              if (told.crashes) {
                loud ??= found;
                continue;
              }
              faults.push(found);
              loud = undefined;
              break;
            }
          }
          if (loud) faults.push(loud);
        }
        // The hardest first, so that a smaller choice keeps them.
        faults.sort((a, b) => b.effort - a.effort);
        const own = faults[0];
        if (own && faults.length === 1 && own.effort < SINGLE_EFFORT) {
          // Easy alone, so it goes together with the faults of other tests.
          for (const item of spare) {
            if (faults.length >= MAX_FAULTS) break;
            const apart = faults.every(
              ({ file, fault }) =>
                file !== item.file || Math.abs(fault.line - item.fault.line) >= FAULT_DISTANCE,
            );
            const alike = item.check.runner === check.runner && item.check.dir === check.dir;
            if (apart && alike && !used.has(`${item.file}:${item.fault.line}`)) faults.push(item);
          }
          if (faults.length === 1) {
            spare.push(own);
            return "too-easy" as const;
          }
        }
        for (let count = faults.length; count > 0; count--) {
          const chosen = faults.slice(0, count);
          if (count === 1 && chosen[0]!.effort < SINGLE_EFFORT) {
            seen.add("too-easy");
            spare.push(chosen[0]!);
            break;
          }
          const checks = [...new Map(chosen.map((item) => [item.test, item.check])).values()];
          const shownBy = [...new Set(chosen.map((item) => item.test))];
          const most = Math.max(...chosen.map((item) => item.limit));
          const runAll = (some = checks) => judgeAll(repository, cwd, some, true, most);
          yield* restore;
          const placed = new Map<string, string | null>();
          const faulted = new Map<string, string>();
          for (const file of new Set(chosen.map((item) => item.file))) {
            const text = withFaults(
              (yield* original(file))!,
              chosen.flatMap((item) => (item.file === file ? [item.fault] : [])),
            );
            faulted.set(file, text);
            placed.set(file, text);
            yield* put(file, text);
          }
          const shown = yield* runAll();
          const report =
            shown.outcome === "failed"
              ? yield* describe(shown.output, [...new Set([...near, ...shownBy])])
              : undefined;
          if (!report) {
            seen.add("no-example");
            continue;
          }
          const { blocks, prompt } = report;
          const named = [...placed.keys(), ...blocks.keys()].map((file) => path.basename(file));
          if (named.some((name) => prompt.includes(name))) {
            seen.add("no-example");
            continue;
          }

          const takeOut = Effect.fnUntraced(function* (file: string, found: readonly Block[]) {
            const text = yield* original(file);
            if (text === undefined) return;
            const fault = faulted.get(file);
            const left = withoutTests(file, text, found);
            const next = fault !== undefined && left !== null ? withTestsOf(fault, left) : left;
            placed.set(file, next);
            yield* put(file, next);
          });
          const told = [...blocks.keys()];
          for (const [file, found] of blocks) yield* takeOut(file, found);
          // Without any test left, a runner has nothing to say.
          const left = checks.filter((_, index) => placed.get(shownBy[index]!) !== null);
          const { outcome } = yield* runAll(left);
          if (outcome === "failed" || outcome === "broken") continue;

          const showing = yield* othersThatFail(
            repository,
            cwd,
            check,
            chosen,
            files.tests,
            suites,
          );
          if (showing.length > MAX_OTHER_TESTS) {
            seen.add("shown-elsewhere");
            continue;
          }
          for (const name of showing) {
            for (const file of files.tests) {
              const text = yield* original(file);
              const block = text === undefined ? undefined : findTest(file, text, name);
              if (!block) continue;
              blocks.set(file, [...(blocks.get(file) ?? []), block]);
              yield* takeOut(file, blocks.get(file)!);
            }
          }
          if (
            showing.length > 0 &&
            (yield* othersThatFail(repository, cwd, check, chosen, files.tests, suites)).length > 0
          ) {
            seen.add("shown-elsewhere");
            continue;
          }

          // The proof: with every test back, failed three times with the faults and passed without.
          const judges = [...new Set([...shownBy, ...told])];
          const faulty = Effect.forEach(
            [...new Set([...placed.keys(), ...judges])],
            (file) => put(file, faulted.get(file) ?? originals.get(file)!),
            { discard: true },
          );
          yield* restore;
          yield* faulty;
          const again: CheckOutcome[] = [];
          for (let repetition = 0; repetition < 2; repetition++) {
            again.push(yield* runChecks(repository, cwd, checks, repetition === 0));
          }
          yield* restore;
          for (let repetition = 0; repetition < 3; repetition++) {
            again.push(yield* runChecks(repository, cwd, checks, repetition === 0));
          }
          if (again.join() !== "failed,failed,passed,passed,passed") return "unstable" as const;
          return {
            id: `${head.slice(0, 12)}:${test}:${chosen.map(({ fault }) => `${fault.line}-${fault.kind}`).join("+")}`,
            source: "made-up",
            repository,
            start: head,
            end: head,
            prompt,
            judges,
            checks,
            faults: chosen.map(({ file, fault }) => `${file}:${fault.line}`),
            placed: [...placed].map(([file, text]) => ({ file, text })),
            effort: chosen.reduce((sum, item) => sum + item.effort, 0),
            finishedAt,
            hidden: isHeldOut(test),
          } satisfies WorkTask;
        }
        return (
          (["shown-elsewhere", "too-easy", "no-example", "found-by-build"] as const).find((gap) =>
            seen.has(gap),
          ) ?? ("no-fault" as const)
        );
      }).pipe(Effect.ensuring(restore.pipe(Effect.ignore)));
    },
    Effect.orElseSucceed((): WorkTask | WorkGap => "cannot-run"),
  );

  const locate = Effect.fnUntraced(function* (root: string) {
    const top = (yield* git(root, ["rev-parse", "--show-toplevel"]))?.trim();
    const prefix = (yield* git(root, ["rev-parse", "--show-prefix"]))?.trim();
    if (!top || prefix === undefined) return;
    return { repository: top, scope: prefix.replace(/\/$/u, "") };
  });

  /** Looks until enough tasks are proved. No model runs, and the project stays as it is. */
  const collect = Effect.fnUntraced(function* <A>(
    items: readonly A[],
    wanted: number,
    prove: (item: A) => Effect.Effect<WorkTask | WorkGap>,
    note: (item: A, result: WorkTask | WorkGap) => Effect.Effect<void>,
    earlier: readonly WorkGap[] = [],
  ) {
    const tasks: WorkTask[] = [];
    const gaps = new Map<WorkGap, number>();
    const miss = (gap: WorkGap) => gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
    earlier.forEach(miss);
    let looked = 0;
    for (const item of items) {
      if (tasks.length >= wanted) break;
      looked++;
      const result = yield* prove(item);
      yield* note(item, result);
      if (typeof result === "object") tasks.push(result);
      else miss(result);
      yield* Effect.logDebug(typeof result === "object" ? `proved ${result.id}` : result);
    }
    return {
      tasks,
      looked: looked + earlier.length,
      gaps: Object.fromEntries(gaps),
    } satisfies WorkCount;
  });

  const pastTasks = Effect.fn("SkillImprovement.pastTasks")(function* (
    root: string,
    wanted: number,
    known: Known = noMemory,
  ) {
    const place = yield* locate(root);
    if (!place) return { tasks: [], looked: 0, gaps: {} } satisfies WorkCount;
    const { commits, gaps } = yield* readCommits(place.repository, place.scope);
    return yield* collect(
      commits,
      wanted,
      (commit) => {
        const before = known.past(commit.id);
        return before === undefined
          ? proveCommit(place.repository, commit)
          : Effect.succeed(before);
      },
      (commit, result) => known.keep("past", commit.id, result),
      gaps,
    );
  });

  const madeUpTasks = Effect.fn("SkillImprovement.madeUpTasks")(
    function* (root: string, wanted: number, prefer = "", known: Known = noMemory) {
      const nothing: WorkCount = { tasks: [], looked: 0, gaps: {} };
      const place = yield* locate(root);
      if (!place) return nothing;
      const { repository, scope } = place;
      const head = (yield* git(repository, ["rev-parse", "--verify", "HEAD"]))?.trim();
      const date = yield* git(repository, ["show", "-s", "--format=%ct", "HEAD"]);
      const tree = yield* git(
        repository,
        ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", scope || "."],
        33_554_432,
      );
      if (!head || !tree) return nothing;
      const rust = yield* git(repository, [
        "grep",
        "-lzE",
        "^#\\[cfg\\(test\\)\\]",
        "HEAD",
        "--",
        scope ? `${scope}/**/*.rs` : "*.rs",
      ]);
      const all = tree.split("\0").filter(Boolean);
      const inside = (rust?.split("\0") ?? [])
        .map((item) => item.replace(/^HEAD:/u, ""))
        .filter((file) => file && isWorkFile(file));
      const tests = testFiles(all, inside, prefer);
      const files = { tests, sources: all.filter((file) => isWorkFile(file) && isCode(file)) };
      const typeChecks = new Map<string, readonly string[] | null>();
      const suites = new Map<string, Suite>();
      const used = new Set<string>();
      const spare: FoundFault[] = [];
      return yield* worktrees.checkout(repository, head, (cwd) =>
        collect(
          tests,
          wanted,
          (test) => {
            const before = known.madeUp(test);
            return before === undefined
              ? makeFaults(
                  repository,
                  head,
                  Number(date) * 1000,
                  cwd,
                  test,
                  files,
                  typeChecks,
                  suites,
                  used,
                  spare,
                )
              : Effect.succeed(before);
          },
          (test, result) => {
            if (typeof result === "object") result.faults?.forEach((fault) => used.add(fault));
            return known.keep("made-up", test, result);
          },
        ),
      );
    },
    Effect.orElseSucceed((): WorkCount => ({ tasks: [], looked: 0, gaps: {} })),
  );

  /** The agent sees one commit that already has the fault, so no history shows the right code. */
  const hideHistory = Effect.fnUntraced(function* (cwd: string) {
    yield* fs.remove(path.join(cwd, ".git"), { recursive: true, force: true });
    yield* fs.remove(path.join(path.dirname(cwd), "objects"), { recursive: true, force: true });
    for (const args of [
      ["init", "-q"],
      ["add", "-A", "-f"],
      ["commit", "-q", "--no-verify", "--no-gpg-sign", "-m", "Start"],
    ]) {
      const result = yield* runner.run({
        ...trialCommand(platform, { kind: "git", cwd, writable: cwd }, [
          "git",
          "-c",
          "user.name=Fox",
          "-c",
          "user.email=fox@localhost",
          ...args,
        ]),
        cwd,
        timeout: "1 minute",
        maxOutputBytes: 65_536,
        outputMode: "truncate",
      });
      if (result.code !== 0) return false;
    }
    return true;
  });

  /** Lets an agent do the task, then judges only its work in a second checkout. */
  const play = Effect.fn("SkillImprovement.playWork")(
    function* <E, R>(task: WorkTask, agent: (cwd: string) => Effect.Effect<boolean, E, R>) {
      return yield* worktrees.checkout(task.repository, task.start, (cwd) =>
        Effect.gen(function* () {
          yield* place(cwd, task.placed);
          if (task.placed && !(yield* hideHistory(cwd))) return yield* problem("checkout");
          const timedOut = yield* agent(cwd);
          const status = yield* git(cwd, [
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "--no-renames",
            "-z",
            "--",
            ".",
            ":(exclude,glob)**/node_modules/**",
          ]);
          if (status === undefined) return yield* problem("checkout");
          const files = status
            .split("\0")
            .map((item) => item.slice(3))
            .filter((file) => file && isWorkFile(file));
          const result = yield* worktrees.checkout(task.repository, task.end, (end) =>
            withJudge(task, end, { from: cwd, files }, (judge) =>
              judgeAll(task.repository, judge, task.checks, true),
            ),
          );
          if (!result) return yield* problem("checkout");
          // The same tests ended in time before, so the agent's code hangs.
          if (result.reason === "judge-timeout") {
            return { outcome: "failed" as const, reason: result.reason };
          }
          if (result.outcome === "unavailable") {
            return yield* problem(result.reason ?? "judge-silent", result.output);
          }
          return {
            outcome: result.outcome === "passed" ? ("passed" as const) : ("failed" as const),
            ...(timedOut ? { reason: "agent-timeout" as const } : {}),
          };
        }),
      );
    },
    (effect) => Effect.catch(effect, (cause) => Effect.succeed(withoutResult(asProblem(cause)))),
  );

  return { pastTasks, madeUpTasks, play, release };
});
