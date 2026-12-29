/** Reads one file of a checkout. */
type Read = (file: string) => string | undefined;

export type TestRunner = "vitest" | "jest" | "node" | "pytest" | "cargo" | "go" | "swift";

export interface TrialCheck {
  readonly runner: TestRunner;
  /** The folder it runs in, relative to the repository. */
  readonly dir: string;
  readonly command: ReadonlyArray<string>;
  readonly test: string;
}

const js = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
// These start a browser, a device or a server, which a trial does not have.
const heavy = /\.(?:browser|e2e|live|integration)\.|(?:^|\/)(?:e2e|playwright|cypress)\//u;
const testFile = {
  python: /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/u,
  go: /_test\.go$/u,
  rust: /(?:^|\/)tests\/(?:[^/]+|[^/]+\/main)\.rs$/u,
  rustModule: /(?:^|\/)src\/.*(?:^|\/|_)tests?\.rs$/u,
  swift: /(?:^|\/)Tests\/.+Tests?\.swift$/u,
};
const languageTest = (file: string) => Object.values(testFile).some((item) => item.test(file));

/** A file that a runner can start by itself. */
export const isTestFile = (file: string) =>
  !heavy.test(file) && (js.test(file) || languageTest(file));

const judged =
  /(?:^|\/)(?:tests?|specs?|fixtures?|testdata|Tests|__tests__|__fixtures__|__snapshots__|__mocks__|testing)(?:\/|$)|(?:^|\/)conftest\.py$|\.(?:test|spec|snap)\.[^/]+$|\.snap$/u;
/** Tests and what only they use. An agent's changes to these never count. */
export const isJudgeFile = (file: string) => judged.test(file) || languageTest(file);

const config =
  /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|[^/]+\.lockb?|[tj]sconfig[^/]*\.json|Makefile|Cargo\.toml|build\.rs|go\.(?:mod|sum|work)|Package\.(?:swift|resolved)|pyproject\.toml|setup\.(?:py|cfg)|tox\.ini|pytest\.ini|requirements[^/]*\.txt|[^/]+\.config\.[^/]+)$/u;
