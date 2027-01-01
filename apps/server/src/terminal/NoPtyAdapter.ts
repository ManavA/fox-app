import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { NO_TERMINAL_DETAIL } from "../appSandbox.ts";

export const make = PtyAdapter.PtyAdapter.of({
  spawn: Effect.fn("NoPtyAdapter.spawn")((input: PtyAdapter.PtySpawnInput) =>
    Effect.fail(
      new PtyAdapter.PtySpawnError({
        adapter: "App Sandbox",
        shell: input.shell,
        detail: NO_TERMINAL_DETAIL,
      }),
    ),
  ),
});

export const layer = Layer.succeed(PtyAdapter.PtyAdapter, make);
