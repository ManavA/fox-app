import type { AgentMcpServer } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClaudeSettings, CodexSettings, type ServerSettings } from "@t3tools/contracts/settings";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import { parseCliArgs } from "@t3tools/shared/cliArgs";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveClaudeHomePath } from "./Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "./Drivers/CodexHomeLayout.ts";
import { claudeAccountConfigPath } from "./claudeResetCredits.ts";
import { readClaudeFoxConfiguration } from "./claudeFoxConfiguration.ts";
import { readCodexFoxConfiguration } from "./codexFoxConfiguration.ts";

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);
const decodeCodexSettings = Schema.decodeEffect(CodexSettings);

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
  const hostEnvironment = yield* HostProcess.Environment;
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
  const claudeSettings = yield* decodeClaudeSettings(claude?.config ?? {});
  const codexSettings = yield* decodeCodexSettings(codex?.config ?? {});
  const claudeEnv = yield* mergeProviderInstanceEnvironment(claude?.environment, hostEnvironment);
  const codexEnv = yield* mergeProviderInstanceEnvironment(codex?.environment, hostEnvironment);
  const claudeHome =
    claudeSettings.homePath.trim() || claudeEnv.CLAUDE_CONFIG_DIR?.trim()
      ? yield* resolveClaudeHomePath(claudeSettings, claudeEnv)
      : undefined;
  const codexHome = yield* resolveCodexHomeLayout(
    !codexSettings.homePath && codexEnv.CODEX_HOME?.trim()
      ? { ...codexSettings, homePath: codexEnv.CODEX_HOME }
      : codexSettings,
  );
  const flags = parseCliArgs(codexSettings.launchArgs);
  const shortProfileIndex = flags.positionals.indexOf("-p");
  const profile =
    flags.flags.profile ??
    (shortProfileIndex >= 0 ? flags.positionals[shortProfileIndex + 1] : undefined);
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  // The list shows home as ~.
  const shown = (file: string) =>
    file === home || file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
  const foxSources = (file: string) =>
    agentServers
      .filter(({ name }) => name === "foxdb")
      .flatMap(({ sources }) => sources)
      .filter(
        (source) =>
          source.file === shown(file) &&
          (source.project === undefined || source.project === shown(cwd)),
      );
  const claudeSources = foxSources(yield* claudeAccountConfigPath(claudeHome));
  const codexSources = foxSources(path.join(codexHome.sharedHomePath, "config.toml"));
  const { claudeNative, codexNative } = yield* Effect.all(
    {
      claudeNative: readClaudeFoxConfiguration({
        configDir: claudeHome,
        cwd,
        listed: claudeSources.length > 0,
      }),
      codexNative: readCodexFoxConfiguration({
        homeDirectory: codexHome.sharedHomePath,
        listed: codexSources[0] && codexSources[0].disabled !== true,
        ...(profile === undefined ? {} : { profile }),
      }),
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
    if (appSwitch === false || agentSwitchedOff) return "disabled" as const;
    return hasFox ? ("unconfigured" as const) : ("unavailable" as const);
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
