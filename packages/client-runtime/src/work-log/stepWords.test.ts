import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  type WorkLogPresentationEntry,
} from "./presentation.ts";
import { activityStepOf } from "@t3tools/shared/activityStep";
import { computerStepOf } from "@t3tools/shared/computerSteps";
import { connectedToolWords } from "@t3tools/shared/stepSubjects";
import { activityStepWords } from "./stepWords.ts";

const entry = (
  item: Readonly<Record<string, unknown>>,
  status: WorkLogPresentationEntry["toolLifecycleStatus"] = "completed",
): WorkLogPresentationEntry => ({
  id: "step",
  createdAt: "2026-12-31T00:00:00.000Z",
  label: "Step",
  tone: "tool",
  itemType: item.type as NonNullable<WorkLogPresentationEntry["itemType"]>,
  toolLifecycleStatus: status,
  structuredPayload: { id: "step", status, ...item } as unknown as OrchestrationV2TurnItem,
  ...(item.toolSource
    ? { toolSource: item.toolSource as NonNullable<WorkLogPresentationEntry["toolSource"]> }
    : {}),
  ...(Array.isArray(item.changes) ? { changedFiles: item.changes.map(({ path }) => path) } : {}),
});
const tool = (toolName: string, input: unknown, more = {}) => ({
  type: "dynamic_tool",
  toolName,
  input,
  ...more,
});
const fox = (name: string, input: unknown) => tool(`mcp__t3-code__${name}`, input);
const wrapped = (code: string) => tool("execute", { code }, { title: "execute" });
const web = (...patterns: string[]) => ({ type: "web_search", patterns });
const file = (operation: string, path: string, oldPath?: string) => ({
  type: "file_change",
  fileName: path,
  changes: [{ operation, path, ...(oldPath ? { oldPath } : {}) }],
});

describe("words for one step", () => {
  it.each<
    [
      Readonly<Record<string, unknown>>,
      WorkLogPresentationEntry["toolLifecycleStatus"],
      string | undefined,
    ]
  >([
    [fox("pull_request_merge", { number: 12 }), "completed", "Merged a pull request · #12"],
    [fox("pull_request_merge", { number: 12 }), "inProgress", "Merging a pull request · #12"],
    [
      fox("pull_request_read", { number: 3, repository: "acme/shop" }),
      "completed",
      "Read a pull request · acme/shop#3",
    ],
    [fox("pull_request_read", {}), "completed", "Read a pull request"],
    [fox("ci_logs", { number: 12, check: "lint" }), "completed", "Read CI logs · #12 · lint"],
    [
      fox("t3_thread_launch", { title: "Fix login" }),
      "completed",
      "Launched a project chat · Fix login",
    ],
    [
      fox("create_threads", { threads: [{ title: "One" }, { title: "Two" }] }),
      "completed",
      "Created Fox chats · One +1",
    ],
    [fox("t3_thread_search", { query: "login" }), "completed", "Searched chat content · login"],
    [
      fox("read_issue", { url: "https://linear.app/acme/issue/FOX-12/login" }),
      "completed",
      "Read an issue · FOX-12",
    ],
    [
      fox("request_secret", { label: "Webhook secret", value: "s3cr3t" }),
      "completed",
      "Asked for a secret · Webhook secret",
    ],
    [
      wrapped("await tools.t3_code.pull_request_merge({ number: 12 })"),
      "completed",
      "Merged a pull request · #12",
    ],
    [
      wrapped(
        'await tools.t3_code.t3_thread_search({ query: "one" }); await tools.foxdb.fox_find({ q: "two" })',
      ),
      "completed",
      "Searched chat content · one +1",
    ],
    [wrapped('await search({ query: "sheet" })'), "completed", "Looked for tools: sheet"],
    [wrapped("return 1 + 1"), "completed", "Ran a script"],
    [wrapped("return 1 + 1"), "inProgress", "Running a script"],
    [wrapped("return 1 + 1"), "failed", "Failed · Running a script"],
    [wrapped('await tools.foxdb.fox_find({ q: "parseRow" })'), "completed", undefined],
    [web("rust sqlite wal", "sqlite journal"), "completed", "Searched the web for rust sqlite wal"],
    [web("rust sqlite wal"), "inProgress", "Searching the web for rust sqlite wal"],
    [web("https://docs.rs/sqlx?token=abc"), "completed", "Opened docs.rs"],
    [web("https://docs.rs/sqlx?token=abc"), "failed", "Failed · Opening docs.rs"],
    [web("journal", "https://docs.rs/sqlx"), "completed", "Looked for journal on docs.rs"],
    [web(), "completed", undefined],
    [file("delete", "src/b.ts"), "completed", "Deleted b.ts"],
    [file("delete", "src/b.ts"), "failed", "Failed · Deleting b.ts"],
    [file("move", "src/b.ts", "src/a.ts"), "completed", "Moved a.ts to b.ts"],
    [file("move", "lib/a.ts", "src/a.ts"), "completed", "Moved a.ts to lib/a.ts"],
    [tool("Monitor", { description: "line monitor" }), "completed", "Set up a watch: line monitor"],
    [tool("ToolSearch", { query: "select:mcp__shop__buy" }), "completed", "Looked for tools: buy"],
    [
      tool("SendMessage", { to: "reviewer", message: "private words" }),
      "completed",
      "Sent a message to reviewer",
    ],
    [tool("SendMessage", { to: "a81f0c22d9e4b7713" }), "completed", "Sent a message to an agent"],
    [tool("codex.imagegen", { prompt: "a fox" }), "inProgress", "Making an image"],
    [
      { type: "thread_created", title: "Fix the login page", targetThreadId: "th2" },
      "completed",
      "Created chat: Fix the login page",
    ],
    [{ type: "thread_created", title: null, targetThreadId: "th2" }, "completed", "Created chat"],
    [
      {
        type: "approval_request",
        requestKind: "file-change",
        prompt: "update src/a.ts",
        status: "waiting",
      },
      "inProgress",
      "Wants to change files · update src/a.ts",
    ],
    [
      {
        type: "approval_request",
        requestKind: "file-change",
        prompt: "update src/a.ts",
        decision: "accept",
        status: "completed",
      },
      "completed",
      "Approved file change · update src/a.ts",
    ],
    [
      {
        type: "approval_request",
        requestKind: "file-change",
        prompt: "update src/a.ts",
        decision: "decline",
      },
      "completed",
      "Declined file change · update src/a.ts",
    ],
  ])("%o %s", (item, status, text) => {
    expect(resolveWorkEntryToolPresentation(entry(item, status))?.displayName).toBe(text);
  });

  it("names the server, the tool and what it was about, never a full address", () => {
    const words = (toolName: string, input: unknown) =>
      connectedToolWords(tool(toolName, input) as never);
    expect(words("mcp__foxdb__fox_find", { q: "parseRow", limit: 3 })).toBe(
      "foxdb: fox find · parseRow",
    );
    expect(words("foxdb.fox_find", {})).toBe("foxdb: fox find");
    expect(words("execute", { code: 'await tools.foxdb.fox_find({ q: "parseRow" })' })).toBe(
      "foxdb: fox find · parseRow",
    );
    expect(words("mcp__web__fetch", { url: "https://a.dev/x?key=1" })).toBe("web: fetch · a.dev");
    expect(words("Task", {})).toBeUndefined();
  });
});

