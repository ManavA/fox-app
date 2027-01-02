import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

import { hostOf } from "./computerActions.ts";
import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";
import { calledTool, withMore } from "./toolScript.ts";

const MAX_DETAIL = 60;

export const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** The first line of a text, short enough to stand in a row. */
export function shortLine(value: unknown, most = MAX_DETAIL): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value
    .trim()
    .split(/[\r\n]/u, 1)[0]!
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (line === "") return undefined;
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
}

const numberOf = (input: Readonly<Record<string, unknown>>) => {
  const fromUrl =
    typeof input.url === "string"
      ? /\/(?:pull|pulls|merge_requests|issues|pull-requests)\/(\d+)(?:[/?#]|$)/u.exec(
          input.url,
        )?.[1]
      : undefined;
  const number = fromUrl ?? input.number;
  return (typeof number === "number" && Number.isSafeInteger(number) && number > 0) ||
    fromUrl !== undefined
    ? `#${number}`
    : undefined;
};

const issueKey = (input: Readonly<Record<string, unknown>>) => {
  if (typeof input.url === "string") {
    const key = /\/(?:issue|browse)\/([A-Z][A-Z\d]*-\d+)(?:[/?#]|$)/u.exec(input.url)?.[1];
    return key ?? numberOf(input);
  }
  const key = shortLine(typeof input.key === "number" ? String(input.key) : input.key, 40);
  return key !== undefined && /^\d+$/u.test(key) ? `#${key}` : key;
};

/** What a call of one of Fox's own tools was about: a number, a title or the words looked for. */
export function foxToolSubject(
  toolName: string | null | undefined,
  given: unknown,
): string | undefined {
  const { call, more } = calledTool({ toolName, input: given });
  return withMore(subjectOf(call.toolName, call.input), more);
}

function subjectOf(toolName: string | null | undefined, given: unknown): string | undefined {
  const input = asRecord(given);
  const tool = resolveT3McpToolId(toolName);
  if (input === undefined || tool === null) return undefined;
  switch (tool) {
    case "pull_request_read":
    case "pull_request_update":
    case "pull_request_respond":
    case "pull_request_review":
    case "pull_request_merge":
    case "read_pull_request_guide":
    case "ci_logs":
    case "ci_rerun": {
      const number = numberOf(input);
      const place = shortLine(input.repository, 40);
      const check = tool.startsWith("ci_") ? shortLine(input.check, 40) : undefined;
      const named = number === undefined ? undefined : `${place ?? ""}${number}`;
      return [named, check].filter((text) => text !== undefined).join(" · ") || undefined;
    }
    case "read_issue":
    case "comment_on_issue":
    case "set_issue_state":
    case "link_issue":
    case "unlink_issue":
      return issueKey(input);
    case "list_issues":
    case "pull_request_list":
    case "t3_thread_search":
      return shortLine(input.query);
    // A search by exact names, such as `t3_thread_start`, says nothing to a person.
    case "tool_search":
      return typeof input.query === "string" && input.query.includes("_")
        ? undefined
        : shortLine(input.query);
    case "pull_request_create":
    case "create_issue":
    case "delegate_task":
    case "schedule_task":
    case "update_scheduled_task":
    case "t3_thread_launch":
    case "t3_thread_start":
    case "t3_project_create":
      return shortLine(input.title);
    case "t3_swarm":
      return input.action === "start" ? shortLine(input.title) : undefined;
    case "create_threads": {
      const threads = Array.isArray(input.threads) ? input.threads : [];
      const title = shortLine(asRecord(threads[0])?.title);
      return title === undefined || threads.length < 2 ? title : `${title} +${threads.length - 1}`;
    }
    case "t3_worktree_commit":
      return shortLine(input.message);
    case "request_secret":
      return shortLine(input.label);
    default:
      return undefined;
  }
}

/** A tool's name without the server and the marks of its wire form. */
export function plainToolName(toolName: string): string {
  const name = /^mcp__.+?__(.+)$/u.exec(toolName)?.[1] ?? toolName.split(".").at(-1)!;
  return name.replaceAll("_", " ").trim() || toolName;
}

const SUBJECT_KEYS = ["q", "query", "target", "path", "name", "title"];

/** "foxdb: fox find · parseRow" for a tool of a connected server. Addresses show only their host. */
export function connectedToolWords(
  given: Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
): string | undefined {
  const { call: item, more } = calledTool(given);
  if (item !== given && resolveT3McpToolId(item.toolName)) return undefined;
  const wire = item.toolName ?? "";
  const [, mcpServer] = /^mcp__(.+?)__.+$/u.exec(wire) ?? [];
  const dotted = /^([\w-]+)\.[\w-]+$/u.exec(wire)?.[1];
  const server =
    item.toolSource?.kind === "integration"
      ? item.toolSource.name
      : (mcpServer ?? (item.toolSource === undefined ? dotted : undefined));
  if (server === undefined) return undefined;
  const input = asRecord(item.input);
  const subject =
    SUBJECT_KEYS.map((key) => input?.[key])
      .map((value) => (/^https?:\/\//iu.test(String(value)) ? hostOf(value) : shortLine(value)))
      .find((text) => text !== undefined) ?? hostOf(input?.url);
  const name = `${server}: ${plainToolName(wire)}`;
  return withMore(subject === undefined ? name : `${name} · ${subject}`, more);
}
