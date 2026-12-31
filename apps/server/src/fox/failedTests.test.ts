import { assert, it } from "@effect/vitest";

import { readFailedTests } from "./failedTests.ts";

it("reads the name and line of each failed test, and nothing from a run that passed", () => {
  assert.deepEqual(
    readFailedTests(
      [
        " ✓ src/a.test.ts (3 tests) 12ms",
        "\u001b[31m FAIL \u001b[0m src/payments/retry.test.ts > retry > stops after five attempts",
        "AssertionError: expected 6 to be 5",
        " ❯ src/payments/retry.test.ts:22:18",
      ].join("\n"),
    ),
    [{ name: "stops after five attempts", path: "src/payments/retry.test.ts", line: 22 }],
  );
  assert.deepEqual(readFailedTests(" ✓ src/a.test.ts:4 (3 tests) 12ms"), []);
});
