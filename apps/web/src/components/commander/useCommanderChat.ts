import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useThreadActions } from "../../hooks/useThreadActions";
import { readThreadShells, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";

/** A name, so it is the same in every language, and the chat is found by it. */
export const COMMANDER = "Commander";

/** The computer whose Commander opens, or null where plans cannot be made. */
export function useCommanderEnvironment(wanted: EnvironmentId | null) {
  const { scratchEnvironmentId } = useScratchProject();
  const environmentId = scratchEnvironmentId(wanted);
  const supported = useServerConfigs().get(environmentId!)?.environment.capabilities.plans === true;
  const canAct = useAtomValue(orchestrationEnvironment.plan.act.permissionAtom(environmentId));
  return supported && canAct ? environmentId : null;
}

/** Opens the Commander chat of a computer, or a draft of it when there is none yet. */
export function useOpenCommander() {
  const gt = useGT();
  const router = useRouter();
  const { openScratchProject } = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  const rename = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const { pinThread } = useThreadActions();
  return async (environmentId: EnvironmentId) => {
    const known = readThreadShells().find(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.title === COMMANDER &&
        shell.pinnedAt != null &&
        shell.archivedAt == null,
    );
    if (known !== undefined) {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, known.id)),
      });
      return;
    }
    const project = await openScratchProject(environmentId, gt`Could not open Commander`);
    if (project === null) return;
    const prompt = gt`You are my Commander. Use the fox-dev commander skill, or read \`fox-app plan --help\`. Write a plan for this and show it to me: `;
    const draft = await handleNewThread(scopeProjectRef(environmentId, project.id), { prompt });
    if (draft === null) return;
    // A draft that held the person's own words stays an ordinary chat.
    const written = useComposerDraftStore.getState().getComposerDraft(draft.draftId)?.prompt;
    if (written !== prompt) return;
    let stop = () => {};
    const nameOnceSent = () => {
      const sent = readThreadShells().some(
        (shell) => shell.environmentId === environmentId && shell.id === draft.threadId,
      );
      if (!sent) return;
      stop();
      void rename({ environmentId, input: { threadId: draft.threadId, title: COMMANDER } });
      void pinThread(scopeThreadRef(environmentId, draft.threadId));
    };
    stop = appAtomRegistry.subscribe(environmentThreadShells.threadShellsAtom, nameOnceSent);
  };
}
