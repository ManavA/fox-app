import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import { type M, type Msg, msg, part, plural } from "gt-i18n";

import { approvalHeading } from "../state/threadRequests.ts";

type Approval = Extract<OrchestrationV2TurnItem, { type: "approval_request" }>;
type Question = Extract<OrchestrationV2TurnItem, { type: "user_input_request" }>;

const APPROVED: Record<ProviderRequestKind, string | Msg> = {
  command: msg("Approved command"),
  "file-change": msg("Approved file change"),
  "file-read": msg("Approved reading files"),
  permission: msg("Approved permission"),
  "mcp-elicitation": msg("Approved app request"),
};
const DECLINED: Record<ProviderRequestKind, string | Msg> = {
  command: msg("Declined command"),
  "file-change": msg("Declined file change"),
  "file-read": msg("Declined reading files"),
  permission: msg("Declined permission"),
  "mcp-elicitation": msg("Declined app request"),
};

/** A request can also end without an answer, so only a stored decision says that it was declined. */
export function approvalRequestLabel(item: Approval, resolve: M): string {
  if (item.decision === "decline" || item.decision === "cancel") {
    return resolve(DECLINED[item.requestKind]);
  }
  switch (item.status) {
    case "completed":
      return resolve(APPROVED[item.requestKind]);
    case "pending":
    case "running":
    case "waiting":
      return resolve(approvalHeading(item));
    default:
      return resolve(msg("Approval requested"));
  }
}

export function questionRequestLabel(item: Pick<Question, "questions">, resolve: M): string {
  const first = item.questions
    .map(({ question }) => question.replace(/\s+/g, " ").trim())
    .find((text) => text !== "");
  if (first === undefined) return resolve(msg("Input requested"));
  const count = item.questions.length;
  return count === 1
    ? resolve(msg`Asked: ${{ question: first }}`)
    : resolve(
        msg`${plural({ count }, { one: part`Asked ${{ count }} question`, other: part`Asked ${{ count }} questions` })}: ${{ question: first }}`,
      );
}
