import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import type { ComputerApproval } from "./DesktopComputerHost.ts";

/** A yes from the page counts for the request that the page sends right after it. */
const PAGE_YES_MS = 10_000;

/**
 * Agents can write any file of the user's, so the answer is kept encrypted with the system's key.
 * Where there is none, it lasts until Fox quits. A copy of the file, put back later, still counts.
 */
export const make = Effect.fn("desktop.computerApproval.make")(function* <E>(
  name: "computer-control" | "super-agent",
  confirm: Effect.Effect<boolean, E>,
  /** Tells the person that the kept answer could not be deleted. */
  warnStillKept: Effect.Effect<void>,
) {
  const granted = `${name}:approved`;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const file = environment.path.join(environment.stateDir, `${name}-approval.bin`);
  let approved: boolean | undefined;
  let pageYesUntil = 0;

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
          Effect.andThen(
            Effect.logWarning(`Could not remove the ${name} approval`, error),
            warnStillKept,
          ),
        ),
      );
  });

  const read = Effect.gen(function* () {
    if (approved !== undefined) return approved;
    const kept =
      (yield* canKeep) &&
      (yield* fileSystem.readFile(file).pipe(
        Effect.flatMap(safeStorage.decryptString),
        Effect.map((text) => text === granted),
        Effect.orElseSucceed(() => false),
      ));
    approved ??= kept;
    return approved;
  });

  const allowFromPage = Effect.gen(function* () {
    pageYesUntil = (yield* Clock.currentTimeMillis) + PAGE_YES_MS;
  });

  const ask = Effect.gen(function* () {
    const saidYes = (yield* Clock.currentTimeMillis) < pageYesUntil;
    pageYesUntil = 0;
    if (!saidYes && !(yield* confirm)) return false;
    approved = true;
    if (yield* canKeep) {
      yield* safeStorage.encryptString(granted).pipe(
        Effect.tap(() => fileSystem.makeDirectory(environment.stateDir, { recursive: true })),
        Effect.flatMap((bytes) => fileSystem.writeFile(file, bytes, { mode: 0o600 })),
        Effect.catch((error) => Effect.logWarning(`Could not keep the ${name} approval`, error)),
      );
    }
    return true;
  }).pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning(`Could not ask about ${name}`, error), false),
    ),
  );

  return { read, ask, allowFromPage, forget } satisfies ComputerApproval & {
    allowFromPage: Effect.Effect<void>;
  };
});
