import { workflowQuestionKey, type WorkflowQuestion } from "@t3tools/contracts/workflow";
import { expect, it } from "vite-plus/test";

import { newQuestions } from "./workflowNotifications.logic";

const question = (name: string, request: WorkflowQuestion["request"]): WorkflowQuestion => ({
  runId: "run-1",
  name,
  request,
  askedAt: "2026-12-01T00:00:00.000Z",
  thread: null,
});

it("only questions asked since the last snapshot alert, and none when the app starts", () => {
  const old = question("found 1", { title: "Shoes is $48 now." });
  const fresh = question("found 2", { title: "Shoes is $45 now." });
  const snapshot = { runs: [], questions: [old, fresh] };
  expect(newQuestions(undefined, snapshot)).toEqual([]);
  expect(newQuestions(new Set([workflowQuestionKey(old)]), snapshot)).toEqual([
    { question: fresh, text: "Shoes is $45 now.", runTitle: null, watched: false },
  ]);
  expect(newQuestions(new Set(snapshot.questions.map(workflowQuestionKey)), snapshot)).toEqual([]);
});
