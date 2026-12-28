import type { ComputerPermissionInput } from "@t3tools/contracts/computerControl";
import * as Effect from "effect/Effect";

import type { MacPermission } from "../permissions/MacPermission.ts";

/** Fox never lets macOS show its own request: the card leads to the same switch with less to read. */
export const helpWithMacPermission =
  (ports: {
    readonly openCard: (permission: MacPermission) => Effect.Effect<void>;
    readonly showInFinder: Effect.Effect<void>;
    readonly restart: Effect.Effect<void>;
  }) =>
  ({ permission, help }: ComputerPermissionInput): Effect.Effect<void> => {
    if (permission === "input") return Effect.void;
    switch (help) {
      case "ask":
      case "settings":
        return ports.openCard(
          permission === "accessibility" ? "accessibility" : "screen-recording",
        );
      case "finder":
        return ports.showInFinder;
      case "restart":
        return ports.restart;
    }
  };
