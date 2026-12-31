import type { RunStep } from "@t3tools/contracts/runSteps";

const PUSHED = /\bgit\s(?:[^;&|\n]*\s)?push\b(?![^;&|\n]*\s(?:--dry-run|-n)\b)/;
const PUBLISHED =
  /\b(?:(?:npm|pnpm|yarn|bun|cargo|poetry|uv|gem)\s(?:[^;&|\n]*\s)?(?:publish|push)|docker\s(?:[^;&|\n]*\s)?push|twine\supload|gh\srelease\s(?:create|upload|delete))\b(?![^;&|\n]*\s--dry-run\b)/;
const SENT =
  /\bgh\s(?:pr|issue)\s(?:create|comment|close|merge|review|edit|reopen)\b|\b(?:sendmail|mailx?)\s|\bcurl\s[^;&|\n]*(?:-X\s*|--request[\s=])(?:POST|PUT|PATCH|DELETE)\b[^;&|\n]*\bhttps?:\/\/(?!localhost|127\.|\[::1\])/;
const SENDING_TOOL =
  /(?:^|[_.\-/ ])(?:send|reply|post|publish|create_(?:pull_request|issue|comment))(?:[_.\-/ ]|$)/i;

/** Known ways out of this computer. An unknown one goes unmarked, so no mark proves nothing. */
export function permanentEffect(
  command: string | null,
  toolName: string | null,
): RunStep["permanent"] {
  if (command !== null) {
    if (PUSHED.test(command)) return "pushed";
    if (PUBLISHED.test(command)) return "published";
    if (SENT.test(command)) return "sent";
  }
  return toolName !== null && SENDING_TOOL.test(toolName) ? "sent" : undefined;
}
