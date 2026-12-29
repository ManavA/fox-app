import { expect, it } from "@effect/vitest";
import { AuthSessionId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2LinkOrigin,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as EndedWork from "./endedWork.ts";
import * as PairedWorkers from "./PairedWorkers.ts";

const session = AuthSessionId.make("session");
const thread = (id: string, linkOrigin?: OrchestrationV2LinkOrigin) =>
  ({
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    ...(linkOrigin === undefined ? {} : { linkOrigin }),
  }) as OrchestrationV2ThreadShell;
const from = (more: Partial<OrchestrationV2LinkOrigin>): OrchestrationV2LinkOrigin => ({
  sessionId: session,
  label: "Computer b",
  ...more,
});
const threads = [
  thread("mine"),
  thread("other", from({ sessionId: "other", access: "full-access" })),
  thread("adopted", from({ access: "full-access", adopted: true })),
  thread("free", from({ access: "full-access" })),
  thread("fenced", from({ access: "auto-accept-edits" })),
];

it.effect.each([
  ["full-access", ["free"]],
  ["all", ["free", "fenced"]],
] as const)("stops the %s work of a computer each time", ([work, stopped]) =>
  Effect.gen(function* () {
    const ended = yield* Queue.unbounded<PairedWorkers.EndedWork>();
    const stops = yield* Queue.unbounded<{ readonly id: string; readonly command: string }>();
    yield* EndedWork.layer.pipe(
      Layer.provide(
        Layer.merge(
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The ended session is the input; the pair itself has its own tests.
          Layer.mock(PairedWorkers.PairedWorkers)({
            ended: Stream.fromQueue(ended),
          }),
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Which chats stop is the output; the real service needs the whole orchestrator.
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getShellSnapshot: () => Effect.succeed({ threads } as never),
            interruptThread: ({ threadId, commandId }) =>
              Queue.offer(stops, { id: threadId, command: commandId }).pipe(Effect.as({} as never)),
          }),
        ),
      ),
      Layer.build,
    );
    const once = Queue.offer(ended, { sessionId: session, work }).pipe(
      Effect.andThen(Effect.all(stopped.map(() => Queue.take(stops)))),
    );
    const first = yield* once;
    yield* TestClock.adjust("1 second");
    const seen = [...first, ...(yield* once)];
    expect(seen.map(({ id }) => id)).toEqual([...stopped, ...stopped]);
    expect(new Set(seen.map(({ command }) => command)).size).toBe(2 * stopped.length);
  }),
);
