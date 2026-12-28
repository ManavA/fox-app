import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";

export const WORKSPACE_MUTED_KEY = "fox:workspace-muted-tabs";
export const WORKSPACE_UNREAD_KEY = "fox:workspace-unread-tabs";
export const workspaceTargetKeys = Schema.Array(Schema.String);

export function workspaceTargetKey(ref: ScopedThreadRef, terminalId?: string): string {
  return JSON.stringify([scopedThreadKey(ref), terminalId ?? null]);
}

export function isWorkspaceTargetMuted(
  muted: readonly string[],
  ref: ScopedThreadRef,
  terminalId?: string,
  parentOf?: (id: ThreadId) => ThreadId | null | undefined,
): boolean {
  if (terminalId !== undefined && muted.includes(workspaceTargetKey(ref, terminalId))) return true;
  const seen = new Set<ThreadId>();
  let threadId: ThreadId | null | undefined = ref.threadId;
  while (threadId != null && !seen.has(threadId)) {
    if (muted.includes(workspaceTargetKey({ ...ref, threadId }))) return true;
    seen.add(threadId);
    threadId = parentOf?.(threadId);
  }
  return false;
}

export function workspaceNotificationsMuted(
  ref: ScopedThreadRef,
  terminalId?: string,
  parentOf?: (id: ThreadId) => ThreadId | null | undefined,
): boolean {
  return isWorkspaceTargetMuted(
    readLocalStorageValue(WORKSPACE_MUTED_KEY, [], workspaceTargetKeys),
    ref,
    terminalId,
    parentOf,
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
