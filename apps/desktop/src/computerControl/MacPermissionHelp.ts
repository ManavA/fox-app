import type { ComputerPermissionInput } from "@t3tools/contracts/computerControl";
import * as Effect from "effect/Effect";

import type { MacPermission } from "../permissions/MacPermission.ts";

const PROMPT_WAIT = "1500 millis";

/** macOS shows its request once at most and does not say whether it did. */
export const helpWithMacPermission =
  (ports: {
    readonly askForAccessibility: Effect.Effect<void>;
    readonly foxHasFocus: () => boolean;
    readonly openSettings: (permission: MacPermission) => Effect.Effect<void>;
    readonly showInFinder: Effect.Effect<void>;
    readonly restart: Effect.Effect<void>;
  }) =>
  ({ permission, help }: ComputerPermissionInput): Effect.Effect<void> => {
    if (permission === "input") return Effect.void;
    const openSettings = ports.openSettings(
      permission === "accessibility" ? "accessibility" : "screen-recording",
    );
    switch (help) {
      case "settings":
        return openSettings;
      case "finder":
        return ports.showInFinder;
      case "restart":
        return ports.restart;
      case "ask":
        return Effect.gen(function* () {
          // The helper asks for screen recording, which macOS counts as Fox's own request.
          if (permission === "accessibility") yield* ports.askForAccessibility;
          yield* Effect.sleep(PROMPT_WAIT);
          if (ports.foxHasFocus()) yield* openSettings;
        });
    }
  };
