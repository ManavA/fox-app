import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts/ipc";

import {
  buildSidebarThreadMenuItems,
  compactChatTitleMenu,
  buildThreadActionMenuItems,
  canSaveAsSkill,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it.each([false, true])(
    "offers the program action so it can report blockers (running: %s)",
    (isRunning) => {
      const find = (canContinueInTerminal: boolean) =>
        buildThreadActionMenuItems({ ...baseState, isRunning, canContinueInTerminal }).find(
          ({ id }) => id === "continue-in-terminal",
        );
      expect(find(false)).toBeUndefined();
      expect(find(true)?.label).toBe("Open in program");
    },
  );

  it("offers Save as skill once an answer is there and nothing runs", () => {
    const ids = (canSave: boolean) =>
      buildThreadActionMenuItems({ ...baseState, canSaveAsSkill: canSave }).map(({ id }) => id);
    expect(ids(true)).toContain("save-as-skill");
    expect(ids(false)).not.toContain("save-as-skill");
    const latestRun = { completedAt: "2026-08-07T15:00:00Z" } as never;
    expect(canSaveAsSkill({ latestRun, runtime: null })).toBe(true);
    expect(canSaveAsSkill({ latestRun, runtime: { status: "running" } as never })).toBe(false);
    expect(canSaveAsSkill({ latestRun: null, runtime: null })).toBe(false);
  });

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("offers a copy's result on the first level, once its agent is done", () => {
    const entry = (isRunning: boolean, canAddToProject: boolean) =>
      buildSidebarThreadMenuItems({
        ...baseState,
        isRunning,
        canAddToProject,
        confirmsDelete: true,
      }).find(({ id }) => id === "add-to-project");
    expect(entry(false, true)?.disabled).toBe(false);
    expect(entry(true, true)?.disabled).toBe(true);
    expect(entry(false, false)).toBeUndefined();
  });

  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});

it("keeps the chat title menu to eight entries and preserves all actions", () => {
  const items = buildThreadActionMenuItems({
    ...baseState,
    branch: "main",
    canFind: true,
    canContinueInTerminal: true,
  });
  const compact = compactChatTitleMenu(items, "More");
  expect(compact.map(({ id }) => id)).toEqual([
    "find",
    "pin",
    "rename",
    "settle",
    "copy-thread",
    "continue-in-terminal",
    "archive",
    "more",
  ]);
  const more = compact.find(({ id }) => id === "more");
  expect(more?.children?.map(({ id }) => id)).toContain("delete");
  expect(
    compact
      .flatMap((item) =>
        item.id === "more" ? (item.children?.map(({ id }) => id) ?? []) : [item.id],
      )
      .sort(),
  ).toEqual(items.map(({ id }) => id).sort());
});
