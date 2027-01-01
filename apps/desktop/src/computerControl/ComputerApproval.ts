import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import type { ComputerApproval } from "./DesktopComputerHost.ts";

/** A yes from the page counts for the request that the page sends right after it. */
const PAGE_YES_MS = 10_000;

export type ApprovalName = "computer-control" | "super-agent";

/** A store on macOS that other programs of the same user cannot read. */
export interface ApprovalSecrets {
  /**
   * Replaces the secret. For Super agent mode the system asks the person first and shows `reason`.
   * `agreed` without a secret: the person agreed, but the secret was not kept.
   */
  readonly renew: (
    name: ApprovalName,
    reason: string,
  ) => Effect.Effect<{ readonly agreed: boolean; readonly secret: string | undefined }>;
  readonly matches: (name: ApprovalName, secret: string) => Effect.Effect<boolean>;
  /** Whether it is gone, also when there was none. */
  readonly remove: (name: ApprovalName) => Effect.Effect<boolean>;
}

/**
 * Agents can copy and write any file of the user's. On macOS a kept yes counts only with the
 * one-time secret in `secrets`, so turning off makes every copy of the file worthless. Elsewhere a
 * keyring opens for every program of the user: a copy of the file still counts there, so computer
 * control is kept in it and Super agent mode lasts until Fox quits.
 */
export const make = Effect.fn("desktop.computerApproval.make")(function* <E>(
  name: ApprovalName,
  /** Asks the person. Gets whether a yes ends when Fox closes. */
  confirm: (untilQuit: boolean) => Effect.Effect<boolean, E>,
  /** Tells the person that the kept answer could not be deleted. */
  warnStillKept: Effect.Effect<void>,
  mac?: { readonly secrets: ApprovalSecrets | undefined; readonly reason: Effect.Effect<string> },
) {
  const granted = `${name}:approved`;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const file = environment.path.join(environment.stateDir, `${name}-approval.bin`);
  /** Exists while something of an approval that was turned off could not be deleted. */
  const offFile = environment.path.join(environment.stateDir, `${name}-approval.off`);
  const isMac = environment.platform === "darwin";
  const secrets = isMac ? mac?.secrets : undefined;
  const store = yield* Semaphore.make(1);
  let approved: boolean | undefined;
  let notKept = false;
  let pageYesUntil = 0;
  /** Counts turn offs: a yes to a question from before one comes too late. */
  let turnOffs = 0;

  const canKeep = Effect.gen(function* () {
    if (isMac ? secrets === undefined : name === "super-agent") return false;
    const backend = yield* safeStorage.selectedStorageBackend;
    return (
      Option.getOrUndefined(backend) !== "basic_text" && (yield* safeStorage.isEncryptionAvailable)
    );
  }).pipe(Effect.orElseSucceed(() => false));

  const worked = <A, E2>(effect: Effect.Effect<A, E2>, what: string) =>
    effect.pipe(
      Effect.as(true),
      Effect.catch((error) => Effect.as(Effect.logWarning(`${what} (${name})`, error), false)),
    );

  const invalidate = Effect.gen(function* () {
    const fileGone =
      (yield* worked(fileSystem.remove(file, { force: true }), "Could not remove the approval")) ||
      (yield* worked(fileSystem.writeFileString(file, ""), "Could not empty the approval"));
    const secretGone = secrets === undefined || (yield* secrets.remove(name));
    if (fileGone && secretGone) {
      yield* worked(fileSystem.remove(offFile, { force: true }), "Could not remove the off note");
      return;
    }
    const noted = yield* worked(
      fileSystem.writeFileString(offFile, ""),
      "Could not note that it is off",
    );
    const staysOff = noted || fileGone || (secrets !== undefined && secretGone);
    if (!staysOff) yield* warnStillKept;
  });

  const readKept = Effect.gen(function* () {
    if (yield* fileSystem.exists(offFile)) {
      yield* invalidate;
      return false;
    }
    if (!(yield* canKeep)) return false;
    const text = yield* fileSystem.readFile(file).pipe(Effect.flatMap(safeStorage.decryptString));
    if (secrets === undefined) return text === granted;
    const prefix = `${granted}:`;
    return text.startsWith(prefix) && (yield* secrets.matches(name, text.slice(prefix.length)));
  }).pipe(Effect.orElseSucceed(() => false));

  const read = store.withPermit(
    Effect.gen(function* () {
      if (approved === undefined) {
        const kept = yield* readKept;
        approved ??= kept;
      }
      return approved;
    }),
  );

  const keep = Effect.fnUntraced(function* (text: string) {
    const bytes = yield* safeStorage.encryptString(text);
    yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
    yield* fileSystem.writeFile(file, bytes, { mode: 0o600 });
    yield* fileSystem.remove(offFile, { force: true });
  });

  const allowFromPage = Effect.gen(function* () {
    pageYesUntil = (yield* Clock.currentTimeMillis) + PAGE_YES_MS;
  });

  /** Whether the person is there. Super agent mode on a Mac needs the system's own answer. */
  const renewed = Effect.gen(function* () {
    if (!isMac) return { agreed: true, text: granted };
    if (secrets === undefined) return { agreed: name !== "super-agent", text: undefined };
    const { agreed, secret } = yield* secrets.renew(
      name,
      mac === undefined ? "" : yield* mac.reason,
    );
    return {
      agreed: agreed || name !== "super-agent",
      text: secret === undefined ? undefined : `${granted}:${secret}`,
    };
  });

  const ask = Effect.gen(function* () {
    const saidYes = (yield* Clock.currentTimeMillis) < pageYesUntil;
    pageYesUntil = 0;
    const asked = turnOffs;
    if (!saidYes && !(yield* confirm(!(yield* canKeep)))) return false;
    if (asked !== turnOffs) return false;
    return yield* store.withPermit(
      Effect.gen(function* () {
        const { agreed, text } = yield* renewed;
        if (!agreed || asked !== turnOffs) return false;
        approved = true;
        notKept =
          text === undefined ||
          !(yield* canKeep) ||
          !(yield* worked(keep(text), "Could not keep the approval"));
        return asked === turnOffs;
      }),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning(`Could not ask about ${name}`, error), false),
    ),
  );

  const forget = Effect.suspend(() => {
    approved = false;
    turnOffs += 1;
    return store.withPermit(
      Effect.suspend(() => {
        approved = false;
        return invalidate;
      }),
    );
  });

  return {
    read,
    ask,
    allowFromPage,
    forget,
    untilQuit: Effect.gen(function* () {
      return approved === true ? notKept : !(yield* canKeep);
    }),
  } satisfies ComputerApproval & { allowFromPage: Effect.Effect<void> };
});
