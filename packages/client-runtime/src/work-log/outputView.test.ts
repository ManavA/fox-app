import { expect, it } from "vite-plus/test";
import outputKinds from "./fixtures/output-kinds.json" with { type: "json" };
import nativeSamples from "./fixtures/color14-samples.json" with { type: "json" };
import {
  outputDiagnostics,
  outputTextMarks,
  outputTextSections,
  outputView,
} from "./outputView.ts";

const corpus = [
  ["markdown", "Read this first.\nThen run the checks.", "head -n 12 README.md"],
  ["markdown", "# Setup\n\nInstall the **local** package."],
  ["markdown", "**200 of 200 `certain` results were correct**"],
  ["markdown", "See [the guide](https://example.org/guide) for details."],
  ["markdown", "~~~markdown\n# Changes\n~~~"],
  ["markdown", "| Name | Value |\n|:--|--:|\n| A | 2 |"],
  ["json", '{"name":"build","text":"line 1\\nline 2","status":"ok"}'],
  ["json", '[\n  {"task":"check","done":true}\n]'],
  ["json", '{"meta":{"origin":"worker"},"items":[1,2,3]}'],
  ["jsonl", '{"status":"ok","type":"message","text":"hi"}\n{"type":"done"}'],
  ["jsonl", '{"type":"assistant","role":"worker"}\n{"type":"result","name":"read"}'],
  ["jsonl", '{"event":"tool.completed"}\n{"event":"run.completed"}'],
  [
    "trace",
    'Traceback (most recent call last):\n  File "src/build.py", line 7, in build\nValueError: missing item',
  ],
  [
    "trace",
    "TypeError: missing input\n    at run (src/main.ts:8:2)\n    at node:internal/main:3:1",
  ],
  ["trace", "thread 'main' panicked at src/main.rs:7:5:\nbad input\nstack backtrace:"],
  [
    "trace",
    "panic: unexpected state\n\ngoroutine 1 [running]:\nmain.run()\n\t/app/main.go:9 +0x17",
  ],
  [
    "trace",
    'Exception in thread "main" java.lang.IllegalStateException: missing item\n\tat app.Main.run(Main.java:17)',
  ],
  ["trace", "Swift/FatalError.swift:7: Fatal error: invalid item\n0  Core  0x0000 main + 14"],
  ["tests", "ERROR: test_depth\nRan 1 test in 0.002s\nFAILED (errors=1)"],
  ["tests", " FAIL  src/read.test.ts\n ✓ handles empty input\n Tests  1 failed | 1 passed"],
  ["tests", "=== RUN   TestRead\n--- PASS: TestRead (0.00s)\nPASS\nok  example/read 0.02s"],
  [
    "tests",
    "running 2 tests\ntest checks_path ... ok\ntest checks_depth ... FAILED\ntest result: FAILED. 1 passed; 1 failed",
  ],
  [
    "tests",
    "================ test session starts ================\nFAILED tests/test_read.py::test_depth\n================ 1 failed, 3 passed in 0.20s ================",
  ],
  ["tests", "PASS src/read.test.js\nTest Suites: 1 passed, 1 total\nTests: 2 passed, 2 total"],
  [
    "tests",
    "Test Case '-[AppTests testRead]' passed (0.01 seconds).\nExecuted 1 test, with 0 failures",
  ],
  ["diff", "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new"],
  ["diff", "--- a/main.rs\n+++ b/main.rs\n@@ -1 +1 @@\n-old\n+new"],
  ["git-log", "commit 2c7ed91\nAuthor: Dev <dev@example.org>\nDate: Mon Jan 5\n\n  Add tests"],
  ["git-log", "2c7ed91 Add parser\na391fce Update guide", "git log --oneline"],
  ["git-status", "On branch main\nChanges not staged for commit:\n  modified: docs/index.md"],
  ["git-status", " M src/main.rs\n?? test.txt", "git status --short"],
  ["listing", "-rw-r--r--  1 dev staff 142 Jan  5 09:15 README.md"],
  ["listing", "drwxr-xr-x  4 dev staff 128 Dec 12 10:11 src"],
  ["tree", ".\n├── src\n│   └── main.rs\n└── README.md"],
  ["files", "./src/main.rs\n./src/config.rs", "find . -type f"],
  ["files", "src/main.rs\nREADME.md", "rg --files"],
  ["search", "src/config.rs:1://! Optional features"],
  ["search", "app.ts:12:7:const mode = 'fast';", "rg -nF mode"],
  [
    "search",
    "src/config.rs\n12:let enabled = true;\n17:let disabled = false;",
    "rg --heading -n -F let",
  ],
  ["env", "MODE=development\nPORT=8080"],
  ["env", "export MODE=development\nexport PORT=8080"],
  ["yaml", "services:\n  db:\n    port: 5432"],
  ["yaml", "version: 2\njobs:\n  - test", "cat build.yaml"],
  ["toml", '[package]\nname = "sample"\nversion = "1.0"'],
  ["html", "<!doctype html>\n<html><body><h1>Example</h1></body></html>"],
  ["xml", '<?xml version="1.0"?>\n<root><item id="1"/></root>'],
  ["table", 'name,value\n"alpha, beta",12\ngamma,4'],
  ["table", " name | value\n------+-------\n alpha | 5\n(1 row)"],
  [
    "table",
    "+-------+-------+\n| name  | value |\n+-------+-------+\n| alpha | 5     |\n+-------+-------+",
  ],
  ["sections", '--- status\nOn branch main\nnothing to commit\n--- record\n{"ready":true}'],
  ["source", "fn main() {}\n", "cat src/main.rs"],
  ["ansi", "\x1b[31mfailed\x1b[0m"],
  ["plain", "finished writing 12 files in 2.4 s"],
  ["plain", "warning: this might be slow"],
  ["plain", "See https://example.org/help"],
  ["plain", "1,2,3\n4,5,6"],
  ["plain", "milk, eggs, flour\nplease bring everything"],
  ["plain", "Try #42 next"],
  ["plain", "Return status: pending"],
  ["plain", "PATH=/usr/bin"],
  ["plain", "alpha\nbeta"],
  ["plain", "a + b\n--- marker"],
  ["plain", "<ready>"],
  ["plain", "Use `git status` here."],
  ["plain", "Error: finished talking"],
  ["plain", "PASS the file to the next worker"],
] as const;

