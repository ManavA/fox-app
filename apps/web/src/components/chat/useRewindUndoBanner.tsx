import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { programsAnswerFor } from "@t3tools/client-runtime/state/vcs";
import type { AgentProgramsAnswer } from "@t3tools/contracts/agentPrograms";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { REWIND_UNDO_KEPT, RewindUndoError } from "@t3tools/contracts/workspaceFolders";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { Undo2Icon } from "lucide-react";
import { useState } from "react";

import { useNowAfter } from "../../hooks/useDeadline";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { askToStopPrograms } from "../../lib/programsQuestion";
import { filesystemEnvironment } from "../../state/filesystem";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const DismissedKeys = Schema.Array(Schema.String);
const NONE: ReadonlyArray<string> = [];
const isRewindUndoError = Schema.is(RewindUndoError);

/** After a rewind that replaced files: one click brings them back, and another takes that back. */
export function useRewindUndoBanner(
  environmentId: EnvironmentId,
  thread: Pick<OrchestrationV2AppThread, "id" | "rollbackUndo" | "worktreePath"> | undefined,
  disabled: boolean,
  lastPromptAt: number | null,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const m = useMessages();
  const [dismissed, setDismissed] = useLocalStorage(
    "fox:rewind-undo-dismissed",
    NONE,
    DismissedKeys,
  );
  const [state, setState] = useState<{ readonly key: string; readonly error: string | null }>();
  const undoRewind = useAtomCommand(filesystemEnvironment.undoRewind, { reportFailure: false });
  const undo = thread?.rollbackUndo;
  const endsAt = undo ? undo.at + Duration.toMillis(REWIND_UNDO_KEPT) : null;
  const nowMs = useNowAfter(endsAt);
  if (!thread || !undo || nowMs >= endsAt!) return null;
  // The chat moved, and another one may work in that folder now.
  if (undo.worktreePath !== thread.worktreePath) return null;
  // The work went on with the files as they are now.
  if (undo.undone && lastPromptAt !== null && lastPromptAt > undo.at) return null;
  const key = `${undo.requestId}:${undo.at}`;
  if (dismissed.includes(key)) return null;
  const error = state?.key === key ? state.error : null;
  const busy = state?.key === key && error === null;

  const run = async (programsAnswer?: AgentProgramsAnswer): Promise<void> => {
    setState({ key, error: null });
    const result = await undoRewind({
      environmentId,
      input: { threadId: thread.id, requestId: undo.requestId, programsAnswer },
    });
    if (result._tag === "Success") return;
    const failure = squashAtomCommandFailure(result);
    setState({
      key,
      error: thrownErrorMessage(failure, m) ?? gt`Fox could not put the files back.`,
    });
    const programs = isRewindUndoError(failure) ? failure.programs : undefined;
    if (programs !== undefined && (await askToStopPrograms(programs, "undo"))) {
      await run(programsAnswerFor(programs));
    }
  };

  return {
    id: `rewind-undo:${key}`,
    variant: error === null ? "info" : "warning",
    icon: <Undo2Icon />,
    title: undo.undone ? gt`Your files are back.` : gt`Files reverted.`,
    description:
      error ??
      (undo.undone
        ? gt`The messages stay removed. “Revert files again” brings back the changes made after the rewind.`
        : gt`Undo brings back the files from before the rewind and removes changes made since. The messages stay removed.`),
    actions: (
      <Button size="xs" variant="ghost" disabled={disabled || busy} onClick={() => void run()}>
        {undo.undone ? gt`Revert files again` : gt({ context: "verb, takes a change back" })`Undo`}
      </Button>
    ),
    onDismiss: () => setDismissed([...dismissed.slice(-49), key]),
  };
}