const document = /\.(?:md|mdx|rst|adoc|png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|wasm|mp[34])$/iu;
const safe = /^[\w@$(-][\w@$()./+-]*$/u;

/** A file that an agent may change in a task. */
export const isWorkFile = (file: string) =>
  safe.test(file) &&
  !file.split("/").some((part) => part.startsWith(".") || part === "node_modules") &&
  !isJudgeFile(file) &&
  !config.test(file) &&
  !document.test(file);

export const isCode = (file: string) => /\.(?:[cm]?[jt]sx?|py|rs|go|swift)$/u.test(file);

const parents = (file: string): string[] => {
  const at = file.lastIndexOf("/");
  return at === -1 ? [""] : [file.slice(0, at), ...parents(file.slice(0, at))];
};
const within = (dir: string, file: string) => (dir === "" ? file : file.slice(dir.length + 1));
const join = (dir: string, file: string) => (dir === "" ? file : `${dir}/${file}`);
const nearest = (file: string, name: string, read: Read) =>
  parents(file).find((dir) => read(join(dir, name)) !== undefined);

function packageCheck(test: string, read: Read): TrialCheck | undefined {
  const source = read(test) ?? "";
  if (/['"]node:test['"]/u.test(source)) {
    const dir = nearest(test, "package.json", read) ?? "";
    return {
      runner: "node",
      dir,
      command: ["node", "--test", "--test-reporter=tap", "--", within(dir, test)],
      test,
    };
  }
  for (const dir of parents(test)) {
    const text = read(join(dir, "package.json"));
    if (text === undefined) continue;
    let manifest: Record<string, Record<string, string> | undefined>;
    try {
      manifest = JSON.parse(text);
    } catch {
      return;
    }
    const file = within(dir, test);
    const script = manifest.scripts?.test ?? "";
    const packages = { ...manifest.dependencies, ...manifest.devDependencies };
    // The package's own flags name its configuration.
    const flags = (/\b(?:vp test|vitest|jest)\b([^&|;]*)/u.exec(script)?.[1] ?? "")
      .split(/\s+/u)
      .filter((flag) => flag && flag !== "run" && !/^--(?:coverage|watch|ui)/u.test(flag));
    if (/\bvp test\b/u.test(script) || (!script.includes("vitest") && packages["vite-plus"])) {
      return { runner: "vitest", dir, command: ["vp", "test", "run", ...flags, file], test };
    }
    if (/\bvitest\b/u.test(script) || packages.vitest) {
      return { runner: "vitest", dir, command: ["vitest", "run", ...flags, file], test };
    }
    if (/\bjest\b/u.test(script) || packages.jest) {
      return {
        runner: "jest",
        dir,
        command: ["jest", "--ci", ...flags, "--runTestsByPath", file],
        test,
      };
    }
  }
}

const rustModule = (file: string) =>
  file
    .replace(/^src\//u, "")
    .replace(/(?:\/mod)?\.rs$/u, "")
    .replace(/(?:_|\/)tests?$/u, "")
    .replaceAll("/", "::");

/** The names of Rust tests in one file that differ from an earlier version of it. */
export function changedRustTests(source: string, earlier = "") {
  const tests = (text: string) =>
    new Map(
      text
        .split(/(?=^[ \t]*#\[(?:tokio::)?test\b)/mu)
        .slice(1)
        .flatMap((part) => {
          const name = /\bfn\s+(\w+)/u.exec(part)?.[1];
          return name === undefined ? [] : [[name, part.trim()] as const];
        }),
    );
  const before = tests(earlier);
  return [...tests(source)].flatMap(([name, body]) => (before.get(name) === body ? [] : [name]));
}

/** The command that runs one test file, or a Rust source file's own tests. */
export function testCheck(
  test: string,
  read: Read,
  names: ReadonlyArray<string> = [],
): TrialCheck | undefined {
  if (js.test(test)) return packageCheck(test, read);
  if (test.endsWith(".py")) {
    const dir =
      parents(test).find((folder) =>
        ["pyproject.toml", "pytest.ini", "setup.cfg", "setup.py", "tox.ini"].some(
          (name) => read(join(folder, name)) !== undefined,
        ),
      ) ?? "";
    return {
      runner: "pytest",
      dir,
      command: ["python3", "-m", "pytest", "-q", "-p", "no:cacheprovider", within(dir, test)],
      test,
    };
  }
  if (test.endsWith(".go")) {
    const dir = nearest(test, "go.mod", read);
    if (dir === undefined) return;
    const folder = within(dir, test).split("/").slice(0, -1).join("/");
    return {
      runner: "go",
      dir,
      command: ["go", "test", "-count=1", folder ? `./${folder}` : "."],
      test,
    };
  }
  if (test.endsWith(".swift")) {
    const dir = nearest(test, "Package.swift", read);
    const suite = /([^/]+)\.swift$/u.exec(test)?.[1];
    if (dir === undefined || !suite) return;
    return {
      runner: "swift",
      dir,
      command: ["swift", "test", "--disable-sandbox", "--filter", suite],
      test,
    };
  }
  if (test.endsWith(".rs")) {
    const dir = nearest(test, "Cargo.toml", read);
    if (dir === undefined) return;
    const file = within(dir, test);
    const target = /^tests\/([^/]+?)(?:\/main)?\.rs$/u.exec(file)?.[1];
    if (target) {
      return {
        runner: "cargo",
        dir,
        command: ["cargo", "test", "--offline", "--test", target, "--", ...names],
        test,
      };
    }
    if (!file.startsWith("src/")) return;
    const library = read(join(dir, "src/lib.rs")) !== undefined;
    const module = rustModule(file);
    return {
      runner: "cargo",
      dir,
      command: [
        "cargo",
        "test",
        "--offline",
        library ? "--lib" : "--bins",
        "--",
        ...(names.length > 0
          ? names
          : [module === "lib" || module === "main" ? "tests::" : `${module}::`]),
      ],
      test,
    };
  }
}

/** One command for all tests of a package, for runners that answer soon enough. */
export function wholeSuite(
  { runner }: TrialCheck,
  mostFailures?: number,
): ReadonlyArray<string> | undefined {
  switch (runner) {
    case "pytest":
      return ["python3", "-m", "pytest", "-q", "-p", "no:cacheprovider"].concat(
        mostFailures ? `--maxfail=${mostFailures}` : [],
      );
    case "go":
      return ["go", "test", "-count=1", "./..."];
    case "cargo":
      return ["cargo", "test", "--offline", "--no-fail-fast"];
    default:
      return;
  }
}

export type CheckOutcome = "passed" | "failed" | "broken" | "unavailable";

/** `broken` means that the code did not build or load, so no test said anything. */
export function readOutcome(runner: TestRunner, code: number, output: string): CheckOutcome {
  // The shell answers 126 and 127 for a missing tool.
  if (code === 126 || code === 127) return "unavailable";
  const text = output.replace(/\u001b\[[\d;]*m/gu, "");
  const count = (pattern: RegExp) =>
    [...text.matchAll(pattern)].reduce((sum, match) => sum + Number(match[1]), 0);
  const result = (passed: number, failed: number): CheckOutcome =>
    code === 0
      ? passed > 0 && failed === 0
        ? "passed"
        : "unavailable"
      : failed > 0
        ? "failed"
        : "broken";
  switch (runner) {
    case "vitest":
    case "jest":
      return result(
        count(/^\s*Tests:?\s.*?(\d+) passed/gmu),
        count(/^\s*Tests:?\s.*?(\d+) failed/gmu),
      );
    case "node":
      return code !== 0 && /ERR_MODULE_NOT_FOUND|SyntaxError/u.test(text)
        ? "broken"
        : result(count(/^# pass (\d+)$/gmu), count(/^# fail (\d+)$/gmu));
    case "pytest":
      return code === 5
        ? "unavailable"
        : result(count(/\b(\d+) passed\b/gu), count(/\b(\d+) failed\b/gu));
    case "cargo":
      return result(
        count(/^test result: .*? (\d+) passed/gmu),
        count(/^test result: .*? (\d+) failed/gmu),
      );
    case "go":
      return result(
        (text.match(/^ok\s(?!.*\[no tests to run\])/gmu) ?? []).length,
        (text.match(/^\s*--- FAIL/gmu) ?? []).length,
      );
    case "swift":
      return result(
        count(/Executed (\d+) tests?, with 0 failures/gu) +
          count(/Test run with (\d+) tests?.* passed/gu),
        count(/Executed \d+ tests?, with ([1-9]\d*) failure/gu) +
          count(/Test run with \d+ tests?.* failed .*?(\d+) issue/gu),
      );
  }
}

/** Where a Rust file's own tests begin, as a line index. */
export function rustTestsBegin(source: string) {
  const lines = source.split("\n");
  const at = lines.findLastIndex(
    (line, index) =>
      line.startsWith("#[cfg(test)]") && /^(?:pub )?mod \w+ \{/u.test(lines[index + 1] ?? ""),
  );
  return at === -1 ? undefined : at;
}

/** A Rust file with the code of one version and the tests of another. */
export function withTestsOf(source: string, judge: string) {
  const own = rustTestsBegin(source);
  const wanted = rustTestsBegin(judge);
  if (wanted === undefined) return source;
  return [...source.split("\n").slice(0, own ?? Infinity), ...judge.split("\n").slice(wanted)].join(
    "\n",
  );
}
