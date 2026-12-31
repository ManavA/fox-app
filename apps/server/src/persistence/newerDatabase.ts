import { DatabaseSwitchError, returnToNewerDatabase } from "@t3tools/shared/databaseSwitch";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import {
  decodeServiceLauncherContext,
  SERVICE_LAUNCHER_CONTEXT_ENV,
} from "../cloud/serviceProtocol.ts";
import { canOpenHistory } from "./Migrations.ts";
import { recordedMigrations } from "./recordedMigrations.ts";

/**
 * After an older Fox used a copy from before an update, the first Fox that can open the newer data
 * takes it back. Only the owner of the home may call this, before it opens the database.
 */
export const bringBackNewerDatabase = Effect.fn("bringBackNewerDatabase")(
  function* (dbPath: string) {
    const environment = yield* HostProcess.Environment;
    const launcher = decodeServiceLauncherContext(environment[SERVICE_LAUNCHER_CONTEXT_ENV] ?? "");
    // The launcher may still restore its own snapshot over the file. The next start does this.
    if (launcher?.update?.status === "pending") return;
    const result = yield* Effect.tryPromise({
      try: () =>
        returnToNewerDatabase({
          dbPath,
          canOpen: (path) => canOpenHistory(recordedMigrations(path)),
        }),
      catch: (cause) => new DatabaseSwitchError({ problem: "failed", cause }),
    });
    if (result !== undefined) {
      yield* Effect.log(`The newer chats are back. What the older Fox wrote is in ${result.older}`);
    }
  },
  Effect.catch((error) => Effect.logWarning("Could not bring the newer chats back.", error)),
);
