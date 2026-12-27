import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "../../hooks/useLocalStorage";
import type { AppRouter } from "../../router";
import { COMPUTER_SETUP_STEPS } from "./computerSetup.logic";

const KEY = "t3code:computer-setup:v2";
/** Long enough for System Settings and a restart; a later start of Fox must not ask by itself. */
const KEEP_MS = 10 * 60_000;

export const ComputerSetupOrigin = Schema.Literals(["welcome", "settings", "chat"]);
export type ComputerSetupOrigin = typeof ComputerSetupOrigin.Type;

const Progress = Schema.Struct({
  environmentId: EnvironmentId,
  step: Schema.Literals(COMPUTER_SETUP_STEPS),
  from: ComputerSetupOrigin,
  /** The system was asked for this step, so a restart should have made its answer count. */
  asked: Schema.Boolean,
  at: Schema.Number,
});
type Progress = typeof Progress.Type;

/** The step that was open when this app last closed. */
export function readComputerSetupInProgress(): Progress | null {
  const progress = readLocalStorageValue(KEY, null, Schema.NullOr(Progress));
  return progress !== null && Date.now() - progress.at < KEEP_MS ? progress : null;
}

export function saveComputerSetupInProgress(progress: Omit<Progress, "at"> | null) {
  if (progress) setLocalStorageItem(KEY, { ...progress, at: Date.now() }, Progress);
  else removeLocalStorageItem(KEY);
}

export function resumeComputerSetup(router: Pick<AppRouter, "navigate">) {
  const progress = readComputerSetupInProgress();
  if (progress === null) return;
  const { environmentId: machine, step, from } = progress;
  void router.navigate({ to: "/setup/computer", search: { machine, step, from } });
}
