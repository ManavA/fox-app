import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

const notePath = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  return (yield* Path.Path).join(stateDir, "update-gap");
});

/** Notes that the next stop is an update that took a gap between turns, so queued turns go on. */
export const note = Effect.gen(function* () {
  yield* (yield* FileSystem.FileSystem).writeFileString(yield* notePath, "");
}).pipe(Effect.ignore({ log: true }));

export const forget = Effect.gen(function* () {
  yield* (yield* FileSystem.FileSystem).remove(yield* notePath, { force: true });
}).pipe(Effect.ignore({ log: true }));

export const isNoted = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).exists(yield* notePath);
}).pipe(Effect.orElseSucceed(() => false));

/** Recovery otherwise holds every queued turn until the person resumes it. */
export class KeepsQueuedTurns extends Context.Reference<boolean>(
  "t3/orchestration-v2/KeepsQueuedTurns",
  { defaultValue: () => false },
) {}
