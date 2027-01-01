import { describe, expect, it } from "vite-plus/test";
import { projectControlOverview } from "./ControlOverview.ts";

describe("Control Fox overview", () => {
  it("removes credentials from returned labels and replaces a section whose last row vanishes", () => {
    const item = {
      id: "finished",
      kind: "thread" as const,
      title: "Build API_KEY=example-test-value",
      status: "completed",
      updatedAt: "2026-12-31T15:00:00.000Z",
    };
    const initial = projectControlOverview({ finished: [item] }, {});
    expect(initial.sections.finished.items[0]?.title).toBe("Build API_KEY=[REDACTED]");
    const cleared = projectControlOverview({}, { cursor: initial.cursor });
    expect(cleared.changedSections).toEqual(["finished"]);
    expect(cleared.sections.finished).toEqual({ total: 0, items: [] });
  });

  it("keeps each section short and detects changes even beyond the visible rows", () => {
    const rows = Array.from({ length: 7 }, (_, index) => ({
      id: String(index),
      kind: "thread" as const,
      title: `Thread ${index}`,
      status: "running",
      updatedAt: `2026-12-31T15:00:0${index}.000Z`,
    }));
    const initial = projectControlOverview({ running: rows }, {});
    expect(initial.sections.running.total).toBe(7);
    expect(initial.sections.running.items.map(({ id }) => id)).toEqual(["6", "5", "4", "3", "2"]);
    const unchanged = projectControlOverview({ running: rows }, { cursor: initial.cursor });
    expect(unchanged.changed).toBe(false);
    expect(unchanged.sections.running).toEqual({ total: 7, items: [] });
    const expanded = projectControlOverview(
      { running: rows },
      { cursor: initial.cursor, limit: 10 },
    );
    expect(expanded.sections.running.items).toHaveLength(7);

    const updated = projectControlOverview({ running: rows.slice(1) }, { cursor: initial.cursor });
    expect(updated.changed).toBe(true);
    expect(updated.changedSections).toEqual(["running"]);
    expect(updated.sections.running.items).toHaveLength(5);
  });
});
