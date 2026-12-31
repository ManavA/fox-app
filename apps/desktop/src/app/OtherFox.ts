import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { appBundlePath } from "../computerControl/ComputerSetup.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

export interface FoxCopy {
  readonly path: string;
  readonly version: string;
}

const APPLICATIONS = "/Applications";

const output = Effect.fn("desktop.otherFox.output")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(ChildProcess.make(command, args, { stdin: "ignore", stderr: "ignore" }))
    .pipe(
      Effect.timeout("10 seconds"),
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
});

const succeeds = Effect.fn("desktop.otherFox.succeeds")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .exitCode(
      ChildProcess.make(command, args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }),
    )
    .pipe(
      Effect.timeout("30 seconds"),
      Effect.map((code) => code === 0),
      Effect.orElseSucceed(() => false),
    );
});

/** The macOS bundle of this app, and the team that signed it when macOS trusts that signature. */
const thisFox = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const bundle = appBundlePath(yield* HostProcess.ExecutablePath);
  if (bundle === undefined) return undefined;
  const details = yield* spawner
    .string(
      ChildProcess.make("/usr/bin/codesign", ["-dv", bundle], {
        stdin: "ignore",
        stdout: "ignore",
      }),
      { includeStderr: true },
    )
    .pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  return { bundle, team: /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(details)?.[1] };
});

/**
 * The Fox at `path`, or undefined for anything that is not one signed by the same team as this app.
 * A path from a file is only a hint, so everything is read from the bundle itself.
 */
const checkedFox = Effect.fn("desktop.otherFox.checked")(function* (
  path: string,
  self: { readonly bundle: string; readonly team: string },
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const { appUserModelId } = yield* DesktopEnvironment.DesktopEnvironment;
  if (!/^\/.+\.app$/.test(path) || path.includes("/AppTranslocation/")) return undefined;
  const bundle = yield* fileSystem.realPath(path).pipe(Effect.orElseSucceed(() => undefined));
  if (bundle === undefined || !bundle.endsWith(".app")) return undefined;
  if (bundle === (yield* fileSystem.realPath(self.bundle).pipe(Effect.orElseSucceed(() => ""))))
    return undefined;
  // Not --strict: it refuses an app that only has a Finder tag or an own icon.
  const requirement = `anchor apple generic and identifier "${appUserModelId}" and certificate leaf[subject.OU] = "${self.team}"`;
  if (!(yield* succeeds("/usr/bin/codesign", ["--verify", `-R=${requirement}`, bundle])))
    return undefined;
  const value = (key: string) =>
    output("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", `${bundle}/Contents/Info.plist`]);
  // Builds before Fox 2 only have Apple's own key.
  const version =
    (yield* value("FoxReleaseVersion")) || (yield* value("CFBundleShortVersionString"));
  return /^\d+\.\d+\.\d+/.test(version) ? ({ path: bundle, version } satisfies FoxCopy) : undefined;
});

const signedSelf = Effect.gen(function* () {
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  // Only macOS can say who signed an app as surely as that.
  if (platform !== "darwin") return undefined;
  const self = yield* thisFox;
  return self?.team === undefined ? undefined : { bundle: self.bundle, team: self.team };
});

/** The noted Fox if it passes, else the newest one in Applications that does. */
export const findOtherFox = Effect.fn("desktop.otherFox.find")(function* (
  noted: string | undefined,
  suits: (version: string) => boolean,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const self = yield* signedSelf;
  if (self === undefined) return undefined;
  const first = noted === undefined ? undefined : yield* checkedFox(noted, self);
  if (first !== undefined && suits(first.version)) return first;
  const names = yield* fileSystem
    .readDirectory(APPLICATIONS)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const copies = yield* Effect.forEach(
    names.filter((name) => /^Fox[^/]*\.app$/.test(name)),
    (name) => checkedFox(`${APPLICATIONS}/${name}`, self),
    { concurrency: 4 },
  );
  return copies
    .filter((copy) => copy !== undefined)
    .filter(({ version }) => suits(version))
    .toSorted((a, b) => compareSemverVersions(b.version, a.version))[0];
});

/** Opens a Fox after it passed the check once more, and says whether it opened. */
export const openOtherFox = Effect.fn("desktop.otherFox.open")(function* (copy: FoxCopy) {
  const self = yield* signedSelf;
  if (self === undefined) return false;
  const checked = yield* checkedFox(copy.path, self);
  if (checked?.version !== copy.version) return false;
  // Both have the same identifier, so without -n macOS would bring this one to the front.
  return yield* succeeds("/usr/bin/open", ["-n", checked.path]);
});

/** Every other Fox that macOS knows of, plus the noted ones. */
export const findOtherCopies = Effect.fn("desktop.otherFox.findCopies")(function* (
  noted: ReadonlyArray<string>,
) {
  const { appUserModelId } = yield* DesktopEnvironment.DesktopEnvironment;
  const self = yield* signedSelf;
  if (self === undefined) return [];
  const known = yield* output("/usr/bin/mdfind", [
    `kMDItemCFBundleIdentifier == '${appUserModelId}'`,
  ]);
  const paths = new Set([...noted, ...known.split("\n").filter((line) => line !== "")]);
  const copies = yield* Effect.forEach([...paths].slice(0, 16), (path) => checkedFox(path, self), {
    concurrency: 2,
  });
  const found = copies.filter((copy) => copy !== undefined);
  return found.filter(({ path }, index) => found.findIndex((copy) => copy.path === path) === index);
});
