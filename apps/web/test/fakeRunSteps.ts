import { type RunId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  RunStep,
  RunStepBranchInput,
  RunStepDiffInput,
  RunStepList,
  RunStepSearch,
  RunStepSearchInput,
} from "@t3tools/contracts/runSteps";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { answerRpc } from "./fakeEnvironment";

/** 24 steps: one failed, one pushed, one whose files are gone. */
export const fakeStepList = (
  threadId: ThreadId,
  runId: RunId,
  itemOf: (number: number) => string,
): RunStepList => ({
  threadId,
  runId,
  running: false,
  omitted: 0,
  startSaved: true,
  steps: Array.from({ length: 24 }, (_, index): RunStep => {
    const number = index + 1;
    return {
      itemId: TurnItemId.make(itemOf(number)),
      number,
      kind: "command",
      label: `trail-map build --part ${number}`,
      running: false,
      failed: number === 17,
      endedAt: number * 400,
      ...(number === 17 ? { exitCode: 1 } : {}),
      ...(number === 20 ? { permanent: "pushed" as const } : {}),
      ...(number === 9
        ? { files: "removed" as const }
        : { files: "saved" as const, changedFiles: 1, additions: number, deletions: 2 }),
    };
  }),
});

const DIFF = `diff --git a/src/route.ts b/src/route.ts
index 1111111..2222222 100644
--- a/src/route.ts
+++ b/src/route.ts
@@ -1,3 +1,3 @@
 export const name = "North ridge";
-export const distance = 6.1;
+export const distance = 6.4;
 export const climb = 350;
`;

/** Answers `runSteps.*` and keeps what the app asked for. */
export function answerRunSteps(list: RunStepList, found?: Partial<RunStepSearch>) {
  const asked = {
    diffs: [] as RunStepDiffInput[],
    branches: [] as RunStepBranchInput[],
    searches: [] as RunStepSearchInput[],
  };
  const search =
    found === undefined
      ? null
      : ({
          threadId: list.threadId,
          runId: list.runId,
          command: "trail-map check",
          state: "found",
          candidates: 24,
          checks: [],
          ...found,
        } satisfies RunStepSearch);
  const answers = [
    answerRpc(WS_METHODS.runStepsSubscribe, () => Stream.concat(Stream.make(list), Stream.never)),
    answerRpc(WS_METHODS.runStepsDiff, (input: never) => {
      const { itemId } = input as RunStepDiffInput;
      asked.diffs.push(input);
      const number = list.steps.find((step) => step.itemId === itemId)?.number ?? 0;
      return Effect.succeed({ diff: DIFF, truncated: false, shownStep: number, fromStep: 0 });
    }),
    answerRpc(WS_METHODS.runStepsFile, () =>
      Effect.succeed({ state: "text", contents: 'export const name = "North ridge";\n' }),
    ),
    answerRpc(WS_METHODS.runStepsBranch, (input: never) => {
      asked.branches.push(input);
      return Effect.succeed({ threadId: (input as RunStepBranchInput).newThreadId });
    }),
    answerRpc(WS_METHODS.runStepsSearchSubscribe, () =>
      Stream.concat(Stream.make(search), Stream.never),
    ),
    answerRpc(WS_METHODS.runStepsSearchStart, (input: never) => {
      asked.searches.push(input);
      return Effect.succeed({ ...search, state: "preparing" });
    }),
  ];
  return {
    asked,
    [Symbol.dispose]: () => {
      for (const answer of answers) answer[Symbol.dispose]();
    },
  };
}
