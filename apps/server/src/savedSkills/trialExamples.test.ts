import { expect, it } from "@effect/vitest";

import { exampleOf, failedTests, findTest, symptomText, withoutTests } from "./trialExamples.ts";

it.each([
  [
    "vitest",
    " FAIL  src/sum.test.ts > sums > keeps the limit\nAssertionError: expected 6 to be 3 // Object.is equality\n\n- Expected\n",
    {
      name: "keeps the limit",
      message: "AssertionError: expected 6 to be 3 // Object.is equality",
    },
  ],
  [
    "node",
    "not ok 1 - keeps the limit\n  ---\n  expected: 3\n  actual: 6\n  ...\n",
    { name: "keeps the limit", message: "expected: 3\nactual: 6" },
  ],
  [
    "pytest",
    "FAILED tests/test_sum.py::test_keeps_limit[2] - assert 6 == 3\n1 failed in 0.1s\n",
    { name: "test_keeps_limit", message: "assert 6 == 3" },
  ],
  [
    "go",
    "--- FAIL: TestKeepsLimit (0.00s)\n    sum_test.go:9: got 6, want 3\nFAIL\n",
    { name: "TestKeepsLimit", message: "got 6, want 3" },
  ],
  [
    "cargo",
    "test sum::tests::keeps_limit ... FAILED\n\n---- sum::tests::keeps_limit stdout ----\nthread 'x' panicked at src/sum.rs:9:5:\nassertion `left == right` failed\n  left: 6\n right: 3\n",
    { name: "keeps_limit", message: "assertion `left == right` failed\nleft: 6\nright: 3" },
  ],
] as const)("reads the failed tests of %s without their files", (runner, output, failure) => {
  expect(failedTests(runner, output)).toEqual([failure]);
});

const python = `import pytest
from sums import total

LIMIT = 2


def items():
    return [1, 2, 3]


@pytest.mark.parametrize("limit", [LIMIT])
def test_keeps_limit(limit):
    # not as limit
    assert total(items(), limit) == 3


def test_empty():
    assert total([], 1) == 0
`;

it("takes a test out and shows it with the helpers it uses", () => {
  const block = findTest("tests/test_sum.py", python, "test_keeps_limit")!;
  const left = withoutTests("tests/test_sum.py", python, [block])!;
  expect(left).toContain("test_empty");
  expect(left).not.toContain("test_keeps_limit");
  const example = exampleOf(python, block, "test_keeps_limit")!;
  expect(example).toContain("LIMIT = 2");
  expect(example).toContain("return [1, 2, 3]");
  expect(example).toContain("parametrize");
  expect(example).toContain("def example(limit)");
  expect(example).not.toContain("test_");
  const text = symptomText([{ name: "test_keeps_limit", message: "assert 6 == 3", example }]);
  expect(text).toContain("Expected: keeps limit");
  expect(text).toContain("It reports: assert 6 == 3");
});

it("refuses a test that a reader could not run from the text", () => {
  const script = (before: string) =>
    `import { total as sum } from "./sum.ts";\n${before}it("adds", () => {\n  expect(sum([1])).toBe(1);\n});\n`;
  const show = (source: string) =>
    exampleOf(source, findTest("sum.test.ts", source, "adds")!, "adds");
  expect(show(script(""))).toBeUndefined();
  const plain = script("").replace("total as sum", "sum");
  expect(show(plain)).toContain("expect(sum([1])).toBe(1);");
  expect(show(plain.replace("it(", "beforeEach(() => start());\nit("))).toBeUndefined();
});