describe("words for the step that runs", () => {
  const live = (item: Readonly<Record<string, unknown>>) => {
    const call = { status: "running", ...item } as unknown as OrchestrationV2TurnItem;
    const step = activityStepOf(
      call,
      call.type === "dynamic_tool" ? computerStepOf(call) : undefined,
    );
    return step && activityStepWords(JSON.parse(JSON.stringify(step)));
  };
  it.each<[Readonly<Record<string, unknown>>, string | undefined]>([
    [web("rust sqlite wal"), "Searching the web for rust sqlite wal"],
    [web("https://docs.rs/sqlx?token=abc"), "Opening docs.rs"],
    [web(), "Searching the web"],
    [tool("Read", { file_path: "/work/src/b.ts" }), "Reading b.ts"],
    [tool("Grep", { pattern: "parseRow", path: "/work/src" }), "Searching for parseRow in src"],
    [tool("Skill", { skill: "review" }), "Skill: review"],
    [tool("foxdb.fox_find", { q: "parseRow" }), "foxdb: fox find · parseRow"],
    [
      tool("cua_repl.js", {
        code: "const app = await cua.getApp('Notes'); await sky.type_text({ app, text: 'my secret' });",
      }),
      "Typing 9 characters in Notes",
    ],
    [tool("Task", {}), undefined],
  ])("%o", (item, text) => {
    expect(live(item)).toBe(text);
  });
  it("leaves a kind it does not know to the plain line", () => {
    expect(activityStepWords({ kind: "later", text: "x" })).toBeUndefined();
  });
});

describe("words for a group", () => {
  const source = { key: "mcp:foxdb", name: "foxdb", kind: "integration" };
  it("names a lone file and a lone tool", () => {
    expect(
      summarizeToolGroup([entry(tool("Read", { file_path: "src/b.ts" })), entry(tool("Task", {}))])
        .summary,
    ).toBe("Read b.ts and used Task");
  });
  it("counts the calls of a connected server", () => {
    const find = entry(tool("foxdb.fox_find", {}, { toolSource: source }));
    expect(summarizeToolGroup([find, find]).summary).toBe("Used foxdb ×2 (fox find)");
  });
  it("does not say that a deleted file was changed", () => {
    expect(summarizeToolGroup([entry(file("delete", "src/b.ts"))]).summary).toBe("Deleted b.ts");
  });
});
