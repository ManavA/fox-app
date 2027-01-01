import type { AttentionAlertKind } from "@t3tools/client-runtime/state/attention-alerts";
import { DEFAULT_ALERT_MODES, type AlertMode, type AlertModes } from "@t3tools/contracts/settings";
import { msg } from "gt-react";
import { getClientSettings, updateClientSettings } from "./hooks/useSettings";
import type { MessageResolver } from "./i18n/messages";

export const alertKinds = ["needs-you", "done", "failed"] as const;

export const alertSettings = {
  "needs-you": { key: "needsYouAlert", label: msg("Needs you") },
  done: { key: "doneAlert", label: msg("New result") },
  failed: { key: "failedAlert", label: msg("Failed") },
} as const;

export function alertMode(settings: AlertModes, kind: AttentionAlertKind): AlertMode {
  return settings[alertSettings[kind].key];
}

export function setAlertMode(kind: AttentionAlertKind, mode: AlertMode): Promise<void> {
  return updateClientSettings({ [alertSettings[kind].key]: mode });
}

export function enableNeedsYouAlerts(): Promise<void> {
  if (alertMode(getClientSettings(), "needs-you") !== "off") return Promise.resolve();
  return setAlertMode("needs-you", "quiet");
}

export function changedAlertModeLabels(settings: AlertModes, resolve: MessageResolver): string[] {
  return Object.values(alertSettings).flatMap(({ key, label }) =>
    settings[key] === DEFAULT_ALERT_MODES[key] ? [] : [resolve(label)],
  );
}
