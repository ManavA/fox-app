import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { describe, expect, it } from "vite-plus/test";

import { finishedCommandTimes, newlyFinished } from "./terminalNotifications.logic";

const terminal = (terminalId: string, finishedAt?: number): TerminalSummary => ({
  threadId: "thread",
  terminalId,
  cwd: "/repo",
  worktreePath: null,
  status: "running",
  pid: 1,
  exitCode: null,
  exitSignal: null,
  hasRunningSubprocess: false,
  label: "Terminal 1",
  updatedAt: "2026-11-15T00:00:00.000Z",
  ...(finishedAt === undefined
    ? {}
    : { finishedCommand: { text: "make", exitCode: 0, durationMs: 20_000, finishedAt } }),
});

describe("newlyFinished", () => {
  it("stays quiet about commands that finished before the app looked", () => {
    expect(newlyFinished(undefined, [terminal("a", 5)])).toEqual([]);
  });

  it("returns each finished command once", () => {
    const before = [terminal("a", 5), terminal("b")];
    const after = [terminal("a", 5), terminal("b", 9), terminal("c", 9)];
    expect(
      newlyFinished(finishedCommandTimes(before), after).map((each) => each.terminalId),
    ).toEqual(["b", "c"]);
    expect(newlyFinished(finishedCommandTimes(after), after)).toEqual([]);
  });
});
