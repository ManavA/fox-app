import {
  type AgentToolsList,
  type AgentToolsMcpServer,
  type AgentToolsSkill,
  mcpServerTransportSummary,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ResolvedMcpServer,
  type ServerProvider,
  type ServerSettings,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { applyThreadToolOverrides, isSkillDisabled } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Foxdb from "../project/Foxdb.ts";

import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";

export const withFoxdbMcpDefault = Effect.fn("AgentTools.withFoxdbMcpDefault")(function* (
  settings: ServerSettings,
  driver: ProviderDriverKind | undefined,
) {
  if (
    (driver !== "claudeAgent" && driver !== "codex") ||
    Object.hasOwn(settings.mcpServers, "foxdb")
  ) {
    return settings;
  }

  const executable = yield* Foxdb.findExecutable("fox");
  if (executable === undefined) return settings;

  const path = yield* Path.Path;
  const cwd = yield* HostProcess.WorkingDirectory;
  const environment = yield* HostProcess.Environment;
  const home = environment.FOXDB_HOME ?? path.join(yield* HostProcess.HomeDirectory, ".foxdb");
  return {
    ...settings,
    mcpServers: {
      ...settings.mcpServers,
      foxdb: {
        enabled: true,
        transport: {
          type: "stdio" as const,
          command: path.resolve(cwd, executable),
          args: ["mcp"],
          env: [{ name: "FOXDB_HOME", value: path.resolve(cwd, home), sensitive: false }],
        },
      },
    },
  };
});

/**
 * A thread's tools from secret-materialized settings: project overrides, then
 * the thread's own, disabled servers dropped. The fingerprint covers the full
 * config (a rotated secret counts) and is only compared, never sent.
 */
export function resolveAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
  foxdbDefaultAdded = false,
): McpProviderSessionTools {
  const effective = applyThreadToolOverrides(
    resolveProjectSettings(settings, projectId).settings,
    threadOverrides,
  );
  const servers: ResolvedMcpServer[] = Object.entries(effective.mcpServers)
    .filter(([, server]) => server.enabled)
    .map(([name, server]) => ({ name, transport: server.transport }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const projectFoxdb =
    projectId === null
      ? undefined
      : settings.projectSettingsOverrides[projectId]?.mcpServers?.foxdb;
  const foxdbSwitch =
    threadOverrides?.mcpServers?.foxdb ??
    projectFoxdb?.enabled ??
    effective.mcpServers.foxdb?.enabled;
  const foxdbRegistration =
    foxdbSwitch === false
      ? "disabled"
      : effective.mcpServers.foxdb === undefined
        ? undefined
        : foxdbDefaultAdded &&
            projectFoxdb === undefined &&
            threadOverrides?.mcpServers?.foxdb === undefined
          ? "default"
          : "enabled";
  return agentTools(servers, effective.disabledSkills, foxdbRegistration);
}

export function agentTools(
  servers: ReadonlyArray<ResolvedMcpServer>,
  skills: ReadonlyArray<string>,
  foxdbRegistration?: McpProviderSessionTools["foxdbRegistration"],
): McpProviderSessionTools {
  const disabledSkills = [...new Set(skills)].toSorted();
  const fingerprint =
    servers.length === 0 && disabledSkills.length === 0 && foxdbRegistration === undefined
      ? ""
      : JSON.stringify({ servers, disabledSkills, foxdbRegistration });
  return {
    servers,
    disabledSkills,
    ...(foxdbRegistration === undefined ? {} : { foxdbRegistration }),
    fingerprint,
  };
}

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

/**
 * What a thread's sessions get, for a client to show. Skills come from the
 * providers' own scans; one a provider's config already turns off is left out,
 * since T3 can only add "off" rules.
 */
export function listAgentTools(input: {
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly overrides: ThreadToolOverrides | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The folder the thread's agents work in; its scanned skills replace the machine's, as in the composer. */
  readonly cwd?: string | undefined;
}): AgentToolsList {
  const project = resolveProjectSettings(input.settings, input.projectId).settings;
  const effective = applyThreadToolOverrides(project, input.overrides);
  const projectEntries =
    input.projectId === null
      ? undefined
      : input.settings.projectSettingsOverrides[input.projectId]?.mcpServers;
  const mcpServers = Object.entries(project.mcpServers)
    .map(([name, server]): AgentToolsMcpServer => {
      const own = projectEntries !== undefined && Object.hasOwn(projectEntries, name);
      return {
        name,
        summary: mcpServerTransportSummary(server.transport),
        definedBy: own && projectEntries[name]!.transport !== undefined ? "project" : "settings",
        settingsEnabled: server.enabled,
        enabled: effective.mcpServers[name]!.enabled,
      };
    })
    .toSorted(byName);
  const skills = new Map<
    string,
    { name: string; description?: string; providers: ProviderInstanceId[] }
  >();
  for (const provider of input.providers) {
    const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === input.cwd);
    for (const skill of workspace?.skills ?? provider.skills) {
      if (!skill.enabled) continue;
      const key = skill.name.toLowerCase();
      const entry = skills.get(key) ?? {
        name: skill.name,
        ...(skill.description === undefined ? {} : { description: skill.description }),
        providers: [],
      };
      if (!entry.providers.includes(provider.instanceId)) entry.providers.push(provider.instanceId);
      skills.set(key, entry);
    }
  }
  return {
    mcpServers,
    skills: [...skills.values()]
      .map((skill): AgentToolsSkill => ({
        ...skill,
        settingsEnabled: !isSkillDisabled(project.disabledSkills, skill.name),
        enabled: !isSkillDisabled(effective.disabledSkills, skill.name),
      }))
      .toSorted(byName),
  };
}
