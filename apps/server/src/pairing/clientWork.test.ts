import { expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2LinkOrigin,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { LinkedWork, WorkOrigin } from "../auth/WorkOrigin.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { dispatchFor } from "./clientWork.ts";

const threadId = ThreadId.make("thread");
const origin: OrchestrationV2LinkOrigin = {
  sessionId: "paired",
  label: "Computer b",
  access: "full-access",
};
const message = {
  type: "message.dispatch",
  commandId: CommandId.make("command"),
  threadId,
  messageId: MessageId.make("message"),
} as OrchestrationV2Command;

const run = Effect.fnUntraced(function* (options: {
  readonly origin?: OrchestrationV2LinkOrigin;
  readonly threadOrigin?: OrchestrationV2LinkOrigin;
  readonly mayRun?: boolean;
}) {
  const seen: Array<unknown> = [];
  yield* dispatchFor(
    options.origin,
    message,
    Effect.map(WorkOrigin, (asked) => {
      seen.push(["sent", asked?.sessionId ?? null]);
    }),
  ).pipe(
    Effect.provide(
      Layer.merge(
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Which commands follow is the output; the real service needs the whole orchestrator.
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed({ linkOrigin: options.threadOrigin } as never),
          getThreadRecords: () =>
            Effect.succeed({
              thread: { projectId: ProjectId.make("project") },
              runs: [{ id: RunId.make("run") }],
            } as never),
          dispatch: (command) =>
            Effect.sync(() => {
              seen.push([command.type, "written" in command && command.written]);
              return {} as never;
            }),
          interruptThread: ({ runId }) =>
            Effect.sync(() => {
              seen.push(["stopped", runId]);
              return {} as never;
            }),
        }),
        Layer.succeed(LinkedWork, { mayRun: () => Effect.succeed(options.mayRun ?? true) }),
      ),
    ),
  );
  return seen;
});

it.effect("a message of the person here makes a taken over chat theirs, once", () =>
  Effect.gen(function* () {
    const taken = { ...origin, adopted: true } as const;
    expect(yield* run({ threadOrigin: taken })).toEqual([
      ["sent", null],
      ["thread.link-origin.adopt", true],
    ]);
    for (const threadOrigin of [undefined, origin, { ...taken, writtenHere: true } as const]) {
      expect(yield* run(threadOrigin === undefined ? {} : { threadOrigin })).toEqual([
        ["sent", null],
      ]);
    }
  }),
);

it.effect("a message of a paired computer's app works for that computer", () =>
  Effect.gen(function* () {
    const threadOrigin = { ...origin, adopted: true } as const;
    expect(yield* run({ origin, threadOrigin })).toEqual([["sent", "paired"]]);
  }),
);

it.effect("a message that crossed the end of a computer's access starts nothing", () =>
  Effect.gen(function* () {
    expect(yield* run({ origin, mayRun: false })).toEqual([
      ["sent", "paired"],
      ["stopped", "run"],
    ]);
  }),
);
