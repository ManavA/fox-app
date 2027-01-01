import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Bot, BotAction, BotList } from "@t3tools/contracts/bots";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  composerDraftHasUserContent,
  composerTargetKey,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { movePreparingComposerImagesToThread } from "../chat/preparingComposerImages";
import { toastManager } from "../ui/toast";

export interface BotHost {
  readonly environmentId: EnvironmentId;
  /** Null until the computer has answered once. */
  readonly list: BotList | null;
}

export interface HostedBot {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
}

const botHostsAtom = Atom.make((get): ReadonlyArray<BotHost> =>
  [...get(environmentPresentations.serverConfigsAtom)].flatMap(([environmentId, config]) =>
    config.environment.capabilities.bots === true
      ? [
          {
            environmentId,
            list: AsyncResult.getOrElse(
              get(orchestrationEnvironment.bot.subscribe({ environmentId, input: {} })),
              () => null,
            ),
          },
        ]
      : [],
  ),
).pipe(Atom.withLabel("web-bot-hosts"));

/** Every Bot of every computer, each computer's Commander before its other Bots. */
const botsAtom = Atom.make((get): ReadonlyArray<HostedBot> =>
  get(botHostsAtom)
    .flatMap(({ environmentId, list }) =>
      (list?.bots ?? []).map((bot): HostedBot => ({ environmentId, bot })),
    )
    .toSorted(
      (left, right) =>
        Number(right.bot.kind === "commander") - Number(left.bot.kind === "commander"),
    ),
).pipe(Atom.withLabel("web-bots"));

const botChatKeysAtom = Atom.make(
  (get): ReadonlySet<string> =>
    new Set(get(botsAtom).flatMap((hosted) => botChats(hosted).map(scopedThreadKey))),
).pipe(Atom.withLabel("web-bot-chat-keys"));

/** The computers that can have Bots. */
export const useBotHosts = () => useAtomValue(botHostsAtom);
export const useBots = () => useAtomValue(botsAtom);
/** The chats that stand under a Bot and not in the list of chats. */
export const useBotChatKeys = () => useAtomValue(botChatKeysAtom);

export const hasBots = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(botHostsAtom).some((host) => host.environmentId === environmentId);
export const readCommander = (environmentId: EnvironmentId) =>
  appAtomRegistry
    .get(botsAtom)
    .find((hosted) => hosted.environmentId === environmentId && hosted.bot.kind === "commander");

export const botChats = ({ environmentId, bot }: HostedBot): ReadonlyArray<ScopedThreadRef> =>
  [bot.homeThreadId, ...bot.routines.flatMap(({ threadId }) => threadId ?? [])].map((threadId) =>
    scopeThreadRef(environmentId, threadId),
  );

export function useBotOfChat(environmentId: EnvironmentId, threadId: string | null) {
  return (
    useBots().find(
      (hosted) =>
        hosted.environmentId === environmentId &&
        botChats(hosted).some((chat) => chat.threadId === threadId),
    )?.bot ?? null
  );
}

export const waitsForPerson = (shell: EnvironmentThreadShell) =>
  shell.hasPendingApprovals ||
  shell.hasPendingUserInput ||
  shell.pendingSubagentRequest != null ||
  shell.pendingBackgroundTasks.some((task) => task.needsUserAction);

/** Opens a chat of a Bot and moves what a draft holds there, if nothing is written there yet. */
export function useOpenBotChat() {
  const gt = useGT();
  const router = useRouter();
  return (chat: ScopedThreadRef, from?: DraftId) => {
    const drafts = useComposerDraftStore.getState();
    if (from !== undefined) {
      if (!composerDraftHasUserContent(drafts.getComposerDraft(chat))) {
        drafts.moveComposerContent(from, chat);
        movePreparingComposerImagesToThread(composerTargetKey(from), chat);
      } else if (composerDraftHasUserContent(drafts.getComposerDraft(from))) {
        toastManager.add({
          type: "info",
          title: gt`The Bot's chat holds a message that you have not sent. What you wrote now stays in your new chat.`,
        });
      }
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(chat),
    });
  };
}

/** Sends what the person decided, one at a time, and keeps why it did not work. */
export function useBotAction(environmentId: EnvironmentId) {
  const m = useMessages();
  const act = useAtomCommand(orchestrationEnvironment.bot.act, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (input: BotAction): Promise<{ readonly bot: Bot | null } | null> => {
    setBusy(true);
    setError(null);
    const result = await act({ environmentId, input });
    setBusy(false);
    if (result._tag === "Success") return { bot: result.value };
    setError(formatEnvironmentQueryError(result.cause, m));
    return null;
  };
  return { busy, error, run };
}
