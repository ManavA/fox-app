import { mSource } from "gt-i18n";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  activeSubagentsByParent,
  agentStateSince,
  describeAgentRequest,
  nextAgentNeedingYou,
  placeAgentList,
  resolveAgentListState,
} from "./agentList.ts";

type Thread = Parameters<typeof resolveAgentListState>[0];
type Request = NonNullable<NonNullable<Thread["source"]>["pendingRuntimeRequest"]>;

const thread = (overrides: Partial<Thread> = {}): Thread => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  runtime: null,
  latestRun: null,
  remoteWorking: false,
  ...overrides,
});
const runtime = (status: string, extra: object = {}) =>
  ({ status, activeRunId: null, lastError: null, ...extra }) as Thread["runtime"];
const run = (status: string, completedAt: string | null) =>
  ({ runId: "run-1", status, completedAt }) as unknown as Thread["latestRun"];
const asking = (kind: string, summary?: string): Partial<Thread> => ({
  source: {
    pendingRuntimeRequest: {
      id: "request-1",
      kind,
      createdAt: DateTime.makeUnsafe("2026-01-01T10:00:00Z"),
      ...(summary === undefined ? {} : { summary }),
    } as Request,
  },
});
const says = (input: Partial<Thread>) => {
  const message = describeAgentRequest(thread(input));
  return message === null ? null : mSource(message);
};
const finished = run("completed", "2026-01-01T10:00:00Z");
const seenBefore = { lastVisitedAt: "2026-01-01T09:00:00Z" };
const seenAfter = { lastVisitedAt: "2026-01-01T11:00:00Z" };

describe("resolveAgentListState", () => {
  it.each<[string, Partial<Thread>, string]>([
    ["an approval", { hasPendingApprovals: true, runtime: runtime("running") }, "needs-you"],
    ["a question", { hasPendingUserInput: true }, "needs-you"],
    ["a subagent's approval", { pendingSubagentRequest: "approval" }, "needs-you"],
    ["a run", { runtime: runtime("running") }, "working"],
    [
      "a run on a computer that is away",
      { runtime: runtime("running"), connectionPhase: "offline" },
      "working",
    ],
    ["an unseen result", { latestRun: finished, ...seenBefore }, "done"],
    ["a seen result", { latestRun: finished, ...seenAfter }, "idle"],
    ["a new thread", {}, "idle"],
    [
      "an unseen failure",
      {
        runtime: runtime("failed"),
        latestRun: run("failed", "2026-01-01T10:00:00Z"),
        ...seenBefore,
      },
      "needs-you",
    ],
    [
      "a seen failure",
      {
        runtime: runtime("failed"),
        latestRun: run("failed", "2026-01-01T10:00:00Z"),
        ...seenAfter,
      },
      "idle",
    ],
    [
      "a usage limit",
      { runtime: runtime("failed", { lastErrorClass: "usage_limit" }) },
      "needs-you",
    ],
    [
      "a usage limit that resumes by itself",
      {
        runtime: runtime("failed", { lastErrorClass: "usage_limit" }),
        limitRecovery: { autoResume: true } as NonNullable<Thread["limitRecovery"]>,
      },
      "working",
    ],
  ])("puts %s in the right section", (_name, input, state) => {
    expect(resolveAgentListState(thread(input))).toBe(state);
  });

  it("uses a program's reported block and keeps its text plain", () => {
    const terminalProgram = {
      state: "blocked",
      message: "Choose an account\nMore details",
    } as const;
    const input = thread({ terminalProgram });
    expect(resolveAgentListState(input)).toBe("needs-you");
    expect(describeAgentRequest(input)).toBe("Choose an account");
    expect(
      resolveAgentListState(thread({ terminalProgram: { ...terminalProgram, state: "working" } })),
    ).toBe("idle");
  });

  it("brings a thread back into view when its snooze ends", () => {
    expect(resolveAgentListState(thread(), { woke: true })).toBe("done");
  });
});

