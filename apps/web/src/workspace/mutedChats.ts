import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { useLocalStorage } from "../hooks/useLocalStorage";
import { readThreadShell } from "../state/entities";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import {
  setLocalMute,
  WORKSPACE_MUTED_KEY,
  workspaceTargetKey,
  workspaceTargetKeys,
} from "./workspaceTabPreferences";

const mutedChatsAtom = Atom.make((get) =>
  get(environmentThreadShells.threadShellsAtom).flatMap((thread) =>
    thread.source.muted === true
      ? [workspaceTargetKey({ environmentId: thread.environmentId, threadId: thread.id })]
      : [],
  ),
).pipe(
  Atom.withEquality(
    (left: readonly string[], right: readonly string[]) =>
      left.length === right.length && left.every((key, index) => key === right[index]),
  ),
);

/** The chats that are muted for all devices, and the terminals that are muted here. */
export function useMutedTargets(): readonly string[] {
  const [local] = useLocalStorage(WORKSPACE_MUTED_KEY, [], workspaceTargetKeys);
  return [...useAtomValue(mutedChatsAtom), ...local];
}

export function useSetMuted() {
  const update = useAtomCommand(threadEnvironment.updateMetadata, "mute chat");
  return (ref: ScopedThreadRef, terminalId: string | undefined, muted: boolean) => {
    setLocalMute(workspaceTargetKey(ref, terminalId), muted);
    // A chat without its first message takes the mute along once its computer knows it.
    if (terminalId !== undefined || readThreadShell(ref) === null) return;
    void update({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, muted },
    });
  };
}
