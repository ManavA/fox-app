import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";

export interface ClaudeContextFill {
  readonly tools: number;
  readonly instructions: number;
}

type Row = SDKControlGetContextUsageResponse["categories"][number];

const TOOLS = ["system_tools", "mcp_tools"] satisfies ReadonlyArray<Row["id"]>;
const INSTRUCTIONS = [
  "system_prompt",
  "mcp_instructions",
  "custom_agents",
  "memory_files",
  "skills",
] satisfies ReadonlyArray<Row["id"]>;

export function claudeContextFill(
  rows: ReadonlyArray<{
    readonly id?: string | undefined;
    readonly tokens: number;
    readonly kind: string;
  }>,
): ClaudeContextFill | undefined {
  const used = rows.filter((row) => row.kind === "used" && row.id !== undefined);
  // An older CLI names its rows only in English.
  if (used.length === 0) return undefined;
  const sum = (ids: ReadonlyArray<string>) =>
    used.reduce(
      (total, row) => (ids.includes(row.id!) ? total + Math.round(row.tokens) : total),
      0,
    );
  return { tools: sum(TOOLS), instructions: sum(INSTRUCTIONS) };
}
