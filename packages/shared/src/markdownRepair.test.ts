import { expect, it, vi } from "vite-plus/test";
import { repairAgentMarkdown } from "./markdownRepair.ts";

it.each([
  [
    "Intro\n| Name | Count |\n| --- | ---: |\n| A | 2 |",
    "Intro\n\n| Name | Count |\n| --- | ---: |\n| A | 2 |",
  ],
  ["##Result\n• item\n  • child", "## Result\n- item\n  - child"],
  ["# Title\\n\\n**Ready**", "# Title\n\n**Ready**"],
  ["\x1b[32m**Ready**\x1b[0m", "**Ready**"],
  ["```markdown\n# Result\n\n- Item\n```", "# Result\n\n- Item"],
  ["````markdown\n# Example\n\n```ts\nlet x = 1\n```\n````", "# Example\n\n```ts\nlet x = 1\n```"],
  ["    ```js\n    const x = 1\n    ```", "```js\nconst x = 1\n```"],
  ["```txt\n#hashtag\n• raw\n```", "```txt\n#hashtag\n• raw\n```"],
  ["C:\\new\\notes and `\\n`", "C:\\new\\notes and `\\n`"],
  ["#hashtag\n#42\nC#", "#hashtag\n#42\nC#"],
  ["# Title\\\\n\\\\n- item", "# Title\n\n- item"],
])("repairs confidently malformed model output (%#)", (source, expected) => {
  expect(repairAgentMarkdown(source)).toBe(expected);
});

it("closes only unfinished inline formatting in the streamed tail", () => {
  expect(repairAgentMarkdown("Working on **the file", true)).toBe("Working on **the file**");
  expect(repairAgentMarkdown("Working on **", true)).toBe("Working on ");
  expect(repairAgentMarkdown("Use `file", true)).toBe("Use `file`");
  expect(repairAgentMarkdown("Use [the file](https://", true)).toBe("Use the file");
  expect(repairAgentMarkdown("```js\nconst x = `test", true)).toBe("```js\nconst x = `test");
  expect(repairAgentMarkdown("Multiply 3 * 5", true)).toBe("Multiply 3 * 5");
});

it("preserves path escapes in code and complete reference links in a streamed tail", () => {
  expect(repairAgentMarkdown("# Title\\n\\nUse `C:\\new\\notes` here")).toBe(
    "# Title\n\nUse `C:\\new\\notes` here",
  );
  expect(repairAgentMarkdown("[guide]: https://example.org\n\nThe [guide]", true)).toBe(
    "[guide]: https://example.org\n\nThe [guide]",
  );
});

it("does bounded fence lookahead for malformed streamed Markdown", () => {
  const source = "    ```ts\n\n".repeat(2500);
  const slice = vi.spyOn(Array.prototype, "slice");
  let result: string;
  let lookahead: number;
  try {
    result = repairAgentMarkdown(source, true);
    lookahead = slice.mock.results.reduce(
      (total, { value }) => total + (Array.isArray(value) ? value.length : 0),
      0,
    );
  } finally {
    slice.mockRestore();
  }
  expect(result).toBe(source);
  expect(lookahead).toBeLessThan(source.length);
});
