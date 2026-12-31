import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { TaughtTasksState } from "@t3tools/contracts/taughtTasks";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { quietState } from "../src/components/taughtTasks/taskSamples.testkit";
import { answerRpc } from "./fakeEnvironment";

// The app keeps its connection, and so its subscription, from one test to the next.
let state = quietState;
const readers = new Set<(state: TaughtTasksState) => void>();

export const taughtTasks = () => state;
export const setTaughtTasks = (change: Partial<TaughtTasksState>) => {
  state = { ...state, ...change };
  for (const read of readers) read(state);
};

export const answerTaughtTasks = () =>
  answerRpc(WS_METHODS.taughtTasksSubscribe, () =>
    Stream.callback<TaughtTasksState>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const read = (next: TaughtTasksState) => void Queue.offerUnsafe(queue, next);
          read(state);
          readers.add(read);
          return read;
        }),
        (read) => Effect.sync(() => readers.delete(read)),
      ),
    ),
  );
