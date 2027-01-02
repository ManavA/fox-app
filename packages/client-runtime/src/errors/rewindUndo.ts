import { RewindUndoError } from "@t3tools/contracts/workspaceFolders";
import { msg } from "gt-i18n";
import * as Schema from "effect/Schema";

import { programsRunningText } from "./git.ts";
import type { MarkedText } from "./markedText.ts";

const isRewindUndoError = Schema.is(RewindUndoError);

/** Why the files of a rewind were not put back. */
export function rewindUndoErrorText(error: unknown): MarkedText | undefined {
  if (!isRewindUndoError(error)) return undefined;
  switch (error.reason) {
    case "gone":
      return [msg("These files can no longer be put back.")];
    case "moved":
      return [msg("This chat now works in another folder, so nothing was put back.")];
    case "working":
      return [msg("The agent works in this folder now. Stop it first, then undo.")];
    case "shared":
      return [msg("Another chat may have changed files in this folder, so nothing was put back.")];
    case "busy":
      return [msg("Another chat works in this folder now. Wait until it is done, then undo.")];
    case "programs":
      return programsRunningText(error.programs ?? []);
    case "failed":
      return [msg("Fox could not put the files back.")];
  }
}
