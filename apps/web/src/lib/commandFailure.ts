import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { toastManager } from "../components/ui/toast";
import type { MessageResolver } from "../i18n/messages";

type Failure = Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>;

/** Why a command failed, when the failure says so in words. */
export const commandFailureReason = (failure: Failure, m: MessageResolver): string | undefined =>
  thrownErrorMessage(squashAtomCommandFailure(failure), m)?.trim() || undefined;

/** Says what failed and why. A command that was interrupted did not fail. */
export function showCommandFailure(failure: Failure, title: string, m: MessageResolver) {
  if (isAtomCommandInterrupted(failure)) return null;
  return toastManager.add({
    type: "error",
    title,
    description: commandFailureReason(failure, m),
  });
}
