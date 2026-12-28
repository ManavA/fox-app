import { describe, expect, it } from "vite-plus/test";

import { commandOutputHighlight } from "./commandOutputHighlight.ts";

describe("command output highlighting", () => {
  it("recognizes unified diff lines and keeps their original offsets", () => {
    const text = "diff --git a/a b/a\r\n@@ -1 +1 @@\r\n-old\r\n+new\r\n unchanged";
    const highlight = commandOutputHighlight(text, "git diff");
    expect(highlight?.kind).toBe("ranges");
    if (highlight?.kind !== "ranges") return;
    expect(highlight.ranges.map(({ start, end, role }) => [text.slice(start, end), role])).toEqual([
      ["diff --git a/a b/a", "heading"],
      ["@@ -1 +1 @@", "info"],
      ["-old", "error"],
      ["+new", "success"],
    ]);
    expect(commandOutputHighlight("+new\n-old", "echo arbitrary")).toBeNull();
    expect(commandOutputHighlight(text + "\x1b[32m", "git diff")).toBeNull();
    expect(commandOutputHighlight(text + "x".repeat(65_536), "git diff")).toBeNull();
  });
});

it("uses the command and recognizable fields to distinguish terminal formats", () => {
  const cases = [
    ["git status --short", " M src/app.ts\n?? new.ts", [" M", "src/app.ts", "??", "new.ts"]],
    ["git log --oneline", "abc1234 One subject\n1a2b3c4 Another", ["abc1234", "1a2b3c4"]],
    [
      "ls -lah",
      "-rw-r--r-- 1 user staff 123 May 10 10:20 README.md",
      ["-rw-r--r--", "123", "README.md"],
    ],
    ["rg -n needle", "src/app.ts:12:4:needle", ["src/app.ts", "12", "4"]],
    ["rg -n -F needle .", "src/app.ts\n12:const needle = 1", ["src/app.ts", "12", "needle"]],
    [
      "rg -n -H -F needle src/app.ts",
      "src/app.ts:12:needle needle",
      ["src/app.ts", "12", "needle", "needle"],
    ],
    [
      "pnpm test",
      "✓ renders tags\n× rejects invalid JSON\nPASS test/example.test.ts",
      ["✓", "×", "PASS"],
    ],
    ["npx vp test", "Tests 2 failed | 5 passed", ["2 failed", "5 passed"]],
    ["tsc", "app.ts(1,2): error TS1234: a message", ["app.ts", "1,2", "error"]],
    ["cc", "src/app.c:2:15: warning: a message", ["src/app.c", "2", "15", "warning"]],
  ] as const;
  for (const [command, text, expected] of cases) {
    const highlight = commandOutputHighlight(text, command);
    expect(highlight?.kind).toBe("ranges");
    if (highlight?.kind !== "ranges") continue;
    expect(highlight.ranges.map(({ start, end }) => text.slice(start, end))).toEqual(expected);
  }
});

it("uses file syntax only for single-file commands that preserve source text", () => {
  for (const command of [
    "cat 'src/my app.ts'",
    "head -n 6 src/app.ts",
    "sed -n '1,3p' src/app.ts",
    "bash -lc 'cat src/app.ts'",
  ]) {
    expect(commandOutputHighlight("const value = 1;\n", command)).toEqual({
      kind: "syntax",
      language: "typescript",
    });
  }
  expect(commandOutputHighlight("FROM alpine", "cat Containerfile.dev")).toEqual({
    kind: "syntax",
    language: "dockerfile",
  });
  expect(commandOutputHighlight("PASS some arbitrary text", "echo example")).toBeNull();
  for (const command of [
    "echo src/app.ts",
    "cat a.ts b.ts",
    "cat a.ts | sort",
    "cat *.ts",
    "sed 's/a/b/' a.ts",
  ]) {
    expect(commandOutputHighlight("const value = 1;\n", command)).toBeNull();
  }
});
