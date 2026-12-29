import { nativeTerminalInstance } from "@t3tools/shared/nativeTerminalInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_VARIANT_CHOICE_ID, getProviderOptionCurrentValue } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { AuthProvidersManageScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  DEFAULT_TERMINAL_ID,
  NATIVE_TERMINAL_AGENTS,
  nativeTerminalId,
  NativeTerminalAgent,
} from "@t3tools/contracts/terminal";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { flushComposerDrafts, useComposerDraftStore } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { focusTerminalOnNavigation } from "../lib/terminalFocus";
import { newDraftId, newThreadId, randomUUID } from "../lib/utils";
import { useProject } from "../state/entities";
import { environmentServerConfigsAtom, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../state/vcs";
import { useRightPanelStore } from "../rightPanelStore";
import { workspaceLayoutStore } from "../workspaceLayoutStore";
import { openWorkspaceTerminalTab } from "./workspaceLayout";

const LaunchKind = Schema.Union([Schema.Literals(["chat", "terminal"]), NativeTerminalAgent]);
type LaunchKind = typeof LaunchKind.Type;

export function useWorkspaceTabLaunch(projectRef: ScopedProjectRef | null) {
  const gt = useGT();
  const navigate = useNavigate();
  const newChat = useNewThreadHandler();
  const openTerminal = useAtomCommand(terminalEnvironment.open, "terminal open");
  const saveDsh = useAtomCommand(serverEnvironment.saveDsh, "add DeepSeek");
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, "refresh DeepSeek");
  const createWorktree = useAtomCommand(vcsEnvironment.createWorktree, "create terminal worktree");
  const project = useProject(projectRef);
  const environmentId = projectRef?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const config = useAtomValue(environmentServerConfigsAtom, (configs) =>
    environmentId === null ? undefined : configs.get(environmentId),
  );
  const capabilities = config?.environment.capabilities;
  const installed = capabilities?.nativeTerminalAgents;
  const branch = useAtomValue(
    project === null || !canOperate
      ? NO_CHAT_GIT_STATUS_ATOM
      : chatGitStatusAtom(
          vcsEnvironment.status({
            environmentId: project.environmentId,
            input: { cwd: project.workspaceRoot },
          }),
        ),
    (status) => status?.refName ?? null,
  );
  const [last, setLast] = useLocalStorage("t3code:last-workspace-tab-kind", "chat", LaunchKind);
  const providers = config?.providers ?? [];
  const matchesAgent = (provider: (typeof providers)[number], agent: NativeTerminalAgent) =>
    agent === "deepseek"
      ? provider.driver === "acpRegistry" && provider.vendor === "dsh"
      : provider.driver === (agent === "claude" ? "claudeAgent" : agent);
  const modelSelectionFor = (agent: NativeTerminalAgent, native = true) => {
    if (!project) return undefined;
    const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
    const configured = resolveProjectSettings(settings, project.id, project).settings
      .defaultModelSelection;
    const candidates = providers.filter((provider) => {
      if (!provider.enabled || !matchesAgent(provider, agent)) return false;
      if (!native) return provider.installed;
      if (agent === "claude" && provider.vendor !== undefined) return false;
      const target = nativeTerminalInstance(
        agent,
        settings.providerInstances[provider.instanceId] ?? { driver: provider.driver },
      );
      return (
        target !== null &&
        (provider.installed ||
          (installed?.includes(agent) &&
            (!target.command ||
              NATIVE_TERMINAL_AGENTS[agent].commands.some(
                (command) => command === target.command,
              ))))
      );
    });
    if (
      configured &&
      candidates.some((provider) => provider.instanceId === configured.instanceId)
    ) {
      return configured;
    }
    const sticky = useComposerDraftStore.getState().stickyModelSelectionByProvider;
    for (const provider of candidates) {
      const selection = sticky[provider.instanceId];
      if (selection) return selection;
    }
    const provider = candidates[0];
    if (!provider) return undefined;
    const model = getDefaultProviderInstanceModel(providers, provider.instanceId);
    return model ? { instanceId: provider.instanceId, model } : undefined;
  };
  const openChat = (modelSelection?: ModelSelection) =>
    projectRef === null
      ? undefined
      : newChat(projectRef, modelSelection === undefined ? undefined : { modelSelection });
  const deepSeekSelection = modelSelectionFor("deepseek", false);
  const deepSeekChat =
    installed !== undefined &&
    !installed.includes("deepseek") &&
    (deepSeekSelection !== undefined ||
      (capabilities?.dshInstalled === true && canManageProviders));
  const openDeepSeekChat = async () => {
    if (deepSeekSelection !== undefined) {
      await openChat(deepSeekSelection);
    } else if (environmentId !== null && project !== null) {
      const result = await saveDsh({ environmentId, input: { installedOnly: true } });
      if (result._tag === "Failure") return;
      const { instanceId } = result.value;
      const refreshed = await refreshProviders({
        environmentId,
        input: { instanceId, cwd: project.workspaceRoot },
      });
      if (refreshed._tag === "Success") {
        await openChat({
          instanceId,
          model:
            getDefaultProviderInstanceModel(refreshed.value.providers, instanceId) ?? "default",
        });
      }
    }
  };
  const terminalSelectionFor = (agent: NativeTerminalAgent) => {
    const selection = modelSelectionFor(agent);
    if (selection === undefined || environmentId === null) return selection;
    const provider = providers.find(({ instanceId }) => instanceId === selection.instanceId);
    const descriptors =
      provider?.models.find(({ slug }) => slug === selection.model)?.capabilities
        ?.optionDescriptors ?? [];
    const defaults = descriptors.flatMap((descriptor) => {
      if (selection.options?.some(({ id }) => id === descriptor.id)) return [];
      const value = getProviderOptionCurrentValue(descriptor, selection);
      return value === undefined || value === DEFAULT_VARIANT_CHOICE_ID
        ? []
        : [{ id: descriptor.id, value }];
    });
    return defaults.length === 0
      ? selection
      : { ...selection, options: [...(selection.options ?? []), ...defaults] };
  };
  const choices: Array<{ kind: LaunchKind; title: string }> = [{ kind: "chat", title: gt`Chat` }];
  const terminalSelections = new Map<NativeTerminalAgent, ModelSelection>();
  if (canOperate) {
    choices.push({ kind: "terminal", title: gt`Terminal` });
    for (const agent of NativeTerminalAgent.literals) {
      const selection = terminalSelectionFor(agent);
      const provider = providers.find(({ instanceId }) => instanceId === selection?.instanceId);
      if (selection && provider) {
        terminalSelections.set(agent, selection);
        choices.push({
          kind: agent,
          title: provider.displayName ?? NATIVE_TERMINAL_AGENTS[agent].label,
        });
      } else if (
        installed?.includes(agent) &&
        !providers.some((candidate) => matchesAgent(candidate, agent))
      ) {
        choices.push({ kind: agent, title: NATIVE_TERMINAL_AGENTS[agent].label });
      }
    }
  }
  choices.sort((a, b) => Number(b.kind === last) - Number(a.kind === last));

  const launch = async (kind: LaunchKind, inWorktree = false) => {
    if (projectRef === null || project === null) return;
    if (kind === "chat") {
      await newChat(projectRef);
      setLast(kind);
      return;
    }
    if (!choices.some((choice) => choice.kind === kind)) return;
    const thread = { environmentId: project.environmentId, threadId: newThreadId() };
    const draftId = newDraftId();
    const terminalId =
      kind === "terminal" ? DEFAULT_TERMINAL_ID : nativeTerminalId(kind, randomUUID());
    let worktreePath: string | null = null;
    let worktreeBranch: string | null = null;
    if (inWorktree) {
      if (branch === null) return;
      const result = await createWorktree({
        environmentId: thread.environmentId,
        input: {
          cwd: project.workspaceRoot,
          path: null,
          refName: branch,
          newRefName: `terminal/${thread.threadId}`,
        },
      });
      if (result._tag === "Failure") return;
      worktreePath = result.value.worktree.path;
      worktreeBranch = result.value.worktree.refName;
    }
    const selection = kind === "terminal" ? undefined : terminalSelections.get(kind);
    const opened = await openTerminal({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.threadId,
        terminalId,
        cwd: worktreePath ?? project.workspaceRoot,
        worktreePath,
        ...(kind === "terminal" ? {} : { nativeAgentAction: "start" as const }),
        ...(selection === undefined ? {} : { nativeModelSelection: selection }),
      },
    });
    if (opened._tag === "Failure" && kind === "terminal" && worktreePath === null) return;
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(`terminal:${draftId}`, projectRef, draftId, {
        threadId: thread.threadId,
        branch: worktreeBranch,
        worktreePath,
        envMode: inWorktree ? "worktree" : "local",
        workspaceExplicit: true,
      });
    if (opened._tag === "Failure" && kind === "terminal") {
      await navigate({ to: "/draft/$draftId", params: { draftId } });
      return;
    }
    // The tab is saved last: saving it writes all of them to disk, and it needs the other two.
    flushComposerDrafts();
    useRightPanelStore.getState().openTerminal(thread, terminalId);
    workspaceLayoutStore
      .getState()
      .updateLayout((layout) =>
        openWorkspaceTerminalTab(
          layout,
          projectRef,
          thread,
          terminalId,
          draftId,
          opened._tag === "Failure",
          opened._tag === "Failure" ? selection : undefined,
        ),
      );
    setLast(kind);
    focusTerminalOnNavigation(thread, terminalId);
    await navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  return {
    choices,
    launch,
    openChat,
    deepSeekChat,
    openDeepSeekChat,
    hasWorktree: canOperate && branch !== null,
  };
}
