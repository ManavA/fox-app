import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";

/** About 30,000 tokens. The first request says what the work was and the end what worked. */
const MAX_CHARS = 110_000;
const START_CHARS = 20_000;

const short = (text: string, max: number) => {
  const trimmed = text.trim();
  return trimmed.length <= max
    ? trimmed
    : `${trimmed.slice(0, max / 2)}\n[...]\n${trimmed.slice(-max / 2)}`;
};

const line = (item: OrchestrationV2TurnItem): string | undefined => {
  switch (item.type) {
    case "user_message":
      return `PERSON: ${short(item.text, 8_000)}`;
    case "assistant_message":
      return `AGENT: ${short(item.text, 6_000)}`;
    case "command_execution": {
      const failed = item.outputIndicatesFailure === true || (item.exitCode ?? 0) !== 0;
      const output = item.output === undefined ? "" : `\n${short(item.output, failed ? 800 : 400)}`;
      return `COMMAND${failed ? " (failed)" : ""}: ${short(item.input, 1_500)}${output}`;
    }
    case "file_change":
      return `CHANGED FILE: ${item.fileName}`;
    case "dynamic_tool":
      return item.toolName === null ? undefined : `TOOL: ${item.toolName}`;
    case "web_search":
      return `WEB SEARCH: ${(item.patterns ?? []).join(", ")}`;
    case "subagent":
      return `HELPER AGENT: ${short(item.prompt, 1_000)}\n${short(item.result ?? "", 1_500)}`;
    default:
      return undefined;
  }
};

/** What a model needs of a chat to describe its work, without keys and addresses. */
export const skillConversation = (
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  home: string,
): string => {
  const text = scrubPersonalText(
    items
      .flatMap((item) => line(item) ?? [])
      .join("\n\n")
      .replaceAll(home, "~"),
  );
  return text.length <= MAX_CHARS
    ? text
    : `${text.slice(0, START_CHARS)}\n\n[middle of the conversation left out]\n\n${text.slice(START_CHARS - MAX_CHARS)}`;
};
