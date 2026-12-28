import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { deriveThreadListShelves, partitionThreadList } from "./threadList.ts";

function shell(id: string, snoozedUntil: string | null): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("orders snoozed threads by wake time, missing or invalid wakes first, ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });
});

it("moves a settled race lead through Working and back to the active list for a choice", () => {
  const lead = { ...shell("lead", null), settledOverride: "settled" as const };
  const input = {
    threads: [lead],
    now: "2026-04-10T12:00:00.000Z",
    workingShelfEnabled: true,
  };
  const working = partitionThreadList({ ...input, raceStatus: () => "working" });
  expect(working.workingThreads).toEqual([lead]);
  const choosing = partitionThreadList({ ...input, raceStatus: () => "choose" });
  expect(choosing.activeThreads).toEqual([lead]);
  expect(partitionThreadList(input).settledThreads).toEqual([lead]);
});

it("keeps parked tabs visible in folded shelves and past the settled page", () => {
  const recent = { ...shell("recent", null), group: null };
  const settled = { ...shell("settled-tab", null), group: null };
  const snoozed = { ...shell("snoozed-tab", "2026-04-12T09:00:00.000Z"), group: null };
  const shelves = deriveThreadListShelves({
    workingThreads: [],
    snoozedThreads: [snoozed],
    settledThreads: [recent, settled],
    workingShelfExpanded: false,
    snoozedShelfExpanded: false,
    settledShelfExpanded: false,
    workingRouteThreadKey: null,
    parkedRouteThreadKey: null,
    retainedThreadKeys: ["env-a:settled-tab", "env-a:snoozed-tab"],
    settledLimit: 1,
  });
  expect(shelves.renderedSettledThreads).toEqual([settled]);
  expect(shelves.visibleSnoozedThreads).toEqual([snoozed]);
  expect(shelves.hiddenSettledCount).toBe(0);
});
