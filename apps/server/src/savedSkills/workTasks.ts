import * as HostProcess from "@t3tools/shared/HostProcess";
import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";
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
  /** Real past work, or working code with one fault that Fox put in. Results never mix the two. */
  source: Schema.Literals(["past", "made-up"]),
  repository: Schema.String,
  start: Schema.String,
  end: Schema.String,
  prompt: Schema.String,
  /** Files of the solution that decide the result. The agent does not see them. */
  judges: Schema.Array(Schema.String),
  checks: Schema.Array(Check),
  fault: Schema.optionalKey(Schema.Struct({ file: Schema.String, text: Schema.String })),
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
  | "found-by-build";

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
const FAULTS_PER_FILE = 5;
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

  /** Copies plain files between two checkouts. Refuses links, so nothing leaves the checkout. */
  const carry = Effect.fnUntraced(function* (from: string, to: string, files: readonly string[]) {
    for (const file of files) {
      const source = path.join(from, file);
      const target = path.join(to, file);
      const parent = path.dirname(target);
      yield* fs.makeDirectory(parent, { recursive: true });
      if ((yield* fs.realPath(parent)) !== parent) return false;
      yield* fs.remove(target, { force: true });
      if (!(yield* fs.exists(source))) continue;
      if ((yield* fs.realPath(source)) !== source) return false;
      if ((yield* fs.stat(source)).type !== "File") return false;
      yield* fs.copyFile(source, target);
    }
    return true;
  });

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
  ) {
    const kit = yield* tools.toolchain(check.runner, repository, check.dir, yield* cacheFolder);
    if (!kit) return;
    const usesPackages = ["vitest", "jest", "node"].includes(check.runner);
    const dependencies = usesPackages ? yield* tools.dependencies(repository, cwd, true) : [];
    if (!dependencies) return;
    const temp = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap(fs.realPath));
    const result = yield* runner
      .run({
        ...trialCommand(
          platform,
          { kind: "judge", cwd, home: realHome, temp, writable: true, tools: kit, dependencies },
          inPackage(check.dir, check.command, fresh && check.runner === "cargo"),
        ),
        cwd,
        timeout: check.runner === "cargo" || check.runner === "swift" ? "15 minutes" : "2 minutes",
        maxOutputBytes: 4_194_304,
        outputMode: "truncate",
      })
      .pipe(Effect.option);
    if (result._tag === "None" || result.value.code === null) return;
    return { code: result.value.code, output: `${result.value.stdout}\n${result.value.stderr}` };
  }, Effect.scoped);

  const runChecks = Effect.fn("SkillImprovement.runChecks")(function* (
    repository: string,
    cwd: string,
    checks: readonly TrialCheck[],
    fresh: boolean,
  ) {
    const outcomes: CheckOutcome[] = [];
    for (const [index, check] of checks.entries()) {
      const result = yield* inJudge(repository, cwd, check, fresh && index === 0);
      const outcome = result
        ? readOutcome(check.runner, result.code, result.output)
        : ("unavailable" as const);
      if (outcome === "unavailable") return outcome;
      outcomes.push(outcome);
    }
    return worst(outcomes);
  });

  const placeFault = (cwd: string, { fault }: Pick<WorkTask, "fault">) =>
    fault ? fs.writeFileString(path.join(cwd, fault.file), fault.text) : Effect.void;

  /** A clean checkout of the start with the given work and the later tests. */
  const withJudge = <A, E, R>(
    task: Omit<WorkTask, "prompt" | "finishedAt" | "hidden">,
    end: string,
    work: { readonly from: string; readonly files: readonly string[] },
    use: (cwd: string) => Effect.Effect<A, E, R>,
  ) =>
    worktrees.checkout(task.repository, task.start, (cwd) =>
      Effect.gen(function* () {
        yield* placeFault(cwd, task);
        if (!(yield* carry(work.from, cwd, work.files))) return;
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
      const rust = sources.map(({ file }) => file).filter((file) => file.endsWith(".rs"));
      if (tests.length === 0 && rust.length === 0) {
        gaps.push("no-tests");
        continue;
      }
      if (
        sources.length > MAX_SOURCES ||
        tests.length > MAX_TESTS ||
        !(sources.reduce((sum, { lines }) => sum + lines, 0) <= MAX_LINES)
      ) {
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
    place: Effect.Effect<void, PlatformError.PlatformError>,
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
        Effect.map((result) => result?.code),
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
      yield* place;
    }
    if (command === null) return undefined;
    return (
      (yield* run(
        command.map((part) => (part.endsWith(".ts") || part.endsWith(".tsx") ? file : part)),
      )) !== 0
    );
  });

  /** Test files with the one source file that each covers, those named in `prefer` first. */
  const coveredFiles = (files: readonly string[], rust: readonly string[], prefer: string) => {
    const sources = files.filter((file) => isWorkFile(file) && isCode(file));
    const byName = Map.groupBy(sources, (file) => path.basename(file).replace(/\.\w+$/u, ""));
    const pairs = new Map<string, string>();
    for (const file of rust) pairs.set(file, file);
    for (const test of files.filter(isTestFile)) {
      const name = path
        .basename(test)
        .replace(/\.(?:test|spec)\.\w+$|_test\.(?:py|go)$|Tests?\.swift$|\.\w+$/u, "")
        .replace(/^test_/u, "");
      const found = (byName.get(name) ?? []).filter(
        (file) => path.extname(file).slice(1, 3) === path.extname(test).slice(1, 3),
      );
      const beside = found.filter((file) => path.dirname(file) === path.dirname(test));
      const source = beside.length === 1 ? beside[0] : found.length === 1 ? found[0] : undefined;
      if (source && !pairs.has(source)) pairs.set(source, test);
    }
    const mentioned = (file: string) =>
      prefer.includes(file) || prefer.includes(path.basename(file));
    const order = (text: string) =>
      [...text].reduce((hash, char) => (Math.imul(hash, 33) ^ char.charCodeAt(0)) >>> 0, 5381);
    return [...pairs].toSorted(
      ([a, testA], [b, testB]) =>
        Number(mentioned(b) || mentioned(testB)) - Number(mentioned(a) || mentioned(testA)) ||
        order(a) - order(b),
    );
  };

  const makeFault = Effect.fn("SkillImprovement.makeFault")(
    function* (
      repository: string,
      head: string,
      finishedAt: number,
      cwd: string,
      source: string,
      test: string,
      typeChecks: Map<string, readonly string[] | null>,
    ) {
      const file = path.join(cwd, source);
      const original = yield* read(file);
      if (original === undefined) return "no-fault" as const;
      const check = yield* checkFor(cwd, test);
      if (!check) return "no-command" as const;
      const faults = possibleFaults(source, original, rustTestsBegin(original));
      if (faults.length === 0) return "no-fault" as const;
      const works = yield* runChecks(repository, cwd, [check], true);
      if (works !== "passed") return "cannot-run" as const;
      // One of each kind first, spread over the file.
      const rank = (fault: Fault) => (fault.line * 7_919) % 1_009;
      const kinds = Map.groupBy(
        faults.toSorted((a, b) => rank(a) - rank(b)),
        ({ kind }) => kind,
      );
      const chosen = faults
        .toSorted(
          (a, b) =>
            kinds.get(a.kind)!.indexOf(a) - kinds.get(b.kind)!.indexOf(b) || rank(a) - rank(b),
        )
        .slice(0, FAULTS_PER_FILE);
      let byBuild = 0;
      const restore = fs.writeFileString(file, original);
      return yield* Effect.gen(function* () {
        for (const fault of chosen) {
          const place = fs.writeFileString(file, fault.text);
          yield* place;
          const first = yield* runChecks(repository, cwd, [check], true);
          if (first === "broken") byBuild++;
          if (first !== "failed") continue;
          const found = yield* findsFault(repository, cwd, source, typeChecks, place, restore);
          if (
            found ||
            (found === undefined && /\.[cm]?tsx?$/u.test(source) && !keepsTypes(fault))
          ) {
            byBuild++;
            continue;
          }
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
            id: `${head.slice(0, 12)}:${source}:${fault.line}:${fault.kind}`,
            source: "made-up",
            repository,
            start: head,
            end: head,
            prompt: `This check fails: \`${check.command.join(" ")}\`${check.dir ? ` in ${check.dir}` : ""}. Find the fault in the code and fix it. The tests are right.`,
            judges: [test],
            checks: [check],
            fault: { file: source, text: fault.text },
            finishedAt,
            hidden: isHeldOut(source),
          } satisfies WorkTask;
        }
        return byBuild > 0 ? ("found-by-build" as const) : ("no-fault" as const);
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
      const covered = coveredFiles(
        tree.split("\0").filter(Boolean),
        (rust?.split("\0") ?? [])
          .map((item) => item.replace(/^HEAD:/u, ""))
          .filter((file) => file && isWorkFile(file)),
        prefer,
      );
      const typeChecks = new Map<string, readonly string[] | null>();
      return yield* worktrees.checkout(repository, head, (cwd) =>
        collect(
          covered,
          wanted,
          ([source, test]) => {
            const before = known.madeUp(source);
            return before === undefined
              ? makeFault(repository, head, Number(date) * 1000, cwd, source, test, typeChecks)
              : Effect.succeed(before);
          },
          ([source], result) => known.keep("made-up", source, result),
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
          yield* placeFault(cwd, task);
          if (task.fault && !(yield* hideHistory(cwd))) return "unavailable" as const;
          if (!(yield* agent(cwd))) return "unavailable" as const;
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
          if (status === undefined) return "unavailable" as const;
          const files = status
            .split("\0")
            .map((item) => item.slice(3))
            .filter((file) => file && isWorkFile(file));
          return yield* worktrees.checkout(task.repository, task.end, (end) =>
            withJudge(task, end, { from: cwd, files }, (judge) =>
              runChecks(task.repository, judge, task.checks, true),
            ),
          );
        }),
      );
    },
    Effect.map((outcome) =>
      outcome === "passed"
        ? ("passed" as const)
        : outcome === "failed" || outcome === "broken"
          ? ("failed" as const)
          : ("unavailable" as const),
    ),
    Effect.orElseSucceed(() => "unavailable" as const),
  );

  return { pastTasks, madeUpTasks, play, release };
});
