import { createPhoneAlertsEnvironmentAtoms } from "@t3tools/client-runtime/state/phone-alerts";

import { connectionAtomRuntime } from "../connection/runtime";

export const phoneAlertsEnvironment = createPhoneAlertsEnvironmentAtoms(connectionAtomRuntime);
