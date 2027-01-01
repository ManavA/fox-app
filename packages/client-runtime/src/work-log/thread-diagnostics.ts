import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { resolveMarkdownLinkPath } from "@t3tools/shared/fileLinks";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";

import type { ThreadStructureVisibleTurnItem } from "../state/models.ts";
import { outputDiagnostics, type OutputDiagnostic } from "./outputView.ts";

type Severity = OutputDiagnostic["severity"];
type Command = Extract<ThreadStructureVisibleTurnItem["item"], { type: "command_execution" }>;
export type DiagnosticLines = ReadonlyMap<number, Severity>;

const parsed = new WeakMap<Command, readonly OutputDiagnostic[]>();
const emptyLines: DiagnosticLines = new Map();

export function diagnosticPath(path: string, cwd: string): string {
  return normalizeProjectPathForComparison(resolveMarkdownLinkPath(path, cwd));
}

export function threadDiagnostics(
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
  workspaceRoot: string,
): ReadonlyMap<string, DiagnosticLines> {
  const diagnostics = new Map<string, Map<number, Severity>>();
  const seen = new Set<string>();
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const item = rows[index]?.item;
    if (
      item?.type !== "command_execution" ||
      (item.status !== "completed" && item.status !== "failed") ||
      item.outputOmitted ||
      item.output === undefined
    ) {
      continue;
    }
    const cwd = diagnosticPath(item.cwd || workspaceRoot, workspaceRoot);
    const key = JSON.stringify([cwd, item.input]);
    if (seen.has(key)) continue;
    seen.add(key);

    let output = parsed.get(item);
    if (output === undefined) {
      output = outputDiagnostics(commandItemOutput(item) ?? "", item.input);
      parsed.set(item, output);
    }
    for (const { path, line, severity } of output) {
      const absolutePath = diagnosticPath(path, cwd);
      let lines = diagnostics.get(absolutePath);
      if (lines === undefined) {
        lines = new Map();
        diagnostics.set(absolutePath, lines);
      }
      if (lines.get(line) !== "error") lines.set(line, severity);
    }
  }
  return diagnostics;
}

export function diagnosticsForPath(
  diagnostics: ReadonlyMap<string, DiagnosticLines>,
  path: string | null,
  cwd: string,
): DiagnosticLines {
  return path === null ? emptyLines : (diagnostics.get(diagnosticPath(path, cwd)) ?? emptyLines);
}
