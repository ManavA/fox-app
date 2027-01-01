import { expect, it } from "vite-plus/test";

import type { ThreadStructureVisibleTurnItem } from "../state/models.ts";
import { diagnosticsForPath, threadDiagnostics } from "./thread-diagnostics.ts";

type Command = Extract<ThreadStructureVisibleTurnItem["item"], { type: "command_execution" }>;

function row(fields: Partial<Command>): ThreadStructureVisibleTurnItem {
  return {
    item: { type: "command_execution", status: "completed", input: "pnpm lint", ...fields },
  } as ThreadStructureVisibleTurnItem;
}

it("replaces a diagnostic only when the same command has newer captured output", () => {
  const cwd = "/workspace";
  const rows = [
    row({ cwd: "/workspace/pkg", output: "src/check.ts:2:1: error: Unexpected identifier" }),
    row({ cwd: "/workspace", output: "pkg/src/check.ts:3:1: warning: Unused import" }),
  ];
  const lines = (...extra: ThreadStructureVisibleTurnItem[]) => [
    ...diagnosticsForPath(threadDiagnostics([...rows, ...extra], cwd), "pkg/src/check.ts", cwd),
  ];

  expect(lines()).toEqual([
    [3, "warning"],
    [2, "error"],
  ]);
  expect(lines(row({ cwd: "/workspace/pkg", outputOmitted: true }))).toEqual([
    [3, "warning"],
    [2, "error"],
  ]);
  expect(lines(row({ cwd: "/workspace/pkg", status: "running", output: "" }))).toEqual([
    [3, "warning"],
    [2, "error"],
  ]);
  expect(lines(row({ cwd: "/workspace/pkg", output: "" }))).toEqual([[3, "warning"]]);
});
