import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineWorkEntry } from "./timelineRowContext";
import {
  outputExcerpt,
  outputTail,
  stepInput,
  stepLabel,
  stepTarget,
} from "./TimelineStepRow.logic";

const command = (fields: Partial<TimelineWorkEntry>) =>
  ({
    id: "step",
    createdAt: "2026-03-17T19:12:28.000Z",
    label: "Ran command",
    tone: "tool",
    itemType: "command_execution",
    toolLifecycleStatus: "completed",
    ...fields,
  }) as TimelineWorkEntry;

it("labels an app-managed Fox skill read with the skill name", () => {
  const path = "/data/fox-skills/plain/fox-dev-build/SKILL.md";
  const entry = command({
    itemType: "dynamic_tool",
    structuredPayload: {
      type: "dynamic_tool",
      toolName: "Read",
      input: { path },
    },
  } as Partial<TimelineWorkEntry>);
  expect(stepLabel(entry, "/work/project")).toBe("Fox skill: build");
});

describe("outputTail", () => {
  it("keeps the color in effect at the start of a clipped tail", () => {
    expect(outputTail("\u001b[31mone\ntwo\nthree", 1).tail).toMatch(/\u001b\[[\d;]+mthree$/);
  });
  it("follows the newest lines and counts the ones above them", () => {
    const text = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(outputTail(`${text}\n`, 3)).toEqual({ hidden: 17, tail: "line 18\nline 19\nline 20" });
    expect(outputTail("one\ntwo\n", 3)).toEqual({ hidden: 0, tail: "one\ntwo" });
  });
});

describe("outputExcerpt", () => {
  it.each([
    { name: "keeps short output whole", lines: 6, head: 6, hidden: 0, tail: 0 },
    {
      name: "keeps the first and last lines of long output",
      lines: 40,
      head: 2,
      hidden: 35,
      tail: 3,
    },
  ])("$name", ({ lines, head, hidden, tail }) => {
    const text = `\n${Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join("\n")}\n\n`;
    const excerpt = outputExcerpt(text, { head: 2, tail: 3 });
    expect(excerpt.head.split("\n")).toHaveLength(head);
    expect(excerpt.hidden).toBe(hidden);
    expect(excerpt.tail === "" ? 0 : excerpt.tail.split("\n").length).toBe(tail);
    expect(`${excerpt.head}\n${excerpt.tail}`.trimEnd().endsWith(`line ${lines}`)).toBe(true);
  });
});

it("leaves no blank line beside the cut in long output", () => {
  const text = "RUN\n\na\nb\nc\nd\n\nFiles 4\nTests 32";
  expect(outputExcerpt(text, { head: 2, tail: 3 })).toEqual({
    head: "RUN",
    hidden: 6,
    tail: "Files 4\nTests 32",
  });
});

describe("stepInput", () => {
  const tool = (toolName: string, input: unknown) =>
    command({
      itemType: "dynamic_tool",
      label: toolName,
      structuredPayload: { type: "dynamic_tool", toolName, input },
    } as Partial<TimelineWorkEntry>);

  it("names what another server's tool was called with", () => {
    expect(
      stepInput(tool("mcp__tracker__get_issue", { id: 214, include: ["a"], note: "x\ny" })),
    ).toBe('id: 214, include: ["a"], note: x y');
    expect(stepInput(tool("mcp__tracker__list", {}))).toBeNull();
  });

  it("shows only the arguments for a skill already named in the label", () => {
    expect(stepInput(tool("Skill", { skill: "review" }))).toBeNull();
    expect(stepInput(tool("Skill", { skill: "review", args: "the changes" }))).toBe("the changes");
  });

  it("leaves Fox's own tools to their labels", () => {
    expect(stepInput(tool("mcp__t3-code__t3_thread_read", { threadId: "a" }))).toBeNull();
  });
});

describe("stepLabel", () => {
  it("shows Editing while the tool is still sending its path", () => {
    const entry = command({
      itemType: "file_change",
      label: "Edit",
      toolLifecycleStatus: "inProgress",
      structuredPayload: { type: "file_change", operation: "edit", fileName: "" },
    } as Partial<TimelineWorkEntry>);
    expect(stepTarget(entry, "/repo")).toBeNull();
    expect(stepLabel(entry, "/repo")).toBe("Editing");
  });

  it.each([
    ["completed", "Ran pnpm test --filter auth"],
    ["inProgress", "Running pnpm test --filter auth"],
    ["failed", "Failed pnpm test --filter auth"],
  ] as const)("names the whole command when it is %s", (toolLifecycleStatus, label) => {
    const entry = command({ command: "pnpm test --filter auth", toolLifecycleStatus });
    expect(stepLabel(entry, undefined)).toBe(label);
    expect(stepTarget(entry, undefined)).toBe("pnpm test --filter auth");
  });

  it.each([
    "/work/chats/2026-12-28-long-folder/hello.py",
    "2026-12-28-long-folder/hello.py",
    "hello.py",
  ])("shows a path inside the chat folder for %s", (fileName) => {
    const at = DateTime.makeUnsafe("2026-12-28T00:00:00Z");
    const entry = command({
      itemType: "file_change",
      changedFiles: [fileName],
      structuredPayload: {
        type: "file_change",
        fileName,
        operation: "create",
        id: TurnItemId.make("file"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
      },
    });
    const root = "/work/chats/2026-12-28-long-folder";
    expect(stepLabel(entry, root, undefined, false)).toBe("Created hello.py");
    expect(stepLabel(entry, root)).toBe("Created 2026-12-28-long-folder/hello.py");
  });

  it("splits an MCP tool's wire name into server and tool", () => {
    const entry = command({
      itemType: "dynamic_tool",
      label: "mcp__tracker__get_issue",
      toolTitle: "mcp__tracker__get_issue",
    } as Partial<TimelineWorkEntry>);
    expect(stepLabel(entry, undefined)).toBe("tracker: get issue");
  });

  it("does not repeat a command already at the end of its description", () => {
    const entry = command({
      command: "npm test",
      structuredPayload: { type: "command_execution", description: "Run npm test" },
    } as Partial<TimelineWorkEntry>);
    expect(stepLabel(entry, undefined)).toBe("Run npm test");
  });
  it("shows the first line of a script", () => {
    const entry = command({ command: "cat <<'X' > a.txt\nhello\nX" });
    expect(stepLabel(entry, undefined)).toBe("Ran cat <<'X' > a.txt …");
  });
});
