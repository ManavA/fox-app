import { describe, expect, it } from "vite-plus/test";
import type { TimelineWorkEntry } from "./timelineRowContext";
import { outputExcerpt, stepLabel, stepTarget } from "./TimelineStepRow.logic";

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

describe("stepLabel", () => {
  it.each([
    ["completed", "Ran pnpm test --filter auth"],
    ["inProgress", "Running pnpm test --filter auth"],
    ["failed", "Failed pnpm test --filter auth"],
  ] as const)("names the whole command when it is %s", (toolLifecycleStatus, label) => {
    const entry = command({ command: "pnpm test --filter auth", toolLifecycleStatus });
    expect(stepLabel(entry, undefined)).toBe(label);
    expect(stepTarget(entry, undefined)).toBe("pnpm test --filter auth");
  });

  it("splits an MCP tool's wire name into server and tool", () => {
    const entry = command({
      itemType: "dynamic_tool",
      label: "mcp__tracker__get_issue",
      toolTitle: "mcp__tracker__get_issue",
    } as Partial<TimelineWorkEntry>);
    expect(stepLabel(entry, undefined)).toBe("tracker: get issue");
  });

  it("shows the first line of a script", () => {
    const entry = command({ command: "cat <<'X' > a.txt\nhello\nX" });
    expect(stepLabel(entry, undefined)).toBe("Ran cat <<'X' > a.txt …");
  });
});
