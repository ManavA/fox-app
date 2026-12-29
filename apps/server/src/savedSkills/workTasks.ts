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
  withTestsOf,
  type CheckOutcome,
  type TrialCheck,
} from "./trialChecks.ts";
import { keepsTypes, possibleFaults, type Fault } from "./trialFaults.ts";
import { isHeldOut } from "./trialCases.ts";
import { makeCarry } from "./trialCarry.ts";
import { agentDiff, type AgentRun } from "./trialEvents.ts";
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
export const WorkTask = Schema.Struct({
  id: Schema.String,
  /** Real past work, or working code with a fault that Fox put in. Results never mix the two. */
  source: Schema.Literals(["past", "made-up"]),
  repository: Schema.String,
  start: Schema.String,
  end: Schema.String,
  prompt: Schema.String,
  /** Files of the solution that decide the result. The agent does not see them. */
  judges: Schema.Array(Schema.String),
  checks: Schema.Array(Check),
  /** The file with the fault, and visible tests without the ones that show it. */
  placed: Schema.optionalKey(
    Schema.Array(Schema.Struct({ file: Schema.String, text: Schema.NullOr(Schema.String) })),
  ),
  /** `file:line` of the fault, so that no other task uses it again. */
  fault: Schema.optionalKey(Schema.String),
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
  | "no-example";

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
const MAX_TRIES = 24;
const SEARCH_TIME = 5 * 60_000;
const MAX_EXAMPLES = 5;
const MAX_PROMPT = 9_000;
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

/** A few faults of a file: in code that the test names, then mixed kinds. */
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
  return faults
    .toSorted((a, b) => near(b) - near(a) || place(a) - place(b) || rank(a) - rank(b))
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

  /** One fault that a test shows, told as a symptom. The tests that show it are taken out. */
  const makeFault = Effect.fn("SkillImprovement.makeFault")(
    function* (
      repository: string,
      head: string,
      finishedAt: number,
      cwd: string,
      test: string,
      files: { readonly sources: readonly string[]; readonly tests: readonly string[] },
      typeChecks: Map<string, readonly string[] | null>,
      used: Set<string>,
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
      // A fault can make a test wait for ever. The first run also filled the build cache.
      limit = 20_000 + took * 3;

      return yield* Effect.gen(function* () {
        const near = files.tests.filter(
          (file) =>
            file === test || (test.endsWith(".go") && path.dirname(file) === path.dirname(test)),
        );
        /** The failed tests as a report. `undefined` if a reader could not go by it. */
        const describe = Effect.fnUntraced(function* (output: string) {
          // A panic in Go ends the run, so the other failing tests stay unknown.
          if (check.runner === "go" && /^panic: /mu.test(output)) return;
          const failures = failedTests(check.runner, output);
          if (failures.length === 0 || failures.length > MAX_EXAMPLES) return;
          const blocks = new Map<string, Block[]>();
          const examples: Array<FailedTest & { example: string }> = [];
          for (const failure of failures) {
            for (const file of near) {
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
          return { blocks, prompt };
        });

        const until = (yield* Clock.currentTimeMillis) + SEARCH_TIME;
        const seen = new Set<WorkGap>();
        let tries = 0;
        for (const file of covered) {
          const source = yield* original(file);
          if (source === undefined) continue;
          const possible = possibleFaults(file, source, rustTestsBegin(source)).filter(
            // Tasks with the same fault would count one finding twice.
            ({ line }) => !used.has(`${file}:${line}`),
          );
          for (const fault of chooseFaults(possible, source, testText)) {
            if (tries++ >= MAX_TRIES || (yield* Clock.currentTimeMillis) > until) break;
            yield* restore;
            const putFault = put(file, fault.text);
            yield* putFault;
            const { outcome, output } = yield* run();
            if (outcome === "passed" || outcome === "unavailable") continue;
            if (outcome !== "failed") {
              seen.add("found-by-build");
              continue;
            }
            const report = yield* describe(output);
            if (!report) {
              seen.add("no-example");
              continue;
            }
            const { blocks, prompt } = report;
            const names = [file, ...blocks.keys()].map((name) => path.basename(name));
            if (names.some((name) => prompt.includes(name))) {
              seen.add("no-example");
              continue;
            }
            const found = yield* findsFault(
              repository,
              cwd,
              file,
              typeChecks,
              putFault,
              put(file, source),
            );
            if (
              found ||
              (found === undefined && /\.[cm]?tsx?$/u.test(file) && !keepsTypes(fault))
            ) {
              seen.add("found-by-build");
              continue;
            }

            const placed = new Map<string, string | null>([[file, fault.text]]);
            for (const [shownBy, tests] of blocks) {
              const left = withoutTests(shownBy, (yield* original(shownBy))!, tests);
              placed.set(
                shownBy,
                shownBy === file && left !== null ? withTestsOf(fault.text, left) : left,
              );
            }
            for (const [name, text] of placed) yield* put(name, text);
            // Without any test left, a runner has nothing to say.
            if (placed.get(test) !== null) {
              const { outcome } = yield* run();
              if (outcome === "failed" || outcome === "broken") continue;
            }

            // The proof: with every test back, failed three times with the fault and passed without.
            yield* restore;
            yield* putFault;
            const again: CheckOutcome[] = [];
            for (let repetition = 0; repetition < 2; repetition++) {
              again.push(yield* runChecks(repository, cwd, [check], repetition === 0));
            }
            yield* restore;
            for (let repetition = 0; repetition < 3; repetition++) {
              again.push(yield* runChecks(repository, cwd, [check], repetition === 0));
            }
            if (again.join() !== "failed,failed,passed,passed,passed") return "unstable" as const;
            return {
              id: `${head.slice(0, 12)}:${test}:${fault.line}-${fault.kind}`,
              source: "made-up",
              repository,
              start: head,
              end: head,
              prompt,
              judges: [...new Set([test, ...blocks.keys()])],
              checks: [check],
              placed: [...placed].map(([file, text]) => ({ file, text })),
              fault: `${file}:${fault.line}`,
              finishedAt,
              hidden: isHeldOut(test),
            } satisfies WorkTask;
          }
        }
        return (
          (["no-example", "found-by-build"] as const).find((gap) => seen.has(gap)) ??
          ("no-fault" as const)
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
      const used = new Set<string>();
      return yield* worktrees.checkout(repository, head, (cwd) =>
        collect(
          tests,
          wanted,
          (test) => {
            const before = known.madeUp(test);
            return before === undefined
              ? makeFault(repository, head, Number(date) * 1000, cwd, test, files, typeChecks, used)
              : Effect.succeed(before);
          },
          (test, result) => {
            if (typeof result === "object" && result.fault) used.add(result.fault);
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
    function* <E, R>(task: WorkTask, agent: (cwd: string) => Effect.Effect<AgentRun, E, R>) {
      return yield* worktrees.checkout(task.repository, task.start, (cwd) =>
        Effect.gen(function* () {
          yield* place(cwd, task.placed);
          if (task.placed && !(yield* hideHistory(cwd))) return yield* problem("checkout");
          const { timedOut, ...did } = yield* agent(cwd);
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
          const diff = yield* agentDiff(fs, path, git, cwd, status);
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
            return { outcome: "failed" as const, reason: result.reason, did: { ...did, diff } };
          }
          if (result.outcome === "unavailable") {
            return yield* problem(result.reason ?? "judge-silent", result.output);
          }
          return {
            outcome: result.outcome === "passed" ? ("passed" as const) : ("failed" as const),
            ...(timedOut ? { reason: "agent-timeout" as const } : {}),
            did: { ...did, diff },
          };
        }),
      );
    },
    (effect) => Effect.catch(effect, (cause) => Effect.succeed(withoutResult(asProblem(cause)))),
  );

  return { pastTasks, madeUpTasks, play, release };
});
