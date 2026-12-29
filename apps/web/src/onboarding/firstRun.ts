import * as Schema from "effect/Schema";
import { readLocalStorageValue, setLocalStorageItem } from "../hooks/useLocalStorage";
import { ensureClientSettingsHydrated, persistClientSettingsUpdate } from "../hooks/useSettings";
import { settingsAfterSetup } from "./firstRun.logic";

const MAC_PERMISSIONS_SEEN = "t3code:mac-permissions-seen";

export function hasSeenMacPermissions() {
  return readLocalStorageValue(MAC_PERMISSIONS_SEEN, false, Schema.Boolean);
}

export function markMacPermissionsSeen() {
  try {
    setLocalStorageItem(MAC_PERMISSIONS_SEEN, true, Schema.Boolean);
  } catch {
    // Setup can still finish when the browser refuses local storage writes.
  }
}

/** `throughSetup`: the person finished setup, and did not skip it with work they already had. */
export async function completeOnboarding(options?: {
  readonly throughSetup: boolean;
  /** False when the person skipped before the permission card, which then shows on a later start. */
  readonly passedPermissions: boolean;
}): Promise<void> {
  await ensureClientSettingsHydrated();
  const onboardingCompletedAt = new Date().toISOString();
  await persistClientSettingsUpdate((current) =>
    options?.throughSetup === true
      ? settingsAfterSetup(current, onboardingCompletedAt)
      : { ...current, onboardingCompletedAt },
  );
  if (options?.passedPermissions && window.desktopBridge?.readMacPermissions) {
    markMacPermissionsSeen();
  }
}
