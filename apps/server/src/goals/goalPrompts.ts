import type { Goal, GoalCheckResult } from "@t3tools/contracts/goal";

import { checkName } from "./GoalChecks.ts";

const fenced = (text: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/gu)].map(([ticks]) => ticks.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
};

const OUTCOME = {
  passed: "passed",
  failed: "failed",
  "timed-out":
    "took longer than 15 minutes and was stopped. That does not say that your change is wrong. Look for what hangs or is slow",
  "cannot-run": "could not run",
} satisfies Record<GoalCheckResult["status"], string>;

const resultLines = (results: ReadonlyArray<GoalCheckResult>) =>
  results
    .map(({ check, status, output }) =>
      status === "passed" || output === ""
        ? `- ${checkName(check)}: ${OUTCOME[status]}`
        : `- ${checkName(check)}: ${OUTCOME[status]}\n\n${fenced(output.slice(-4_000))}`,
    )
    .join("\n");

const listed = (files: ReadonlyArray<string>, most: number) =>
  files.length <= most
    ? files.join(", ")
    : `${files.slice(0, most).join(", ")} and ${files.length - most} more`;

const RULES =
  "Fox runs the checks itself after each of your turns, and only the user can change them. Fix the cause, not the check. If a test itself is wrong, say why before you change it. If you need an answer from the user, first finish all work that does not depend on it, then ask.";

export type Approach = "continue" | "other-approach" | "other-agent";

export const continuePrompt = (input: {
  readonly goal: Goal;
  readonly results: ReadonlyArray<GoalCheckResult>;
  readonly objection: string | null;
  readonly failure: string | null;
  readonly approach: Approach;
  readonly changed: ReadonlyArray<string>;
}) => {
  const { goal, results, objection, failure, approach, changed } = input;
  return [
    approach === "other-agent"
      ? "You take over this goal from another agent that made no progress. Its changes are in the working folder. Look at the cause yourself before you go on."
      : "The goal is not reached yet. Go on.",
    `Goal: ${goal.text}`,
    ...(failure === null ? [] : [`The last turn ended with an error: ${failure}`]),
    ...(results.length === 0
      ? []
      : [`What Fox checked after the last turn:\n\n${resultLines(results)}`]),
    ...(objection === null
      ? []
      : [`Another agent looked at the change and says what is missing:\n\n${fenced(objection)}`]),
    ...(approach === "other-agent" && changed.length > 0
      ? [`Changed so far: ${listed(changed, 40)}`]
      : []),
    ...(approach === "other-approach"
      ? [
          "The result was the same as before, so what you tried does not work. Name the assumption that must be wrong, then try one different approach.",
        ]
      : []),
    RULES,
  ].join("\n\n");
};

export const reviewPrompt = (input: {
  readonly goal: Goal;
  readonly results: ReadonlyArray<GoalCheckResult>;
  readonly base: string | null;
  readonly changed: ReadonlyArray<string>;
}) => {
  const { goal, results, base, changed } = input;
  return [
    "Judge whether this goal is reached. Only read: change no files, install nothing, and do not run tests or builds.",
    `Goal:\n\n${fenced(goal.text)}`,
    base === null
      ? "The folder is not a Git repository, so read the files the goal is about."
      : `See the change with \`git diff ${base}\`. New files are not in that output, so read them. Changed files: ${changed.length === 0 ? "none" : listed(changed, 80)}`,
    results.length === 0
      ? "Nobody ran a check. Judge only from what you can see in the files."
      : `Fox ran these checks just now:\n\n${resultLines(results)}`,
    ...(goal.editedTests.length === 0
      ? []
      : [
          `These tests or check settings changed too: ${listed(goal.editedTests, 40)}. Look whether they still prove the goal, or were made weaker so that they pass.`,
        ]),
    ...(goal.easierTests === undefined || goal.easierTests.length === 0
      ? []
      : [
          `These lines look easier to pass than before:\n\n${fenced(goal.easierTests.map(({ file, line }) => `${file}: ${line}`).join("\n"))}`,
        ]),
    "Say it is not reached only for something the goal asks for that is missing, wrong or faked. Style and extra ideas do not count.",
    "End with exactly one line: Goal reached, or Goal not reached: and what is missing in one or two sentences.",
  ].join("\n\n");
};

/** The reviewer's last verdict line. Null when it gave none. */
export const readVerdict = (
  text: string,
): { readonly verdict: "reached" | "not-reached"; readonly text: string } | null => {
  const lines = text.trim().split(/\r?\n/u);
  let isLast = true;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!.replace(/^[\s*_#>`-]+|[\s*_`]+$/gu, "");
    const missing = /^GOAL NOT REACHED\b[\s:*_.-]*(.*)$/iu.exec(line);
    if (missing) {
      const said = [missing[1] ?? "", ...lines.slice(index + 1)].join("\n").trim();
      const before = lines.slice(0, index).join("\n").trim();
      return { verdict: "not-reached", text: (said || before.slice(-1_500)).slice(0, 2_000) };
    }
    // After a "reached" line the judge went on, so that line is not its last word.
    if (isLast && /^GOAL REACHED\b[\s.!*_]*$/iu.test(line)) {
      return { verdict: "reached", text: lines.slice(0, index).join("\n").trim().slice(-2_000) };
    }
    if (line !== "") isLast = false;
  }
  return null;
};
