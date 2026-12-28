import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  DEFAULT_TERMINAL_ID,
  NATIVE_TERMINAL_AGENTS,
  nativeTerminalId,
  NativeTerminalAgent,
} from "@t3tools/contracts/terminal";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useComposerDraftStore } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { focusTerminalOnNavigation } from "../lib/terminalFocus";
import { newDraftId, newThreadId, randomUUID } from "../lib/utils";
import { useProject } from "../state/entities";
import { environmentServerConfigsAtom } from "../state/server";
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
  const createWorktree = useAtomCommand(vcsEnvironment.createWorktree, "create terminal worktree");
  const project = useProject(projectRef);
  const environmentId = projectRef?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const installed = useAtomValue(environmentServerConfigsAtom, (configs) =>
    environmentId === null
      ? undefined
      : configs.get(environmentId)?.environment.capabilities.nativeTerminalAgents,
  );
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
  const choices: Array<{ kind: LaunchKind; title: string }> = [{ kind: "chat", title: gt`Chat` }];
  if (canOperate) {
    choices.push({ kind: "terminal", title: gt`Terminal` });
    for (const agent of installed ?? []) {
      choices.push({ kind: agent, title: NATIVE_TERMINAL_AGENTS[agent].label });
    }
  }
  choices.sort((a, b) => Number(b.kind === last) - Number(a.kind === last));

  const modelSelectionFor = (agent: NativeTerminalAgent) => {
    if (!project) return undefined;
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(project.environmentId);
    const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
    const configured = resolveProjectSettings(settings, project.id, project).settings
      .defaultModelSelection;
    const providers = config?.providers ?? [];
    const candidates = providers.filter(
      (provider) =>
        provider.enabled &&
        (agent === "deepseek"
          ? provider.driver === "acpRegistry" && provider.vendor === "dsh"
          : provider.driver === (agent === "claude" ? "claudeAgent" : agent)),
    );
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
  const deepSeekChat =
    installed !== undefined && !installed.includes("deepseek")
      ? modelSelectionFor("deepseek")
      : undefined;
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
    const selection = kind === "terminal" ? undefined : modelSelectionFor(kind);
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
        ),
      );
    useRightPanelStore.getState().openTerminal(thread, terminalId);
    setLast(kind);
    focusTerminalOnNavigation(thread, terminalId);
    await navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  return {
    choices,
    launch,
    modelSelectionFor,
    openChat,
    deepSeekChat,
    hasWorktree: canOperate && branch !== null,
  };
}
