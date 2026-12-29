import type { SkillImprovementView } from "@t3tools/contracts/savedSkills";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { skillLearningPage } from "./savedSkills.ts";

type Rule = NonNullable<SkillImprovementView["lessons"]>[number];
const suggested: Rule = {
  id: "abc123456789012345678901",
  project: "App",
  text: "If npm test fails, fix the reported error before running it again.",
  effect: "insufficient",
  disabled: false,
  on: false,
  uses: { given: 0, givenFailures: 0, heldOut: 0, heldOutFailures: 0 },
};
const page = (view: Partial<SkillImprovementView>) =>
  skillLearningPage({ mode: "ask", entries: [], ...view }, mSource);
const rows = (rule: Partial<Rule>) => {
  const { groups, advanced } = page({ lessons: [{ ...suggested, ...rule }] });
  return [...groups, ...advanced.groups].map(({ title, rows }) => ({
    title,
    lines: rows.flatMap(({ lines }) => lines.slice(1)),
    acts: rows.flatMap(({ acts }) => acts.map(({ label, action }) => [label, action])),
  }));
};

it("moves a rule from suggested to in use to removed", () => {
  expect(rows({})).toEqual([
    {
      title: "Suggested rules",
      lines: ["Not tested"],
      acts: [
        ["Use it", "use-lesson"],
        ["Forget", "disable-lesson"],
      ],
    },
  ]);
  expect(
    rows({ on: true, uses: { given: 2, givenFailures: 1, heldOut: 1, heldOutFailures: 1 } }),
  ).toEqual([
    {
      title: "Rules in use",
      lines: ["Not tested", "Chats that used it and ran the check: 2", "Too early to tell"],
      acts: [["Undo", "disable-lesson"]],
    },
  ]);
  expect(
    rows({
      on: true,
      effect: "helped",
      uses: { given: 5, givenFailures: 1, heldOut: 3, heldOutFailures: 2 },
    })[0]!.lines,
  ).toContain("The check failed in 1 of 5 chats with it, and in 2 of 3 without it.");
  expect(rows({ disabled: true })).toEqual([
    {
      title: "Removed rules",
      lines: [],
      acts: [
        ["Use it", "use-lesson"],
        ["Clear", "forget-lesson"],
      ],
    },
  ]);
  expect(rows({ disabled: true, effect: "harmful" })[0]).toMatchObject({
    title: "Turned off by Fox",
  });
});

it("says one sentence when there is nothing, and keeps a rule in reach while learning is off", () => {
  const empty = page({ mode: "off" });
  expect(empty.empty).toBeDefined();
  expect(empty.advanced.shown).toBe(false);
  const off = page({ mode: "off", lessons: [{ ...suggested, on: true }] });
  expect(off.empty).toBeUndefined();
  expect(off.groups[0]!.rows[0]!.acts[0]!.label).toBe("Undo");
});

it("shows the count of past tasks, and automatic as on", () => {
  const tests = {
    allowed: true,
    improveWriter: false,
    local: false,
    minutesPerRun: 5,
    runsPerWeek: 40,
    usedThisWeek: 0,
  };
  expect(page({ tests }).advanced.pastTasks).toBe("Fox has not counted tasks to test with yet.");
  const counted = page({ mode: "automatic", tests: { ...tests, pastTasks: 3 } });
  expect(counted.advanced.pastTasks).toContain("3 from past work");
  expect(counted.toggle).toMatchObject({ on: true, input: { mode: "off" } });
});
