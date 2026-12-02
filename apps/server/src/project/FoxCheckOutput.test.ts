import { describe, expect, it } from "vite-plus/test";

import { parseFoxCheck } from "./FoxCheckOutput.ts";

describe("fox check output", () => {
  it.each([
    "the diff changes no function signature",
    "the changed definitions have no certain callers",
    "all 2 certain callers of the changed definitions are in the diff",
  ])("reports clean when %s", (summary) => {
    expect(parseFoxCheck(0, `fox check: ok; ${summary}\n`, "")).toEqual({
      status: "clean",
      callers: [],
      omitted: 0,
    });
  });

  it("returns only certain misses and accounts for the CLI row cap", () => {
    const stdout = [
      "fox check: 3 of 4 certain callers of the changed definitions are not in the diff",
      "changed: send src/send.ts:8",
      "  src/with spaces.ts:12 dispatch c:6 calls send, cancel",
      "  +2 more",
      "guessed callers not in the diff (not blocking; confirm the ones that matter):",
      "  src/other.ts:25 forward calls send",
    ].join("\n");
    expect(parseFoxCheck(3, stdout, "")).toEqual({
      status: "misses",
      callers: [
        { path: "src/with spaces.ts", line: 12, caller: "dispatch", target: "send, cancel" },
      ],
      omitted: 2,
    });
  });

  it.each([
    [1, "", "fox: project not indexed; run `fox index` first\n", "unindexed"],
    [1, "", "fox: cannot inspect pending diff\n", "error"],
    [0, "{malformed}", "", "error"],
    [
      3,
      "fox check: 2 of 2 certain callers of the changed definitions are not in the diff\n",
      "",
      "error",
    ],
  ] as const)("classifies exit %s with output %j and error %j", (code, stdout, stderr, status) => {
    expect(parseFoxCheck(code, stdout, stderr)).toEqual({ status, callers: [], omitted: 0 });
  });
});
