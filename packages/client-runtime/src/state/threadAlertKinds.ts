import { DEFAULT_ALERT_MODES, type AlertModes } from "@t3tools/contracts/settings";

/** Which thread alerts a device raises. Only when needed keeps finished turns quiet; approvals, questions and failures still alert. */
export function resolveThreadAlertKinds(onlyWhenNeeded: boolean) {
  return {
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: !onlyWhenNeeded,
    notifyOnFailure: true,
  };
}

export function mobileAlertModes(preferences: {
  readonly alertModes?: AlertModes | undefined;
  readonly notificationsOnlyWhenNeeded?: boolean | undefined;
}): AlertModes {
  return (
    preferences.alertModes ?? {
      ...DEFAULT_ALERT_MODES,
      doneAlert:
        preferences.notificationsOnlyWhenNeeded === true ? "off" : DEFAULT_ALERT_MODES.doneAlert,
    }
  );
}

export function mobileAlertRegistration(preferences: Parameters<typeof mobileAlertModes>[0]) {
  const alertModes = mobileAlertModes(preferences);
  return {
    alertModes,
    notifyOnApproval: alertModes.needsYouAlert !== "off",
    notifyOnInput: alertModes.needsYouAlert !== "off",
    notifyOnCompletion: alertModes.doneAlert !== "off",
    notifyOnFailure: alertModes.failedAlert !== "off",
  };
}
