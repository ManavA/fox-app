import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "../../hooks/useLocalStorage";
import type { AppRouter } from "../../router";

const KEY = "t3code:computer-setup:v1";
/** Long enough for System Settings and a restart; a later start of Fox must not ask by itself. */
const KEEP_MS = 10 * 60_000;
const Progress = Schema.Struct({ environmentId: EnvironmentId, at: Schema.Number });

/** The environment whose setup was open when this app last closed. */
export function readComputerSetupInProgress(): EnvironmentId | null {
  const progress = readLocalStorageValue(KEY, null, Schema.NullOr(Progress));
  return progress !== null && Date.now() - progress.at < KEEP_MS ? progress.environmentId : null;
}

export function saveComputerSetupInProgress(environmentId: EnvironmentId, open: boolean) {
  if (open) setLocalStorageItem(KEY, { environmentId, at: Date.now() }, Progress);
  else removeLocalStorageItem(KEY);
}

export function resumeComputerSetup(router: Pick<AppRouter, "navigate">) {
  if (readComputerSetupInProgress() !== null)
    void router.navigate({ to: "/settings/computer-control" });
}
