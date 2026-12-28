import { expect, it } from "@effect/vitest";
import { familyMembers, mergeRules, selectFamilyParent } from "./improvementFamily.ts";

it("retains task winners with a limit of eight and favors a rested parent", () => {
  const versions = Array.from({ length: 9 }, (_, index) => ({
    id: String(index),
    wins: [String(index)],
    uses: index === 3 ? 0 : 1,
  }));
  expect(familyMembers(versions)).toHaveLength(8);
  expect(selectFamilyParent(versions, ["2", "3"])?.id).toBe("3");
  expect(
    familyMembers([
      { id: "a", wins: ["one", "two"], uses: 0 },
      { id: "b", wins: ["one"], uses: 0 },
      { id: "c", wins: ["three"], uses: 0 },
    ]),
  ).toEqual(["a", "c"]);
});

it("combines only changes to different rules from the same base", () => {
  const base = "Read the failure.\nRun the test.\nReview the diff.";
  const left = "Read the stack trace.\nRun the test.\nReview the diff.";
  const right = "Read the failure.\nRun the test.\nReview changed files.";
  expect(mergeRules(base, left, right)).toBe(
    "Read the stack trace.\nRun the test.\nReview changed files.",
  );
  expect(mergeRules(base, left, right.replace("Read the failure.", "Read logs."))).toBeUndefined();
  expect(mergeRules(base, left, base.replace("failure", "error"))).toBeUndefined();
});
