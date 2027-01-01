import { describe, expect, it } from "vite-plus/test";

import { dashboardPage, formatControlOverview } from "./presentation.ts";

const overview = {
  cursor: "next",
  changed: true,
  changedSections: [
    "running",
    "needsPerson",
    "finished",
    "upcoming",
    "pullRequests",
    "pausedWorkflows",
  ] as const,
  sections: {
    running: {
      total: 1,
      items: [
        {
          id: "thread-a",
          kind: "thread" as const,
          title: '<img src=x onerror="alert(1)">',
          status: "running",
          updatedAt: "2026-12-30T10:00:00.000Z",
        },
      ],
    },
    needsPerson: { total: 0, items: [] },
    finished: {
      total: 2,
      items: [
        {
          id: "thread-b",
          kind: "thread" as const,
          title: "Broken\u001b[2J\nRunning",
          status: "failed",
          updatedAt: "2026-12-30T10:00:00.000Z",
        },
      ],
    },
    upcoming: { total: 0, items: [] },
    pullRequests: { total: 0, items: [] },
    pausedWorkflows: { total: 0, items: [] },
  },
};

describe("Control Fox overview presentation", () => {
  it("renders an escaped, localized browser page without controls for changing work", () => {
    const page = dashboardPage(overview, "de-DE,de;q=0.9");
    expect(page).toContain('<html lang="de">');
    expect(page).toContain("Läuft");
    expect(page).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(page).not.toContain("<img");
    expect(page).not.toContain("<form");
    expect(page).toContain('content="15"');
  });

  it("shows counts and outcomes while keeping terminal data on one line", () => {
    const text = formatControlOverview(overview);
    expect(text).toContain("Finished (2)");
    expect(text).toContain("Broken[2J Running (Failed)");
    expect(text).toContain("Needs you (0)");
    expect(text).not.toContain("\u001b");
  });
  it("leaves unchanged sections out of terminal updates", () => {
    const text = formatControlOverview({ ...overview, changedSections: ["running"] });
    expect(text).toContain("Running (1)");
    expect(text).not.toContain("Finished");
  });
});
