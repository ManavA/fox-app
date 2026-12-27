import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { toolGroupAction, workEntryFileLabel } from "@t3tools/client-runtime/work-log/presentation";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import { mSource, msg } from "gt-react";

import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import type { MessageResolver } from "../../i18n/messages";
import { workEntryDisplayLabel } from "./MessagesTimeline.logic";
import type { TimelineWorkEntry } from "./timelineRowContext";

const BLANK_EDGES = /^(?:[ \t]*\r?\n)+|\s+$/gu;

/** The first and last lines of a step's output; short output stays whole. */
export function outputExcerpt(
  text: string,
  keep: { readonly head: number; readonly tail: number },
) {
  const lines = text.replace(BLANK_EDGES, "").split("\n");
  const hidden = lines.length - keep.head - keep.tail;
  // Hiding one or two lines costs the reader more than it saves.
  if (hidden <= 2) return { head: lines.join("\n"), hidden: 0, tail: "" };
  return {
    head: lines.slice(0, keep.head).join("\n"),
    hidden,
    tail: lines.slice(-keep.tail).join("\n"),
  };
}

function shownCommand(entry: TimelineWorkEntry): string | null {
  const command = entry.command?.trim();
  if (entry.itemType !== "command_execution" || !command) return null;
  const [first = "", ...rest] = commandDisplayText(command).split("\n");
  return rest.length > 0 ? `${first} …` : first;
}

/** What the step acted on, so its row can set it apart from the verb. */
export function stepTarget(
  entry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
): string | null {
  const command = shownCommand(entry);
  if (command) return command;
  const item = entry.structuredPayload;
  if (item?.type === "file_change") {
    return formatWorkspaceRelativePath(item.changes?.[0]?.path ?? item.fileName, workspaceRoot);
  }
  if (toolGroupAction(entry) === "read" && item?.type === "dynamic_tool") {
    const [path] = collectToolFilePaths({ input: item.input });
    return path ? formatWorkspaceRelativePath(path, workspaceRoot) : null;
  }
  if (item?.type === "file_search") return item.pattern?.trim() || null;
  return null;
}

/** A step as verb and target. Components pass `useMessages()` so it follows a language switch. */
export function stepLabel(
  entry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = mSource,
): string {
  const program = shownCommand(entry);
  if (program === null) {
    const target = stepTarget(entry, workspaceRoot);
    const fileLabel = target ? workEntryFileLabel(entry, resolve, target) : undefined;
    if (fileLabel) return fileLabel;
    const label = workEntryDisplayLabel(entry, workspaceRoot, resolve);
    // Some agents only send a tool's wire name, mcp__server__tool.
    const [, server, tool] = /^mcp__(.+?)__(.+)$/iu.exec(label) ?? [];
    return server && tool ? `${server}: ${tool.replaceAll("_", " ")}` : label;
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
