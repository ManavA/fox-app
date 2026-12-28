import type { OrchestrationV2ProjectedTurnItem as Row } from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-i18n";

export type CommandApprovalOutcome = "approved" | "declined";
export const commandApprovalLabel = {
  approved: msg("Approved"),
  declined: msg("Declined"),
} as const;

export type CommandApprovalRow = Row & { readonly commandApproval?: CommandApprovalOutcome };

function commandKey({ sourceThreadId, visibility, item }: Row): string | undefined {
  const ref = item.nativeItemRef;
  if (ref?.strength !== "strong") return undefined;
  return JSON.stringify([
    sourceThreadId,
    visibility,
    item.providerThreadId,
    item.providerTurnId,
    ref.driver,
    ref.nativeId,
  ]);
}

const foldedRows = new WeakMap<Row, CommandApprovalRow>();
const foldedLists = new WeakMap<ReadonlyArray<Row>, ReadonlyArray<CommandApprovalRow>>();

export function foldCommandApprovals<R extends Row>(
  rows: ReadonlyArray<R>,
): ReadonlyArray<R & CommandApprovalRow> {
  const cached = foldedLists.get(rows);
  if (cached) return cached as ReadonlyArray<R & CommandApprovalRow>;

  const commands = new Map<string, Row>();
  const approvals: Array<{ row: Row; key: string | undefined }> = [];
  for (const row of rows) {
    const { item } = row;
    if (item.type === "command_execution") {
      const key = commandKey(row);
      if (key) commands.set(key, row);
    } else if (
      item.type === "approval_request" &&
      item.requestKind === "command" &&
      item.command &&
      (item.status === "completed" || item.status === "cancelled")
    ) {
      approvals.push({ row, key: commandKey(row) });
    }
  }

  const approvalsPerCommand = new Map<string, number>();
  for (const { key } of approvals) {
    if (key !== undefined) approvalsPerCommand.set(key, (approvalsPerCommand.get(key) ?? 0) + 1);
  }

  const hidden = new Set<Row>();
  const outcomes = new Map<Row, CommandApprovalOutcome>();
  for (const { row, key } of approvals) {
    if (row.item.type !== "approval_request") continue;
    const command = key ? commands.get(key) : undefined;
    const outcome =
      row.item.status === "completed"
        ? "approved"
        : row.item.decision === "decline" ||
            row.item.decision === "cancel" ||
            command?.item.toolNonExecutionKind === "declined"
          ? "declined"
          : undefined;
    if (!outcome) continue;
    const foldIntoCommand =
      key !== undefined && command !== undefined && approvalsPerCommand.get(key) === 1;
    if (foldIntoCommand) hidden.add(row);
    outcomes.set(foldIntoCommand && command !== undefined ? command : row, outcome);
  }
  const result =
    outcomes.size === 0
      ? rows
      : rows.flatMap((row) => {
          if (hidden.has(row)) return [];
          const outcome = outcomes.get(row);
          if (!outcome) return [row];
          const previous = foldedRows.get(row);
          if (previous?.commandApproval === outcome) return [previous as R & CommandApprovalRow];
          const item =
            row.item.type === "approval_request" && row.item.command
              ? { ...row.item, type: "command_execution" as const, input: row.item.command.text }
              : row.item;
          const next = { ...row, item, commandApproval: outcome } as R & CommandApprovalRow;
          foldedRows.set(row, next);
          return [next];
        });
  foldedLists.set(rows, result);
  return result;
}
