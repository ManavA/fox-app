import type { AgentMcpServer } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";

import { readClaudeNativeFox, readCodexNativeFox } from "./nativeFox.ts";

export const diagnoseFoxProviders = Effect.fn("Foxdb.diagnoseProviders")(function* ({
  settings,
  projectId,
  thread,
  cwd,
  hasFox,
  agentServers,
}: {
  settings: ServerSettings;
  projectId: ProjectId;
  thread: OrchestrationV2ThreadShell | null;
  cwd: string;
  hasFox: boolean;
  agentServers: ReadonlyArray<AgentMcpServer>;
}) {
  const activeInstance =
    thread === null ? undefined : settings.providerInstances[thread.modelSelection.instanceId];
  const claude =
    activeInstance?.driver === "claudeAgent"
      ? activeInstance
      : settings.providerInstances[ProviderInstanceId.make("claudeAgent")];
  const codex =
    activeInstance?.driver === "codex"
      ? activeInstance
      : settings.providerInstances[ProviderInstanceId.make("codex")];
  const { claudeNative, codexNative } = yield* Effect.all(
    {
      claudeNative: readClaudeNativeFox({ instance: claude, cwd, agentServers }),
      codexNative: readCodexNativeFox({ instance: codex, cwd, agentServers }),
    },
    { concurrency: "unbounded" },
  );
  const configured = resolveProjectSettings(settings, projectId).settings.mcpServers.foxdb;
  const projectOverride =
    thread?.toolOverrides?.mcpServers?.foxdb ??
    settings.projectSettingsOverrides[projectId]?.mcpServers?.foxdb?.enabled;
  const mcpState = (native: { foxdb: boolean; foxdbDisabled: boolean }) => {
    const appSwitch = projectOverride ?? configured?.enabled;
    const agentSwitchedOff = native.foxdbDisabled || isAgentMcpServerOff(settings, "foxdb");
    const agentLoadsFoxdb = native.foxdb && !agentSwitchedOff;
    if (configured && appSwitch) {
      return agentLoadsFoxdb ? ("duplicate" as const) : ("configured" as const);
    }
    // The app's switch does not reach the agent's own copy.
    if (agentLoadsFoxdb) return "configured" as const;
    if (appSwitch === false || agentSwitchedOff || !settings.foxdbForAgents) {
      return "disabled" as const;
    }
    return hasFox ? ("automatic" as const) : ("unavailable" as const);
  };
  return {
    claudeMcp: mcpState(claudeNative),
    codexMcp: mcpState(codexNative),
    foxDev: claudeNative.foxDevDisabled
      ? ("disabled" as const)
      : claudeNative.foxDev
        ? ("installed" as const)
        : settings.claudeFoxDevEnabled
          ? ("enabled" as const)
          : ("disabled" as const),
    codexFoxDev: codexNative.foxDevDisabled
      ? ("disabled" as const)
      : codexNative.foxDev
        ? ("installed" as const)
        : ("missing" as const),
  };
});
