import type { FoxRadarRow, FoxReadyResult } from "@t3tools/contracts/fox";
import { describe, expect, it } from "vite-plus/test";

import {
  foxCallersPrompt,
  foxCheckoutThreads,
  foxRadarPrompt,
  foxTestEvidence,
  foxTestRecheckMs,
  foxTestRunState,
  foxVerdictReason,
} from "./fox.ts";

const row: FoxRadarRow = {
  kind: "stale_call",
  level: "conflict",
  certainty: "certain",
  definition: "Parser.parse",
  git: "clean",
  left: {
    checkout: "feature-y",
    path: "app/src/parser.ts",
    file: null,
    line: 12,
    change: "signature",
    before: "parse(a)",
    after: "parse(a, b)",
    caller: null,
  },
  right: {
    checkout: "feature-x",
    path: "app/src/run.ts",
    file: "src/run.ts",
    line: 40,
    change: "call",
    before: null,
    after: "parse(1)",
    caller: "run",
  },
};

const ready: FoxReadyResult = {
  version: 1,
  state: "ready",
  branch: "feature-x",
  head: "b".repeat(40),
  tree: "t",
  dirty: true,
  base: "a".repeat(40),
  baseRef: "origin/main",
  callers: { status: "passed", changed: 0, untouched: 0, guessed: 0, rows: [] },
  radar: { status: "passed", checkouts: 2, conflicts: 0, risks: 0, rows: [] },
  tests: { status: "passed", selected: 1, certain: 1, complete: true, at: "2026-01-01T00:00:00Z" },
  notes: { status: "passed", stale: 0, rows: [] },
  next: [],
  coverage: { complete: true, notes: [] },
};

describe("foxCheckoutThreads", () => {
  const thread = (id: string, folder: string, more = {}) => ({
    id,
    folder,
    active: false,
    settled: false,
    updatedAt: 1,
    ...more,
  });
  const checkout = (name: string, worktree: string | null, current = false) => ({
    name,
    worktree,
    current,
  });
  const find = (
    target: ReturnType<typeof checkout>,
    current: ReturnType<typeof checkout>,
    input: { cwd: string; workspaceRoot: string; gitRoot?: string },
    threads: ReadonlyArray<ReturnType<typeof thread>>,
  ) =>
    foxCheckoutThreads({
      checkout: target,
      checkouts: [current, target],
      gitRoot: undefined,
      ...input,
      threads,
    }).map(({ id }) => id);

  it.each([
    [
      "a worktree inside the repository, from a project in a subfolder",
      checkout("y", ".trees/y"),
      checkout("main", ".", true),
      { cwd: "/srv/shop/app", workspaceRoot: "/srv/shop/app", gitRoot: "/srv/shop" },
      ["/srv/shop/.trees/y", "/srv/shop/.trees/y/app"],
      ["/srv/shop/.trees/y-old", "/srv/shop/app", "/srv/other/.trees/y"],
    ],
    [
      "a sibling worktree of the current worktree",
      checkout("y", ".trees/y"),
      checkout("x", ".trees/x", true),
      { cwd: "/srv/shop/.trees/x", workspaceRoot: "/srv/shop" },
      ["/srv/shop/.trees/y"],
      ["/srv/shop/.trees/x", "/srv/shop"],
    ],
    [
      "the main checkout from a worktree in the home folder",
      checkout("main", "."),
      checkout("x", "~/trees/x", true),
      { cwd: "/home/ada/trees/x", workspaceRoot: "/home/ada/shop" },
      ["/home/ada/shop"],
      ["/home/ada/shop/.trees/z", "/home/ada/trees/x"],
    ],
    [
      "a worktree in the home folder",
      checkout("y", "~/shop-y"),
      checkout("main", ".", true),
      { cwd: "/home/ada/shop", workspaceRoot: "/home/ada/shop" },
      ["/home/ada/shop-y"],
      ["/home/ada/copies/shop-y", "/home/ada/shop"],
    ],
    [
      "no thread for the main checkout when the project is itself a linked worktree",
      checkout("main", "."),
      checkout("x", "~/trees/x", true),
      { cwd: "/home/ada/trees/x", workspaceRoot: "/home/ada/trees/x" },
      [],
      ["/home/ada/trees/x", "/home/ada/shop"],
    ],
    [
      "no thread for a branch without a checkout",
      checkout("y", null),
      checkout("main", ".", true),
      { cwd: "/srv/shop", workspaceRoot: "/srv/shop" },
      [],
      ["/srv/shop"],
    ],
  ])("finds %s", (_name, target, current, input, here, elsewhere) => {
    const threads = [...elsewhere, ...here].map((folder) => thread(folder, folder));
    expect(find(target, current, input, threads)).toEqual(here);
  });

  it("puts a running thread first and a settled one last", () => {
    const folder = "/srv/shop/.trees/y";
    expect(
      find(
        checkout("y", ".trees/y"),
        checkout("main", ".", true),
        { cwd: "/srv/shop", workspaceRoot: "/srv/shop" },
        [
          thread("settled", folder, { settled: true, updatedAt: 9 }),
          thread("idle", folder, { updatedAt: 2 }),
          thread("running", folder, { active: true }),
        ],
      ),
    ).toEqual(["running", "idle", "settled"]);
  });
});

