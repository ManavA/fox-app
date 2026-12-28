import { ensureClientSettingsHydrated, persistClientSettingsUpdate } from "../hooks/useSettings";
import { settingsAfterSetup } from "./firstRun.logic";

/** `throughSetup`: the person finished setup, and did not skip it with work they already had. */
export async function completeOnboarding(options?: {
  readonly throughSetup: boolean;
}): Promise<void> {
  await ensureClientSettingsHydrated();
  const onboardingCompletedAt = new Date().toISOString();
  await persistClientSettingsUpdate((current) =>
    options?.throughSetup === true
      ? settingsAfterSetup(current, onboardingCompletedAt)
      : { ...current, onboardingCompletedAt },
  );
}
