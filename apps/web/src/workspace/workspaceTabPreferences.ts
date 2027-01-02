import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mutedWith, type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";

export const WORKSPACE_MUTED_KEY = "fox:workspace-muted-tabs";
export const WORKSPACE_UNREAD_KEY = "fox:workspace-unread-tabs";
export const workspaceTargetKeys = Schema.Array(Schema.String);

export function workspaceTargetKey(ref: ScopedThreadRef, terminalId?: string): string {
  return JSON.stringify([scopedThreadKey(ref), terminalId ?? null]);
}

type MutableThreadOf = (
  id: ThreadId,
) => Pick<OrchestrationV2ThreadShell, "lineage" | "delegatedFrom" | "muted"> | undefined;

/** Hands a chat's mute that only this browser knows to its computer, which quiets all devices. */
export function shareLocalMutes(
  environmentId: EnvironmentId,
  threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "muted">>,
  mute: (threadId: ThreadId) => void,
): void {
  const local = readLocalStorageValue(WORKSPACE_MUTED_KEY, [], workspaceTargetKeys);
  if (local.length === 0) return;
  const known = new Map(
    threads.map((thread) => [workspaceTargetKey({ environmentId, threadId: thread.id }), thread]),
  );
  for (const key of local) {
    const thread = known.get(key);
    if (thread === undefined) continue;
    if (thread.muted === true) setLocalMute(key, false);
    else mute(thread.id);
  }
}

export function setLocalMute(key: string, muted: boolean): void {
  writeLocalStorageValue(
    WORKSPACE_MUTED_KEY,
    (keys) => [...keys.filter((entry) => entry !== key), ...(muted ? [key] : [])],
    [],
    workspaceTargetKeys,
  );
}

export function isWorkspaceTargetMuted(
  muted: readonly string[],
  ref: ScopedThreadRef,
  terminalId?: string,
  threadOf?: MutableThreadOf,
): boolean {
  if (terminalId !== undefined && muted.includes(workspaceTargetKey(ref, terminalId))) return true;
  const seen = new Set<ThreadId>();
  let threadId: ThreadId | null | undefined = ref.threadId;
  while (threadId != null && !seen.has(threadId)) {
    if (muted.includes(workspaceTargetKey({ ...ref, threadId }))) return true;
    seen.add(threadId);
    const thread: ReturnType<MutableThreadOf> = threadOf?.(threadId);
    if (thread?.muted === true) return true;
    threadId = thread && mutedWith(thread);
  }
  return false;
}

export function workspaceNotificationsMuted(
  ref: ScopedThreadRef,
  terminalId?: string,
  threadOf?: MutableThreadOf,
): boolean {
  return isWorkspaceTargetMuted(
    readLocalStorageValue(WORKSPACE_MUTED_KEY, [], workspaceTargetKeys),
    ref,
    terminalId,
    threadOf,
  );
}

export function clearWorkspaceThreadPreferences(ref: ScopedThreadRef): void {
  const prefix = JSON.stringify([scopedThreadKey(ref)]).slice(0, -1) + ",";
  for (const key of [WORKSPACE_MUTED_KEY, WORKSPACE_UNREAD_KEY]) {
    const current = readLocalStorageValue(key, [], workspaceTargetKeys);
    if (current.some((entry) => entry.startsWith(prefix))) {
      writeLocalStorageValue(
        key,
        (entries) => entries.filter((entry) => !entry.startsWith(prefix)),
        [],
        workspaceTargetKeys,
      );
    }
  }
}