it("asks about the callers fox listed and says how many it left out", () => {
  const callers = {
    ...ready.callers,
    untouched: 3,
    rows: [
      { path: "app/src/a.ts", file: "src/a.ts", line: 4, caller: "run", targets: ["parse"] },
      { path: "app/src/b.ts", file: null, line: 7, caller: null, targets: ["parse", "scan"] },
    ],
  };
  expect(foxCallersPrompt({ callers }).split("\n").slice(1)).toEqual([
    "- src/a.ts:4 run calls parse",
    "- app/src/b.ts:7 top level calls parse, scan",
    "- and 1 more; `fox check --base branch` lists them",
  ]);
});

it("tells the agent which side is its own and marks a guess", () => {
  const radar = {
    ...ready.radar,
    conflicts: 2,
    rows: [row, { ...row, certainty: "guessed" as const, git: null }],
  };
  const lines = foxRadarPrompt({ ...ready, radar }, () => "Parser rewrite").split("\n");
  expect(lines[1]).toBe(
    '- feature-y (thread "Parser rewrite") changed the signature of Parser.parse at app/src/parser.ts:12. This branch calls Parser.parse at src/run.ts:40. Git merges the file without a conflict.',
  );
  expect(lines[2]).toMatch(/^- Guess: feature-y .*src\/run\.ts:40\.$/);
  expect(lines).toHaveLength(3);
});

it.each([
  ["no-changes", { dirty: false, head: ready.base }],
  ["ready", {}],
  [
    "conflict",
    {
      state: "blocked",
      radar: { ...ready.radar, status: "failed" },
      tests: { ...ready.tests, status: "failed" },
    },
  ],
  [
    "unread",
    {
      state: "unproven",
      callers: { ...ready.callers, status: "unknown", changed: null },
      tests: { ...ready.tests, status: "not_run" },
    },
  ],
  ["no-tests", { state: "unproven", tests: { ...ready.tests, status: "not_run", selected: 0 } }],
  ["tests-not-run", { state: "unproven", tests: { ...ready.tests, status: "not_run" } }],
  ["no-changes", { dirty: false, head: ready.base, state: "unproven" }],
] as const)("gives %s as the reason for the verdict", (reason, change) => {
  expect(foxVerdictReason({ ...ready, ...change } as FoxReadyResult)).toBe(reason);
});

it("waits for new evidence after a test run was asked for", () => {
  const evidence = foxTestEvidence(ready);
  const request = { evidence, sentAt: 100, terminalId: "one" };
  const state = (change: Partial<Parameters<typeof foxTestRunState>[0]>) =>
    foxTestRunState({
      request,
      evidence,
      runningTerminalIds: [],
      answeredAt: 50,
      isPending: false,
      ...change,
    });
  expect(state({})).toBe("waiting");
  expect(state({ runningTerminalIds: ["one"], answeredAt: 200 })).toBe("running");
  expect(state({ runningTerminalIds: ["other"], answeredAt: 200, isPending: true })).toBe(
    "waiting",
  );
  expect(state({ answeredAt: 200 })).toBe("no-evidence");
  const later = { tests: { ...ready.tests, at: "2026-01-01T00:05:00Z" } };
  expect(state({ evidence: foxTestEvidence(later), runningTerminalIds: ["one"] })).toBe("idle");
});

it("asks again for a while after a test run the terminal never reported", () => {
  const request = { evidence: "none", sentAt: 100_000, terminalId: "one" };
  const recheck = (change: Partial<Parameters<typeof foxTestRecheckMs>[0]>) =>
    foxTestRecheckMs({ request, state: "waiting", now: 100_000, isPending: false, ...change });
  expect(recheck({})).toBe(5_000);
  expect(recheck({ state: "no-evidence", now: 110_000 })).toBe(15_000);
  expect(recheck({ state: "no-evidence", now: 161_000 })).toBeNull();
  expect(recheck({ isPending: true })).toBeNull();
  expect(recheck({ state: "running" })).toBeNull();
  expect(recheck({ state: "idle", request: null })).toBeNull();
});
