import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.entries(value)
    .filter(([, field]) => field !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, field]) => [key, sorted(field)]);
};

const contentOf = (item: OrchestrationV2TurnItem) => {
  if (item.type === "user_input_request") return { questions: item.questions };
  if (item.type !== "approval_request") return null;
  const { requestKind, prompt, command, mayRetryWithoutSandbox, reason } = item;
  const { fullAccessOverride, appName, pushHooks, options } = item;
  return {
    requestKind,
    prompt,
    command,
    mayRetryWithoutSandbox,
    reason,
    fullAccessOverride,
    appName,
    pushHooks,
    options,
  };
};

/** The item that says what a request asks. */
export const requestItem = (
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  request: Pick<OrchestrationV2RuntimeRequest, "id" | "kind">,
) =>
  turnItems.findLast(
    (item) =>
      item.type === (request.kind === "user_input" ? "user_input_request" : "approval_request") &&
      item.requestId === request.id,
  );

/**
 * Names all that a person sees of a request before they answer it. Two computers compare it, so
 * an answer never counts for anything else. Null for what no card can show.
 */
export const requestContentHash = (
  thread: Pick<OrchestrationV2AppThread, "id" | "worktreePath">,
  request: Pick<OrchestrationV2RuntimeRequest, "id" | "kind">,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): string | null => {
  const item = requestItem(turnItems, request);
  const content = item === undefined ? null : contentOf(item);
  if (content === null) return null;
  const seen = [1, thread.id, thread.worktreePath, request.id, request.kind, sorted(content)];
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(seen))));
};
