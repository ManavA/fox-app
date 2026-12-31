import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PageChangesRun } from "@t3tools/contracts/pageChanges";
import { useGT } from "gt-react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useServerConfigs } from "../../state/entities";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { makeThreadOverlayAtom } from "../chat/ChatOverlayHosts";
import { toastManager } from "../ui/toast";

/** The run to show; null shows the newest one. */
export const pageChangesDialogAtom = makeThreadOverlayAtom<{ readonly runId: RunId | null }>(
  "page-changes-dialog",
);

export function openPageChanges(threadRef: ScopedThreadRef, runId: RunId | null = null): void {
  appAtomRegistry.set(pageChangesDialogAtom, {
    threadKey: scopedThreadKey(threadRef),
    value: { runId },
  });
}

export function usePageChanges(threadRef: ScopedThreadRef | null) {
  const supported =
    useServerConfigs().get(threadRef?.environmentId as ScopedThreadRef["environmentId"])
      ?.environment.capabilities.pageChanges === true;
  const query = useEnvironmentQuery(
    threadRef === null || !supported
      ? null
      : previewEnvironment.pageChanges({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        }),
  );
  return {
    supported,
    snapshot: supported ? query.data : null,
    error: supported ? query.error : null,
  };
}

/** Compares the pages now; null after a failure, which it has shown. */
export function useComparePages() {
  const gt = useGT();
  const compare = useAtomCommand(previewEnvironment.comparePages, { reportFailure: false });
  return async (
    { environmentId, threadId }: ScopedThreadRef,
    allowCommand?: string,
  ): Promise<PageChangesRun | null> => {
    const result = await compare({
      environmentId,
      input: { threadId, ...(allowCommand === undefined ? {} : { allowCommand }) },
    });
    if (result._tag === "Success") return result.value;
    if (isAtomCommandInterrupted(result)) return null;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not compare`,
      description: error instanceof Error ? error.message : String(error),
    });
    return null;
  };
}
