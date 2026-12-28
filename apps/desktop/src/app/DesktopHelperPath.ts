import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";

export const resolveHelperPath = Effect.fn("desktop.resolveHelperPath")(function* (
  directory: string,
  binaryName: string,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const candidates = environment.isDevelopment
    ? ["release", "debug"].map((profile) =>
        environment.path.join(
          environment.rootDir,
          "native",
          directory,
          "target",
          profile,
          binaryName,
        ),
      )
    : environment.isPackaged
      ? [environment.path.join(environment.resourcesPath, directory, binaryName)]
      : environment.resolveResourcePathCandidates(environment.path.join(directory, binaryName));

  for (const candidate of candidates) {
    if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return Option.some(candidate);
    }
  }

  return Option.none<string>();
});