it("chooses views for representative command output", () => {
  const views = corpus.map(([expected, text, command]) => ({
    sample: text.split("\n")[0],
    expected,
    view: outputView(text, command).kind,
  }));
  expect(views.filter(({ expected, view }) => expected !== view)).toEqual([]);
  expect(views.map(({ sample, view }) => `${view}: ${sample}`)).toMatchSnapshot();
});

it("keeps encoded newlines and quotes decoded in JSON fields", () => {
  expect(outputView('{"text":"one\\n\\"two\\""}')).toEqual({
    kind: "json",
    records: [{ text: 'one\n"two"' }],
  });
});

it("bounds rendering work and keeps terminal escape sequences in the terminal renderer", () => {
  expect(outputView("x".repeat(50_000)).kind).toBe("plain");
  expect(outputView("# heading\n\x1b[31mred").kind).toBe("ansi");
});

it("shares compact JSON records and folded trace frames with text renderers", () => {
  expect(
    outputTextSections(
      outputView('{"status":"ok","type":"message","text":"one\\ntwo"}\n{"type":"done"}'),
    )[0]?.folds,
  ).toEqual([
    {
      label: "type: message  text: one two  status: ok",
      lines: [{ text: "type: message" }, { text: "text: one\ntwo" }, { text: "status: ok" }],
    },
    { label: "type: done", lines: [{ text: "type: done" }] },
  ]);
  const trace = outputTextSections(
    outputView(
      'Traceback (most recent call last):\n  File "src/run.py", line 1, in run\n  File "/usr/lib/python3/site-packages/dependency.py", line 2, in run\nValueError: missing item',
    ),
  )[0];
  expect(trace?.lines[0]).toMatchObject({ text: "ValueError: missing item", role: "error" });
  expect(trace?.folds).toMatchObject([
    { label: "library", lines: [{ path: "/usr/lib/python3/site-packages/dependency.py:2" }] },
  ]);
});

it("targets nested tree entries and marks literal search matches", () => {
  const tree = outputView(".\n├── src\n│   └── main.rs\n└── README.md");
  expect(tree).toMatchObject({
    kind: "tree",
    lines: [{ text: "." }, { path: "src" }, { path: "src/main.rs" }, { path: "README.md" }],
  });
  expect(outputView("app.ts:12:7:const mode = 'fast';", "rg -nF mode")).toMatchObject({
    kind: "search",
    lines: [{ path: "app.ts:12:7", match: "mode" }],
  });
  const inverted = outputView("app.ts:7:needle", "rg -iv needle");
  expect("lines" in inverted && inverted.lines[0]?.match).toBeUndefined();
});

it("keeps shell section labels inside Markdown fences literal", () => {
  const text = '--- Report\n# Example\n\n```text\n--- Setup\nUse it\n```\n--- Result\n{"ok":true}';
  expect(outputView(text)).toMatchObject({
    kind: "sections",
    sections: [
      { title: "Report", view: { kind: "markdown", text: expect.stringContaining("--- Setup") } },
      { title: "Result", view: { kind: "json" } },
    ],
  });
});

