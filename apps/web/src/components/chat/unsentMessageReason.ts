import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { EnvironmentUnavailableState } from "./useSystemComposerBanners";

/** Why a message cannot go out now. Only what the connection proves: not that the computer is off. */
export function unsentMessageReason(
  unavailable: Pick<EnvironmentUnavailableState, "label" | "connection"> | null,
  m: MessageResolver,
): string {
  if (unavailable === null) return m(msg("Not connected. Reconnect, then try again."));
  const { label: computer, connection } = unavailable;
  if (connection.awaitingApproval === true) {
    return m(msg`${{ computer }} has not approved this device yet.`);
  }
  return connection.phase === "connecting" || connection.phase === "reconnecting"
    ? m(msg`Connecting to ${{ computer }}. Try again once it is connected.`)
    : m(msg`Not connected to ${{ computer }}. Reconnect, then try again.`);
}