describe("describeAgentRequest", () => {
  it("quotes the first line of an error", () => {
    const failed = (lastError: string | null) => ({
      runtime: runtime("failed", { lastError }),
      latestRun: run("failed", "2026-01-01T10:00:00Z"),
    });
    expect(says(failed("Model not found.\n  at step 3"))).toBe("Stopped: Model not found.");
    expect(says(failed(null))).toBe("Stopped with an error");
  });

  it("quotes the command or question, and stays general when the server sent no text", () => {
    const approval = { hasPendingApprovals: true };
    expect(says({ ...approval, ...asking("command", "pnpm db:migrate") })).toBe(
      "Wants to run pnpm db:migrate",
    );
    expect(says({ ...approval, ...asking("command") })).toBe("Wants to run a command");
    expect(says({ hasPendingUserInput: true, ...asking("user_input", "Keep the field?") })).toBe(
      "Asks: Keep the field?",
    );
    expect(says({ hasPendingUserInput: true, ...asking("user_input") })).toBe("Asks a question");
    expect(says({ pendingSubagentRequest: "approval" })).toBe("A subagent needs approval");
    const task = { taskId: "task", kind: "subagent", needsUserAction: true } as const;
    const waits = (asksThere: object) =>
      says({
        hasPendingUserInput: true,
        pendingBackgroundTasks: [{ ...task, ...asksThere }],
      } as Partial<Thread>);
    expect(waits({})).toBe("Waits for something only you can do");
    expect(
      waits({ asksThere: { environmentId: "mini", threadId: "worker", label: "Mac mini" } }),
    ).toBe("Needs your approval on Mac mini");
    expect(waits({ kind: "monitor", description: "Poll for the GitHub sign-in\nevery 5 s" })).toBe(
      "Waits for you · Poll for the GitHub sign-in",
    );
    expect(waits({ kind: "command", description: "curl -H token localhost" })).toBe(
      "Waits for something only you can do",
    );
    expect(says({ runtime: runtime("running") })).toBeNull();
  });

  it("names the subagent and what it asks", () => {
    const child = (kind: string, summary: string, title = "Fix login") =>
      ({ pendingSubagentAsk: { title, kind, summary } }) as Partial<Thread>;
    const approval = { pendingSubagentRequest: "approval" } as const;
    expect(says({ ...approval, ...child("command", "pnpm test") })).toBe(
      "Fix login wants to run pnpm test",
    );
    expect(says({ ...approval, ...child("file-change", "src/a.ts\nsrc/b.ts") })).toBe(
      "Fix login needs approval: src/a.ts",
    );
    expect(
      says({ pendingSubagentRequest: "user_input", ...child("user_input", "Which database?") }),
    ).toBe("Fix login asks: Which database?");
    expect(says({ ...approval, ...child("command", "pnpm test", "T".repeat(90)) })).toBe(
      `${"T".repeat(40)}… wants to run pnpm test`,
    );
  });

  it("says why it stopped and until when a limit lasts", () => {
    const failed = (extra: object) => ({
      runtime: runtime("failed", extra),
      latestRun: run("failed", "2026-01-01T10:00:00Z"),
      ...seenBefore,
    });
    expect(says(failed({ lastError: "\n Codex exited with code 1\nstack" }))).toBe(
      "Stopped: Codex exited with code 1",
    );
    expect(says(failed({ lastError: " " }))).toBe("Stopped with an error");
    const limited = thread(failed({ lastErrorClass: "usage_limit" }));
    const resumes = {
      ...limited,
      limitRecovery: { autoResume: true, runId: "run-1" } as Thread["limitRecovery"],
    } as Thread;
    const text = (input: Thread, until: string | null) =>
      mSource(describeAgentRequest(input, until)!);
    expect(text(limited, "14:30")).toBe("Usage limit reached until 14:30");
    expect(text(limited, null)).toBe("Usage limit reached");
    expect(text(resumes, "14:30")).toBe("Usage limit reached. Continues by itself after 14:30");
  });

  it("shows braces in a command as they are", () => {
    expect(says({ hasPendingApprovals: true, ...asking("command", "cp a.{js,ts} b") })).toBe(
      "Wants to run cp a.{js,ts} b",
    );
  });
});

