import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isFoxMcpServer } from "@t3tools/shared/foxMcpServer";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

/** Who gives agents fox-db by Fox's settings alone: Fox itself, a server in its list, or nobody. */
export const foxdbFromSettings = (
  settings: ServerSettings,
  projectId: ProjectId | null,
): "fox" | "settings" | "off" => {
  const listed = Object.entries(
    resolveProjectSettings(settings, projectId).settings.mcpServers,
  ).find(([name, server]) => name === "foxdb" || isFoxMcpServer(server))?.[1];
  if (listed) return listed.enabled ? "settings" : "off";
  return settings.foxdbForAgents && !settings.disabledAgentMcpServers.includes("foxdb")
    ? "fox"
    : "off";
};
