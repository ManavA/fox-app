import {
  suggestMcpServerName,
  type AgentMcpServer,
  type McpServerConfig,
} from "@t3tools/contracts/agentTools";
import {
  EnvironmentId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { McpStartupFailure } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { isAgentMcpServerInT3, mcpFailureNotice, mcpServerFailures } from "./toolsSettings.ts";

const transport = { type: "http", url: "https://tracker.example/mcp", headers: [] } as const;
const agentServer = (
  name: string,
  serverTransport: AgentMcpServer["transport"] = transport,
): AgentMcpServer => ({
  name,
  transport: serverTransport,
  valuesToEnter: [],
  dropped: [],
  sources: [],
});
const saved: McpServerConfig = { enabled: true, transport };

describe("isAgentMcpServerInT3", () => {
  it("recognizes the numbered name an import picks for a long or reserved name", () => {
    for (const [name, taken] of [
      ["a".repeat(60), new Set(["a".repeat(48)])],
      ["t3-code", new Set(["t3-code-2"])],
    ] as const) {
      const server = agentServer(name);
      const imported = suggestMcpServerName(name, taken);
      expect(isAgentMcpServerInT3(server, { [imported]: saved })).toBe(true);
      expect(
        isAgentMcpServerInT3(server, {
          [imported]: { ...saved, transport: { ...transport, url: "https://other.example/mcp" } },
        }),
      ).toBe(false);
    }
  });

  it("pairs each variable once, ignoring case only in HTTP header names", () => {
    type Variable = { name: string; value: string; sensitive: boolean };
    const http = (headers: ReadonlyArray<Variable>) => ({
      type: "http" as const,
      url: transport.url,
      headers,
    });
    const stdio = (env: ReadonlyArray<Variable>) => ({
      type: "stdio" as const,
      command: "node",
      args: [],
      env,
    });
    const v = (name: string, value: string, sensitive = false) => ({ name, value, sensitive });
    const cases = [
      [
        http([v("Authorization", "", true), v("X-Key", "${KEY}")]),
        http([v("authorization", "", true), v("x-key", "${KEY}")]),
        true,
      ],
      [http([v("X-Key", "${KEY}")]), http([v("x-key", "${OTHER}")]), false],
      [http([v("X", "one"), v("x", "one")]), http([v("x", "one"), v("X", "two")]), false],
      [http([v("X", "", true), v("x", "two")]), http([v("X", "one"), v("x", "two")]), true],
      [stdio([v("API_KEY", "${API_KEY}")]), stdio([v("api_key", "${API_KEY}")]), false],
    ] as const;
    for (const [found, own, expected] of cases) {
      expect(
        isAgentMcpServerInT3(agentServer("s", found), { s: { enabled: true, transport: own } }),
      ).toBe(expected);
    }
  });
});

it("lists startup failures for enabled servers", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const projectId = ProjectId.make("project");
  const startup = (
    name: string,
    definedBy: McpStartupFailure["definedBy"] = "agent",
    project: ProjectId | null = null,
  ): McpStartupFailure => ({
    name,
    definedBy,
    projectId: project,
    canDisable: true,
  });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    disabledAgentMcpServers: ["agent-off"],
    mcpServers: { "server-off": { ...saved, enabled: false }, inherited: saved },
    projectSettingsOverrides: { [projectId]: { mcpServers: { inherited: { enabled: false } } } },
  };
  const failures = mcpServerFailures(settings, [
    {
      enabled: true,
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      mcpStartupFailures: [
        startup("agent-off"),
        startup("server-off", "settings"),
        startup("inherited", "settings", projectId),
        startup("broken"),
        {
          ...startup("sign-in"),
          signIn: {
            threadId: ThreadId.make("thread"),
            providerThreadId: ProviderThreadId.make("provider-thread"),
          },
        },
      ],
    },
  ]);
  expect(failures.map(({ name, provider }) => [name, provider])).toEqual([
    ["broken", "Codex"],
    ["sign-in", "Codex"],
  ]);
  expect(
    mcpFailureNotice([
      {
        environmentId: EnvironmentId.make("machine"),
        label: "Computer",
        failures,
      },
    ]),
  ).toMatchObject({ count: 1, first: { failure: { name: "broken" } } });
  expect(
    mcpFailureNotice([
      {
        environmentId: EnvironmentId.make("machine"),
        label: "Computer",
        failures: failures.filter(({ name }) => name === "sign-in"),
      },
    ]),
  ).toEqual({ count: 0, first: undefined });
});