describe("placeAgentList", () => {
  const entry = (key: string, state: ReturnType<typeof resolveAgentListState>, since: number) => ({
    key,
    state,
    since,
    item: null,
  });
  const keys = (rows: ReadonlyArray<{ key: string }>) => rows.map((row) => row.key).join(" ");

  it("lists the longest wait first and the newest result first", () => {
    const placed = placeAgentList({
      entries: [
        entry("w", "working", 5),
        entry("d1", "done", 1),
        entry("n2", "needs-you", 9),
        entry("d2", "done", 2),
        entry("n1", "needs-you", 3),
      ],
      previous: [],
      hold: false,
      openKey: null,
    });
    expect(keys(placed)).toBe("n1 n2 d2 d1 w");
  });

  it("moves nothing while held and appends new rows", () => {
    const previous = [
      entry("a", "needs-you", 1),
      entry("b", "working", 1),
      entry("c", "working", 0),
    ];
    const entries = [
      entry("a", "working", 5),
      entry("b", "needs-you", 6),
      entry("c", "working", 9),
      entry("d", "needs-you", 0),
    ];
    const held = placeAgentList({ entries, previous, hold: true, openKey: null });
    expect(keys(held)).toBe("a d b c");
    expect(keys(placeAgentList({ entries, previous: held, hold: false, openKey: null }))).toBe(
      "d b c a",
    );
  });

  it("keeps the open thread in Done until the user leaves it", () => {
    const input = {
      entries: [entry("a", "idle", 1)],
      previous: [entry("a", "done", 1)],
      hold: false,
    };
    expect(placeAgentList({ ...input, openKey: "a" })[0]?.state).toBe("done");
    expect(placeAgentList({ ...input, openKey: "b" })[0]?.state).toBe("idle");
  });
});

it("goes through the waiting agents in list order and around", () => {
  const rows = [
    { key: "a", state: "needs-you" },
    { key: "b", state: "needs-you" },
    { key: "c", state: "working" },
  ] as const;
  expect(nextAgentNeedingYou(rows, "c")).toBe("a");
  expect(nextAgentNeedingYou(rows, "a")).toBe("b");
  expect(nextAgentNeedingYou(rows, "b")).toBe("a");
  expect(nextAgentNeedingYou([rows[2]], "c")).toBeNull();
});

it("orders a request by when it was asked", () => {
  const input = {
    ...asking("command"),
    hasPendingApprovals: true,
    latestRun: null,
    updatedAt: "2026-01-01T12:00:00Z",
  };
  expect(agentStateSince(input, "needs-you")).toBe(Date.parse("2026-01-01T10:00:00Z"));
  expect(agentStateSince(input, "idle")).toBe(Date.parse("2026-01-01T12:00:00Z"));
});

it("lists only subagents that work or ask, under their parent", () => {
  const child = (name: string, input: Partial<Thread>, relationshipToParent = "subagent") =>
    ({
      ...thread(input),
      name,
      environmentId: "local",
      lineage: { parentThreadId: "parent", relationshipToParent },
    }) as unknown as Parameters<typeof activeSubagentsByParent>[0][number] & { name: string };
  const byParent = activeSubagentsByParent(
    [
      child("works", { runtime: runtime("running") }),
      child("asks", { hasPendingApprovals: true }),
      child("finished", {}),
      child("fork", { runtime: runtime("running") }, "fork"),
    ],
    (environmentId, threadId) => `${environmentId}:${threadId}`,
  );
  expect(byParent.get("local:parent")?.map((row) => row.name)).toEqual(["works", "asks"]);
});

it("places a race lead under Working until it needs a choice", () => {
  expect(resolveAgentListState(thread(), { raceStatus: "working" })).toBe("working");
  expect(resolveAgentListState(thread(), { raceStatus: "choose" })).toBe("needs-you");
});
