import {
  type WorkflowQuestion,
  workflowQuestionKey,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts/workflow";

export interface NewQuestion {
  readonly question: WorkflowQuestion;
  readonly text: string;
  /** It tells of a watched page, so it is news more than a question. */
  readonly watched: boolean;
}

/** The questions asked since `known`, with what each one asks. The first snapshot has none. */
export function newQuestions(
  known: ReadonlySet<string> | undefined,
  snapshot: Pick<WorkflowRunsSnapshot, "runs" | "questions">,
): ReadonlyArray<NewQuestion> {
  if (known === undefined) return [];
  return snapshot.questions
    .filter((question) => !known.has(workflowQuestionKey(question)))
    .map((question) => {
      const { request } = question;
      const title =
        typeof request === "object" && request !== null && "title" in request
          ? request.title
          : null;
      const run = snapshot.runs.find((listed) => listed.runId === question.runId);
      return {
        question,
        text: typeof title === "string" ? title : (run?.title ?? ""),
        watched: run?.workflow === "watch-page" && question.kind === "found",
      };
    });
}
