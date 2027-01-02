import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useThreadActions } from "../../hooks/useThreadActions";
import { readThreadShells, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasBots, readCommander } from "../bots/useBots";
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

export const COMMANDER_PROMPT = msg(
  "You are my Commander. Start the work I ask for at once with t3_commander_plan start. Save a draft only when I ask for a plan first. If that tool is unavailable, see `fox-app plan start --help`. Projects, branches, agents and models come with the tool. Name each step in a few words. My request: ",
);
const DRAFT_COMMANDER_PROMPT = msg(
  "You are my Commander. Use t3_project_list to find the projects and t3_commander_plan to get help, list or show plans, and save a new draft. If the plan tool is unavailable, use `fox-app plan draft --help` for the format. Choose the source branch, agent, model and project checks. Save an inactive draft and show me its card. Only I can Try once or turn it on. Write a plan for this request: ",
);
const OLD_COMMANDER_PROMPT = msg(
  "You are my Commander. Use the fox-dev commander skill, or read `fox-app plan --help`. Write a plan for this and show it to me: ",
);

/** The chat of the Commander. A computer without Bots knows it by its name and pin. */
const commanderOf = (environmentId: EnvironmentId) =>
  hasBots(environmentId)
    ? readCommander(environmentId)?.bot.homeThreadId
    : readThreadShells().find(
        (shell) =>
          shell.environmentId === environmentId &&
          shell.title === COMMANDER &&
          shell.pinnedAt != null &&
          shell.archivedAt == null,
      )?.id;

/** Makes the Commander of a new chat when what was sent is the Commander's request, and no other. */
export function useNameCommander() {
  const m = useMessages();
  const rename = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const act = useAtomCommand(orchestrationEnvironment.bot.act, { reportFailure: false });
  const { pinThread } = useThreadActions();
  const isCommanderRequest = (sent: string) =>
    sent.startsWith(m(COMMANDER_PROMPT).trim()) ||
    sent.startsWith(COMMANDER_PROMPT.trim()) ||
    sent.startsWith(m(DRAFT_COMMANDER_PROMPT).trim()) ||
    sent.startsWith(DRAFT_COMMANDER_PROMPT.trim()) ||
    sent.startsWith(m(OLD_COMMANDER_PROMPT).trim());
  const shouldRegisterCommander = (environmentId: EnvironmentId, sent: string) =>
    isCommanderRequest(sent) && hasBots(environmentId) && commanderOf(environmentId) === undefined;
  const nameCommander = (thread: ScopedThreadRef, sent: string) => {
    if (!isCommanderRequest(sent)) return;
    if (commanderOf(thread.environmentId) !== undefined) return;
    if (hasBots(thread.environmentId)) {
      void act({
        environmentId: thread.environmentId,
        input: { action: "make-commander", threadId: thread.threadId },
      });
      return;
    }
    void rename({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, title: COMMANDER },
    });
    void pinThread(thread);
  };
  return { nameCommander, shouldRegisterCommander };
}

/** Opens the Commander chat of a computer, or a draft of it when there is none yet. */
export function useOpenCommander() {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const { openScratchProject } = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  return async (environmentId: EnvironmentId) => {
    const known = commanderOf(environmentId);
    if (known !== undefined) {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, known)),
      });
      return;
    }
    const project = await openScratchProject(environmentId, gt`Could not open Commander`);
    if (project === null) return;
    await handleNewThread(scopeProjectRef(environmentId, project.id), {
      prompt: m(COMMANDER_PROMPT),
    });
  };
}
