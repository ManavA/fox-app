import type { ReviewPart } from "@t3tools/contracts/reviewOrder";
import { assert, describe, it } from "vite-plus/test";

import {
  nextOpenPart,
  reviewProgress,
  reviewQueue,
  reviewSections,
  reviewStep,
  shownPart,
} from "./reviewOrder.ts";

const part = (id: string, fields: Partial<ReviewPart> = {}): ReviewPart => ({
  id,
  path: `${id}.ts`,
  startLine: 1,
  endLine: 2,
  kind: "behaviour",
  group: "other",
  reasons: [],
  additions: 1,
  deletions: 0,
  patch: "",
  untouchedCallers: [],
  tests: [],
  usuallyChangesWith: [],
  looked: false,
  canUndo: true,
  ...fields,
});
const PARTS = [
  part("a", { group: "first" }),
  part("b", { group: "follows", follows: "a", looked: true }),
  part("c"),
  part("d", { group: "mechanical" }),
];

describe("review order", () => {
  it("keeps what follows under its cause and mechanical parts apart", () => {
    assert.deepStrictEqual(
      reviewSections(PARTS).map(({ group, parts }) => [group, parts.map(({ id }) => id)]),
      [
        ["first", ["a", "b"]],
        ["other", ["c"]],
        ["mechanical", ["d"]],
      ],
    );
    assert.deepStrictEqual(reviewProgress(reviewQueue(PARTS)), { looked: 1, total: 3 });
  });

  it("steps through the parts and finds the next open one", () => {
    const queue = reviewQueue(PARTS);
    assert.strictEqual(reviewStep(queue, "a", 1)?.id, "b");
    assert.strictEqual(reviewStep(queue, "a", -1), null);
    assert.strictEqual(nextOpenPart(queue, "a")?.id, "c");
    assert.strictEqual(nextOpenPart(queue, "c")?.id, "a");
    assert.strictEqual(nextOpenPart([part("x")], "x"), null);
  });

  it("stays at the place of a part that an edit changed", () => {
    const edited = [
      part("n1", { path: "a.ts", symbol: "one" }),
      part("n2", { path: "a.ts", symbol: "two", startLine: 40 }),
    ];
    const chosen = part("old", { path: "a.ts", symbol: "two", startLine: 38 });
    assert.strictEqual(shownPart(edited, chosen)?.id, "n2");
    assert.strictEqual(shownPart(PARTS, null)?.id, "a");
    assert.strictEqual(shownPart([], chosen), null);
  });
});
