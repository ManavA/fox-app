import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
          threadId: ThreadId.make("thread-a"),
          link: "https://outside.example/chat",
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

  it("puts work that needs a person first and links rows to Fox", () => {
    const page = dashboardPage(
      {
        ...overview,
        sections: { ...overview.sections, needsPerson: overview.sections.running },
      },
      "en",
      { environmentId: EnvironmentId.make("env") },
    );
    expect(page.indexOf('id="needsPerson"')).toBeLessThan(page.indexOf('id="running"'));
    expect(page).toContain('href="/threads/env/thread-a"');
    expect(page).not.toContain("outside.example");
    expect(page).not.toContain('id="upcoming"');
  });

  it("omits private labels when the dashboard is opened with masking on", () => {
    const page = dashboardPage(overview, "en", {
      environmentId: EnvironmentId.make("env"),
      hidePrivateDetails: true,
    });
    expect(page).not.toContain("/threads/env/");
    expect(page).not.toContain("onerror");
    expect(page).not.toContain("Broken");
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
