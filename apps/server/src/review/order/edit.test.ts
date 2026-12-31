import { assert, describe, it } from "vite-plus/test";

import { applyRuns } from "./edit.ts";

const run = (
  at: number,
  find: Array<string>,
  put: Array<string>,
  above: string | null,
  below: string | null,
) => ({
  at,
  find,
  put,
  above,
  below,
});

describe("applyRuns", () => {
  it("changes two places and answers with the edit that takes both back", () => {
    const text = "a\nb\nc\nd\n";
    const edited = applyRuns(text, [
      run(2, ["b"], ["x", "y"], "a", "c"),
      run(4, ["d"], [], "c", ""),
    ]);
    assert.strictEqual(edited?.text, "a\nx\ny\nc\n");
    assert.strictEqual(applyRuns(edited!.text, edited!.inverse)?.text, text);
  });

  it("follows lines that moved and keeps Windows line ends", () => {
    const edited = applyRuns("new\r\na\r\nb\r\n", [run(1, ["a"], ["z"], "new", "b")]);
    assert.strictEqual(edited?.text, "new\r\nz\r\nb\r\n");
  });

  it("refuses text that is gone or stands in two places", () => {
    assert.strictEqual(applyRuns("a\nq\nc\n", [run(2, ["b"], [], "a", "c")]), null);
    assert.strictEqual(applyRuns("0\na\nb\nc\na\nb\nc\n", [run(2, ["b"], [], "a", "c")]), null);
  });

  it("does not put removed lines back where the lines around them differ", () => {
    assert.strictEqual(applyRuns("a\nq\n", [run(2, [], ["b"], "a", "c")]), null);
  });
});
