import { nativeTerminalsNeedingAttention } from "@t3tools/client-runtime/state/terminal";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { describe, expect, it } from "vite-plus/test";

import { newTerminalAlerts, terminalEventTimes } from "./terminalNotifications.logic";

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

describe("newTerminalAlerts", () => {
  it("stays quiet about commands that finished before the app looked", () => {
    expect(newTerminalAlerts(undefined, [terminal("a", 5)])).toEqual([]);
  });

  it("returns each finished command once", () => {
    const before = [terminal("a", 5), terminal("b")];
    const after = [terminal("a", 5), terminal("b", 9), terminal("c", 9)];
    expect(
      newTerminalAlerts(terminalEventTimes(before), after).map((each) => each.terminal.terminalId),
    ).toEqual(["b", "c"]);
    expect(newTerminalAlerts(terminalEventTimes(after), after)).toEqual([]);
  });

  it("returns a program's notice once, and one alert when its command also ended", () => {
    const notice = { kind: "blocked", title: null, text: "Run it?", at: 7 } as const;
    const known = terminalEventTimes([terminal("a"), terminal("b")]);
    const after = [
      { ...terminal("a"), notice },
      { ...terminal("b", 8), notice },
    ];
    expect(newTerminalAlerts(known, after).map((alert) => alert.kind)).toEqual([
      "notice",
      "command",
    ]);
    expect(newTerminalAlerts(terminalEventTimes(after), after)).toEqual([]);
  });
});

it("counts native agents that report they are blocked", () => {
  const blocked = { state: "blocked", kind: "question", progress: null, message: null } as const;
  const nativeId = "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d";
  const endedId = "native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d";
  expect(
    nativeTerminalsNeedingAttention([
      { ...terminal(nativeId), programStatus: blocked },
      { ...terminal(endedId), programStatus: blocked, status: "exited", pid: null },
      { ...terminal("shell"), programStatus: blocked },
      terminal("native-deepseek-a23c32d7-a8a0-40f2-b453-bfb5c615335d"),
    ]),
  ).toBe(1);
});
