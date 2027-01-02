import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type * as ServerConfig from "./config.ts";

/**
 * Where agent servers and checks start that belong to no chat. Some agents read the folder they
 * start in, and macOS then asks the person for Desktop, Documents, Downloads and Photos. So Fox
 * never starts them in the home folder.
 */
export const agentFolder = Effect.fn("agentFolder")(function* (
  config: Pick<ServerConfig.ServerConfig["Service"], "cwd" | "stateDir">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
  if ((yield* real(config.cwd)) !== (yield* real(yield* HostProcess.HomeDirectory))) {
    return config.cwd;
  }
  const folder = path.join(config.stateDir, "agent-folder");
  return yield* fs.makeDirectory(folder, { recursive: true }).pipe(
    Effect.as(folder),
    Effect.orElseSucceed(() => config.cwd),
  );
});
