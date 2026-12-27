import { assert, it } from "@effect/vitest";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";

import { gatewayStillAllows } from "./mcpGatewayPolicy.ts";
import type { StdioServer } from "./StdioMcp.ts";

const settingsWith = (url: string, authorization: string) => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    [McpServerName.make("notes")]: {
      enabled: true,
      transport: {
        type: "http" as const,
        url,
        headers: [{ name: "Authorization", value: authorization, sensitive: true }],
      },
    },
  },
});

const routed = {
  name: McpServerName.make("notes"),
  transport: {
    type: "http" as const,
    url: "https://notes.example/mcp",
    headers: [{ name: "Authorization", value: "Bearer abc123", sensitive: true }],
  },
};

it("allows a route whose config is the configured one with its references expanded", () => {
  const thread = { projectId: null };
  // Sessions route the expanded config; settings keep the references.
  assert.isTrue(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Bearer ${TOKEN}"), thread, routed),
  );
  assert.isTrue(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer abc123"), thread, routed),
  );
  // A changed literal ends the route, as before.
  assert.isFalse(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer other"), thread, routed),
  );
  assert.isFalse(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Token ${TOKEN}"), thread, routed),
  );
});

it("allows Fox's own fox-db only while the switch is on and no listed server replaces it", () => {
  const command = {
    name: "foxdb",
    transport: { type: "stdio" as const, command: "/app/fox", args: ["mcp"], env: [] },
  };
  const allows = (settings: Partial<ServerSettings>, server: StdioServer) =>
    gatewayStillAllows({ ...DEFAULT_SERVER_SETTINGS, ...settings }, { projectId: null }, server);
  const own = { ...command, fromFox: true };
  assert.isTrue(allows({}, own));
  assert.isFalse(allows({}, command));
  assert.isFalse(allows({ foxdbForAgents: false }, own));
  assert.isFalse(allows({ disabledAgentMcpServers: ["foxdb"] }, own));
  assert.isFalse(
    allows({ mcpServers: { foxdb: { enabled: false, transport: command.transport } } }, own),
  );
});
