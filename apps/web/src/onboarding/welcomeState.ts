import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { SETUP_STEPS } from "./setupSteps.logic";

/**
 * A computer's project choices on the Welcome page. They are stored until setup finishes, so a
 * visit to Settings or an app restart during setup keeps them.
 */
export const WelcomeImportSelection = Schema.Struct({
  // Projects listed when the selection changed; projects found later get the defaults.
  knownKeys: Schema.Array(Schema.String),
  keys: Schema.Array(Schema.String),
  // Unchecking the main box also leaves out projects found later, until it is checked again.
  optedOut: Schema.Boolean,
});
export type WelcomeImportSelection = typeof WelcomeImportSelection.Type;

export const StoredWelcomeImportSelection = Schema.NullOr(WelcomeImportSelection);

export const welcomeImportSelectionKey = (environmentId: EnvironmentId) =>
  `t3code:welcome-import-selection:${environmentId}`;

/** The open step of a computer's setup, kept until setup ends so that a restart returns to it. */
export const StoredSetupStep = Schema.NullOr(Schema.Literals(SETUP_STEPS));

export const setupStepKey = (environmentId: EnvironmentId) => `t3code:setup-step:${environmentId}`;

/** The way a phone was being paired when Fox restarted to open it; the dialog comes back with it. */
export const StoredPhoneWay = Schema.NullOr(Schema.Literals(["network", "tailscale"]));

export const phoneWayKey = (environmentId: EnvironmentId) =>
  `t3code:phone-pairing-way:${environmentId}`;
