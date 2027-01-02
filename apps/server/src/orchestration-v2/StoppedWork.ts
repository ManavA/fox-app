import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { STOPPED_WORK_FILE } from "@t3tools/contracts/desktopBootstrap";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { workingThreadIds } from "../background/RunningWork.ts";
import type * as Orchestrator from "./Orchestrator.ts";

const notePath = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  return (yield* Path.Path).join(stateDir, STOPPED_WORK_FILE);
});

export const isNoted = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).exists(yield* notePath);
}).pipe(Effect.orElseSucceed(() => false));

/** Only the start forgets it, so that it also holds when the stop was cut off. */
export const forget = Effect.gen(function* () {
  yield* (yield* FileSystem.FileSystem).remove(yield* notePath, { force: true });
}).pipe(Effect.ignore({ log: true }));

/** No chat goes on by itself: the person stopped the work together with the app. */
export class StaysStopped extends Context.Reference<boolean>("t3/orchestration-v2/StaysStopped", {
  defaultValue: () => false,
}) {}

/** Each chat shows the same Stop as one that the person pressed in it. */
export const stopChats = Effect.fn("StoppedWork.stopChats")(
  function* (dispatch: Orchestrator.OrchestratorV2["Service"]["dispatch"]) {
    const random = yield* SecureRandom.SecureRandom;
    yield* Effect.forEach(
      yield* workingThreadIds,
      (threadId) =>
        Effect.gen(function* () {
          yield* dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`command:stopped-work:${yield* random.uuidV4()}`),
            threadId: ThreadId.make(threadId),
          });
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) => Effect.logWarning("Failed to stop a chat with the app", { threadId, cause }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
    // The agents end their turns themselves. What is left after the time is cut with the server.
    while ((yield* workingThreadIds).length > 0) yield* Effect.sleep("50 millis");
  },
  // The desktop app kills its server after five.
  Effect.timeout("4 seconds"),
  Effect.ignore({ log: true }),
);
