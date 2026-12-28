import type { ToolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import { msg } from "gt-react";

export function terminalWorkVerb(type: string | undefined, action: ToolGroupAction, name: string) {
  if (type === "command_execution") return msg("Bash");
  if (type === "file_change") return msg("Update");
  if (action === "read") return msg({ context: "verb, terminal tool reading a file" })`Read`;
  if (
    type === "file_search" ||
    action === "search" ||
    action === "code-search" ||
    action === "file-search"
  ) {
    return msg({ context: "verb, terminal tool searching" })`Search`;
  }
  if (type === "web_search") return msg("Search");
  if (/^(?:web[_ ]?)?fetch$/iu.test(name)) return msg("Fetch");
  return name.replace(/^mcp__.+?__/u, "").replaceAll("_", " ");
}

export function terminalOutputPreview(text: string) {
  const lines = text.trimEnd().split("\n");
  return { head: lines.slice(0, 3).join("\n"), hidden: Math.max(0, lines.length - 3) };
}

export function terminalChoiceIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowDown") return (current + 1) % count;
  if (key === "ArrowUp") return current <= 0 ? count - 1 : current - 1;
  const index = /^[1-9]$/u.test(key) ? Number(key) - 1 : -1;
  return index >= 0 && index < count ? index : null;
}
