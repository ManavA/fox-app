import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { closeSteps, openSteps, showStep, useStepsStore } from "./steps/stepsStore";
import { showThreadMoment, useThreadMomentStore } from "./threadMomentStore";

it("lets go of the step the bar holds when a moment is asked for", () => {
  const threadId = ThreadId.make("thread");
  const runId = RunId.make("run");
  const threadRef = { environmentId: EnvironmentId.make("computer"), threadId };
  openSteps(threadRef, threadId, runId);
  showStep(TurnItemId.make("step"));

  showThreadMoment(threadRef, { entryId: "moment", runId });

  expect(useStepsStore.getState().open).toMatchObject({ target: { runId }, itemId: null });
  expect(useThreadMomentStore.getState().moment?.entryId).toBe("moment");
  closeSteps();
});
