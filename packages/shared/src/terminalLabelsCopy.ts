import type { TerminalProgramStatus, TerminalSummary } from "@t3tools/contracts/terminal";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { getTerminalLabel as getServerTerminalLabel, terminalNumber } from "./terminalLabels.ts";

/** @public */
export function getTerminalLabel(terminalId: string, resolve: M = mSource): string {
  const numericSuffix = terminalNumber(terminalId);
  return numericSuffix ? resolve(msg`Terminal ${{ number: numericSuffix }}`) : terminalId;
}

/**
 * The server sends the running process name, or its English idle default, which is shown translated.
 * @public
 */
export function resolveTerminalSessionLabel(
  terminalId: string,
  summary: Pick<TerminalSummary, "label" | "hasRunningSubprocess"> | null | undefined,
  resolve: M = mSource,
): string {
  const trimmed = summary?.label.trim();
  const isIdleDefault =
    !summary?.hasRunningSubprocess && trimmed === getServerTerminalLabel(terminalId);
  return trimmed && !isIdleDefault ? trimmed : getTerminalLabel(terminalId, resolve);
}

/**
 * What a program in a terminal is doing, in Fox's own words.
 * @public
 */
export function terminalProgramStatusLabel(
  status: Pick<TerminalProgramStatus, "state" | "kind" | "progress">,
  resolve: M = mSource,
): string {
  switch (status.state) {
    case "idle":
      return resolve(msg({ context: "program in a terminal" })`Idle`);
    case "working":
      return status.progress === null
        ? resolve(msg({ context: "program in a terminal" })`Working`)
        : resolve(
            msg({ context: "program in a terminal" })`Working, ${{ progress: status.progress }}%`,
          );
    case "done":
      return resolve(msg({ context: "program in a terminal" })`New result`);
    case "error":
      return resolve(msg({ context: "program in a terminal" })`Failed`);
    case "blocked":
      switch (status.kind) {
        case "permission":
          return resolve(msg({ context: "program in a terminal" })`Needs your permission`);
        case "question":
          return resolve(msg({ context: "program in a terminal" })`Needs your answer`);
        case "auth":
          return resolve(msg({ context: "program in a terminal" })`Needs you to sign in`);
        case null:
          return resolve(msg({ context: "program in a terminal" })`Needs you`);
      }
  }
}
