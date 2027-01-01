import { parsePatchFiles } from "@pierre/diffs";
import { assert, describe, it } from "vite-plus/test";

import { blockAt, blockLines, changedBlocks } from "./changedBlocks";

const blocksOf = (patch: string) => changedBlocks(parsePatchFiles(patch)[0]!.files[0]!);
const head = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n";

describe("changedBlocks", () => {
  it("numbers each block as Git does", () => {
    const blocks = blocksOf(
      `${head}@@ -3,5 +3,5 @@\n one\n-two\n+TWO\n+more\n three\n-four\n five\n`,
    );
    assert.deepStrictEqual(blocks, [
      { newStart: 4, oldStart: 4, removed: ["two"], added: ["TWO", "more"] },
      { newStart: 7, oldStart: 6, removed: ["four"], added: [] },
    ]);
    assert.deepStrictEqual(blockLines(blocks[0]!), [4, 5]);
    assert.deepStrictEqual(blockLines(blocks[1]!), [6, 6]);
    assert.strictEqual(blockAt(blocks, { side: "additions", line: 5 }), blocks[0]);
    assert.strictEqual(blockAt(blocks, { side: "deletions", line: 6 }), blocks[1]);
    assert.strictEqual(blockAt(blocks, { side: "additions", line: 7 }), null);
  });

  it("numbers a new file from one", () => {
    const [block] = blocksOf(
      "diff --git a/n.ts b/n.ts\nnew file mode 100644\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1,2 @@\n+a\n+b\n",
    );
    assert.deepStrictEqual(block, { newStart: 1, oldStart: 1, removed: [], added: ["a", "b"] });
  });
});
