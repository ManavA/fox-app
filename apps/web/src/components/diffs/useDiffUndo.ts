import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewOrderInput, ReviewUndonePart } from "@t3tools/contracts/reviewOrder";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironmentQuery } from "~/state/query";
import { reviewOrderEnvironment } from "~/state/reviewOrder";
import { useAtomCommand } from "~/state/use-atom-command";

import { tellTour } from "../tour/tourStore";
import { toastManager } from "../ui/toast";
import type { ChangedBlock } from "./changedBlocks";
import { partFailureText } from "./partFailure";

const NONE: ReadonlyArray<ReviewUndonePart> = [];

export interface DiffUndo {
  readonly busy: boolean;
  readonly undone: ReadonlyArray<ReviewUndonePart>;
  readonly undo: (path: string, block?: ChangedBlock) => void;
  readonly restore: (undoId: string) => void;
}

/** Null where files cannot be changed: a commit, a tool call, or a connection that only reads. */
export function useDiffUndo(
  environmentId: EnvironmentId | null,
  order: ReviewOrderInput | null,
  onChanged: () => void,
): DiffUndo | null {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(reviewOrderEnvironment.undoPart.permissionAtom(environmentId));
  const undoPart = useAtomCommand(reviewOrderEnvironment.undoPart, { reportFailure: false });
  const redoPart = useAtomCommand(reviewOrderEnvironment.redoPart, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const usable =
    environmentId !== null && order !== null && order.sourceKind !== "commit" && allowed;
  const query = useEnvironmentQuery(
    usable
      ? reviewOrderEnvironment.order({
          environmentId,
          input: { cwd: order.cwd, sourceKind: "working-tree", undoneOnly: true },
        })
      : null,
  );
  const run = async (
    action: (
      environmentId: EnvironmentId,
      order: ReviewOrderInput,
    ) => ReturnType<typeof undoPart> | ReturnType<typeof redoPart>,
    failure: string,
    done: "undone" | "restored",
  ) => {
    if (!usable || busy) return;
    setBusy(true);
    const result = await action(environmentId, order);
    setBusy(false);
    query.refresh();
    onChanged();
    if (result._tag === "Success") return tellTour(done);
    toastManager.add({
      type: "error",
      title: failure,
      description: partFailureText(result, m),
    });
  };
  const undo = useStableCallback((path: string, block?: ChangedBlock) => {
    void run(
      (id, input) =>
        undoPart({
          environmentId: id,
          input: {
            order: input,
            file: {
              path,
              ...(block
                ? {
                    block: {
                      newStart: block.newStart,
                      removed: block.removed,
                      added: block.added,
                    },
                  }
                : {}),
            },
          },
        }),
      gt`Could not undo in ${{ file: fileBasename(path) }}`,
      "undone",
    );
  });
  const restore = useStableCallback((undoId: string) => {
    const path = query.data?.undone.find((part) => part.undoId === undoId)?.path;
    void run(
      (id, input) => redoPart({ environmentId: id, input: { cwd: input.cwd, undoId } }),
      path === undefined ? gt`Not restored` : gt`Could not restore ${{ file: fileBasename(path) }}`,
      "restored",
    );
  });
  return usable ? { busy, undone: query.data?.undone ?? NONE, undo, restore } : null;
}
