import { terminalOutputSlice } from "@t3tools/shared/terminalOutput";
import { commandPreview } from "@t3tools/client-runtime/work-log/command-label";
import {
  toolGroupAction,
  workEntryCommandDescription,
  workEntryFileLabel,
} from "@t3tools/client-runtime/work-log/presentation";
import { itemWords } from "@t3tools/client-runtime/work-log/step-words";
import { claudeSkillInvocation, collectToolFilePaths } from "@t3tools/shared/toolActivity";
import { resolveT3McpToolPresentation } from "@t3tools/shared/t3McpToolPresentation";
import { mSource, msg } from "gt-react";

import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import type { MessageResolver } from "../../i18n/messages";
import { workEntryDisplayLabel } from "./MessagesTimeline.logic";
import type { TimelineWorkEntry } from "./timelineRowContext";

const BLANK_EDGES = /^(?:[ \t]*\r?\n)+|\s+$/gu;

// Lines that hold nothing but colour codes are blank on screen too.
const isBlank = (line: string) => line.replace(/\u001B\[[\d;]*m/gu, "").trim() === "";

/** The first and last lines of a step's output; short output stays whole. */
export function outputExcerpt(
  text: string,
  keep: { readonly head: number; readonly tail: number },
  preserveAnsi = true,
) {
  const trimmed = text.replace(BLANK_EDGES, "");
  const lines = trimmed.split("\n");
  const hidden = lines.length - keep.head - keep.tail;
  // Hiding one or two lines costs the reader more than it saves.
  if (hidden <= 2) return { head: lines.join("\n"), hidden: 0, tail: "" };
  // A blank line beside the cut would read as a gap in the row.
  let start = keep.head;
  while (start > 1 && isBlank(lines[start - 1]!)) start -= 1;
  let end = lines.length - keep.tail;
  while (end < lines.length - 1 && isBlank(lines[end]!)) end += 1;
  const tail = lines.slice(end).join("\n");
  return {
    head: lines.slice(0, start).join("\n"),
    hidden: end - start,
    tail: preserveAnsi ? terminalOutputSlice(trimmed, trimmed.length - tail.length) : tail,
  };
}

/** The newest lines of a running step's output, as its own terminal would show them. */
export function outputTail(text: string, keep: number) {
  const trimmed = text.replace(BLANK_EDGES, "");
  const lines = trimmed.split("\n");
  const start = Math.max(0, lines.length - keep);
  const tail = lines.slice(start).join("\n");
  return { hidden: start, tail: terminalOutputSlice(trimmed, trimmed.length - tail.length) };
}

function shownCommand(entry: TimelineWorkEntry): string | null {
  const command = entry.command?.trim();
  if (entry.itemType !== "command_execution" || !command) return null;
  return commandPreview(command);
}

/** What the step acted on, so its row can set it apart from the verb. */
export function stepTarget(
  entry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
  showWorkspaceName = true,
): string | null {
  const command = shownCommand(entry);
  if (command) return command;
  const item = entry.structuredPayload;
  if (item?.type === "file_change") {
    const path = item.changes?.[0]?.path ?? item.fileName;
    return path ? formatWorkspaceRelativePath(path, workspaceRoot, showWorkspaceName) : null;
  }
  if (toolGroupAction(entry) === "read" && item?.type === "dynamic_tool") {
    const [path] = collectToolFilePaths({ input: item.input });
    return path ? formatWorkspaceRelativePath(path, workspaceRoot) : null;
  }
  if (item?.type === "file_search") return item.pattern?.trim() || null;
  return null;
}

export function terminalStepTarget(entry: TimelineWorkEntry, workspaceRoot: string | undefined) {
  const item = entry.structuredPayload;
  const action = toolGroupAction(entry);
  if (item?.type === "file_change") {
    const paths = item.changes?.map(({ path }) => path) ?? (item.fileName ? [item.fileName] : []);
    return (
      paths.map((path) => formatWorkspaceRelativePath(path, workspaceRoot, false)).join(", ") ||
      null
    );
  }
  if (item?.type === "web_search") return item.patterns?.join(", ") || null;
  if (item?.type === "file_search") return item.pattern ? JSON.stringify(item.pattern) : null;
  if (item?.type === "dynamic_tool") {
    if (action === "read") {
      return (
        collectToolFilePaths({ input: item.input })
          .map((path) => formatWorkspaceRelativePath(path, workspaceRoot, false))
          .join(", ") || null
      );
    }
    if (typeof item.input === "object" && item.input !== null) {
      const input = item.input as Readonly<Record<string, unknown>>;
      if (/^(?:web[_ ]?)?fetch$/iu.test(item.toolName ?? "") && typeof input.url === "string") {
        return URL.parse(input.url)?.host || input.url;
      }
      if (action === "search" || action === "code-search" || action === "file-search") {
        const pattern = input.pattern ?? input.query;
        if (typeof pattern === "string") {
          const path =
            typeof input.path === "string"
              ? formatWorkspaceRelativePath(input.path, workspaceRoot, false)
              : undefined;
          return path ? `${JSON.stringify(pattern)} in ${path}` : JSON.stringify(pattern);
        }
      }
    }
  }
  return stepTarget(entry, workspaceRoot, false) ?? stepInput(entry);
}

/** A step as verb and target. Components pass `useMessages()` so it follows a language switch. */
export function stepLabel(
  entry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = mSource,
  showWorkspaceName = true,
): string {
  const program = shownCommand(entry);
  if (program === null) {
    const target = stepTarget(entry, workspaceRoot, showWorkspaceName);
    const fileLabel = workEntryFileLabel(entry, resolve, target ?? undefined);
    if (fileLabel) return fileLabel;
    const label = workEntryDisplayLabel(entry, workspaceRoot, resolve);
    // Some agents only send a tool's wire name, mcp__server__tool.
    const [, server, tool] = /^mcp__(.+?)__(.+)$/iu.exec(label) ?? [];
    return server && tool ? `${server}: ${tool.replaceAll("_", " ")}` : label;
  }
  const description = workEntryCommandDescription(entry, resolve);
  if (description) {
    return description === program || description.endsWith(` ${program}`)
      ? description
      : `${description} · ${program}`;
  }
  switch (entry.toolLifecycleStatus) {
    case "inProgress":
      return resolve(msg`Running ${{ program }}`);
    case "failed":
      return resolve(msg`Failed ${{ program }}`);
    case "declined":
      return resolve(msg`Declined ${{ program }}`);
    case "stopped":
      return resolve(msg`Stopped ${{ program }}`);
    default:
      return resolve(msg`Ran ${{ program }}`);
  }
}

const INPUT_LENGTH = 100;

/** What a tool was called with, on one line, for tools whose label doesn't say. */
export function stepInput(entry: TimelineWorkEntry): string | null {
  const item = entry.structuredPayload;
  if (item?.type !== "dynamic_tool" || toolGroupAction(entry) === "read") return null;
  const skill = claudeSkillInvocation(item.toolName, item.input);
  if (skill !== undefined) return skill.args ?? null;
  if (item.toolName && resolveT3McpToolPresentation(item.toolName)) return null;
  if (typeof item.input !== "object" || item.input === null || Array.isArray(item.input)) {
    return null;
  }
  if (entry.computerStep !== undefined || itemWords(item, undefined) !== undefined) return null;
  const text = Object.entries(item.input)
    .map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(", ")
    .replace(/\s+/gu, " ");
  if (!text) return null;
  return text.length > INPUT_LENGTH ? `${text.slice(0, INPUT_LENGTH).trimEnd()}…` : text;
}