it("finds the full absolute path in plain output", () => {
  const text = "Read /var/log/worker.log and C:/temp/worker.log but wait 2.4 s";
  expect(
    outputTextMarks(text).map(({ start, end, role }) => [role, text.slice(start, end)]),
  ).toEqual([
    ["path", "/var/log/worker.log"],
    ["path", "C:/temp/worker.log"],
    ["info", "2.4 s"],
  ]);
});

it.each([
  ["Compiler locations", "diagnostics"],
  ["Logs", "logs"],
  ["Command table", "table"],
  ["Git diff output", "diff"],
  ["Git status output", "git-status"],
  ["Test results", "tests"],
  ["JSON output", "json"],
  ["Stack trace", "trace"],
  ["Untyped JSON", "json"],
  ["Untyped shell", "shell"],
  ["Ambiguous fence", "plain"],
])("recognizes the native %s sample as %s", (title, kind) => {
  const sample = nativeSamples.find((sample) => sample.title === title)!;
  expect(outputView(sample.source).kind).toBe(kind);
});

it("keeps actual diagnostics separate from search hits, logs, and stack frames", () => {
  expect(
    outputDiagnostics(
      [
        "src/price.ts(12,7): error TS2322: Invalid price",
        "src/cart.swift:4:2: warning: unused value",
        "error[E0308]: mismatched types",
        " --> src/main.rs:8:5",
        "src/read.ts:2:7:const severity = 'error';",
        "https://example.org/file.ts:1: error: not a source link",
        "  at work (src/other.ts:14:8)",
        "2027-01-01T08:30:02Z ERROR request timed out",
        "warning: this discusses src/stale.rs:1",
        "",
        " --> src/stale.rs:1:5",
      ].join("\n"),
    ),
  ).toEqual([
    { path: "src/price.ts", line: 12, column: 7, severity: "error" },
    { path: "src/cart.swift", line: 4, column: 2, severity: "warning" },
    { path: "src/main.rs", line: 8, column: 5, severity: "error" },
  ]);
  expect(outputDiagnostics("\x1b[31msrc/main.rs:8:5: error: bad type\x1b[0m")).toEqual([
    { path: "src/main.rs", line: 8, column: 5, severity: "error" },
  ]);
  expect(
    outputDiagnostics(
      "diff --git a/main.rs b/main.rs\n--- a/main.rs\n+++ b/main.rs\n@@ -1 +1 @@\n src/main.rs:8:5: error: example",
    ),
  ).toEqual([]);
});

it("does not record file contents or search results as compiler output", () => {
  const line = "src/main.ts:14:error: example";
  expect(outputView(line, "rg -n error").kind).toBe("search");
  expect(outputDiagnostics(line, "rg -n error")).toEqual([]);
  expect(outputDiagnostics(line, "cat README.md")).toEqual([]);
  expect(outputDiagnostics("# Examples\n\n```text\n" + line + "\n```")).toEqual([]);
  expect(outputDiagnostics("\u009b31m" + line + "\u009b0m")).toEqual([
    { path: "src/main.ts", line: 14, severity: "error" },
  ]);
});

const sharedKinds: Readonly<Record<string, readonly string[]>> = {
  rust: ["diagnostics"],
  swift: ["diagnostics"],
  python: ["trace"],
  go: ["diagnostics", "trace"],
  java: ["diagnostics", "trace"],
  pytest: ["tests"],
  cargoTest: ["tests"],
  jest: ["tests"],
  compiler: ["diagnostics"],
  gitStatus: ["git-status"],
  table: ["table", "markdown"],
  status: ["logs"],
  stack: ["trace"],
};

it.each(outputKinds.kinds)(
  "matches the shared $kind output cases",
  ({ kind, matches, rejects }) => {
    const views = sharedKinds[kind]!;
    for (const { source, link, lines } of matches) {
      const view = outputView(source);
      expect(views, source).toContain(view.kind);
      if ("lines" in view) {
        const marked = view.lines
          .filter(({ role, path }) => role !== undefined || path !== undefined)
          .map(({ text }) => text);
        expect(marked, source).toEqual(
          expect.arrayContaining(lines.map((line) => source.split("\n")[line - 1])),
        );
      } else {
        expect(lines, source).toEqual([1]);
      }
      if (link !== undefined) {
        expect(
          "lines" in view &&
            view.lines.some(({ path }) => path === link || path?.startsWith(`${link}:`)),
          source,
        ).toBe(true);
      }
    }
    for (const source of rejects) {
      expect(views, source).not.toContain(outputView(source).kind);
    }
  },
);

it("keeps test-shaped matches in explicit search output", () => {
  const result = outputView("tests/cart.py:12: ValueError", "rg ValueError");
  expect(result.kind).toBe("search");
});
