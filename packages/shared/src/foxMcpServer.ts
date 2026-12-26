import type { McpServerConfig } from "@t3tools/contracts/agentTools";

/** Whether an MCP server runs foxdb: `fox mcp`, under any server name. */
export const isFoxMcpServer = ({ transport }: McpServerConfig): boolean =>
  transport.type === "stdio" &&
  /(?:^|[\\/])fox(?:\.exe|\.cmd)?$/i.test(transport.command) &&
  transport.args.includes("mcp");
