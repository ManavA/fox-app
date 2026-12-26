import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import type { ComputerApproval } from "./DesktopComputerHost.ts";

const APPROVED = "computer-control:approved";

/**
 * Agents can write any file of the user's, so the answer is kept encrypted with the system's key.
 * Where there is none, it lasts until Fox quits.
 */
export const make = Effect.fn("desktop.computerApproval.make")(function* <E>(
  confirm: Effect.Effect<boolean, E>,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const file = environment.path.join(environment.stateDir, "computer-control-approval.bin");
  let approved: boolean | undefined;

  const canKeep = Effect.gen(function* () {
    const backend = yield* safeStorage.selectedStorageBackend;
    return (
      Option.getOrUndefined(backend) !== "basic_text" && (yield* safeStorage.isEncryptionAvailable)
    );
  }).pipe(Effect.orElseSucceed(() => false));

  const forget = Effect.suspend(() => {
    approved = false;
    return fileSystem
      .remove(file, { force: true })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not remove the computer control approval", error),
        ),
      );
  });

  const read = Effect.gen(function* () {
    if (approved !== undefined) return approved;
    const kept =
      (yield* canKeep) &&
      (yield* fileSystem.readFile(file).pipe(
        Effect.flatMap(safeStorage.decryptString),
        Effect.map((text) => text === APPROVED),
        Effect.orElseSucceed(() => false),
      ));
    approved ??= kept;
    return approved;
  });

  const ask = Effect.gen(function* () {
    if (!(yield* confirm)) return false;
    approved = true;
    if (yield* canKeep) {
      yield* safeStorage.encryptString(APPROVED).pipe(
        Effect.tap(() => fileSystem.makeDirectory(environment.stateDir, { recursive: true })),
        Effect.flatMap((bytes) => fileSystem.writeFile(file, bytes, { mode: 0o600 })),
        Effect.catch((error) =>
          Effect.logWarning("Could not keep the computer control approval", error),
        ),
      );
    }
    return true;
  }).pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning("Could not ask about computer control", error), false),
    ),
  );

  return { read, ask, forget } satisfies ComputerApproval;
});
