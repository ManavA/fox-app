import { describe, expect, it } from "vite-plus/test";

import { commandSyntaxRanges } from "./commandSyntax.ts";

describe("shell command highlighting", () => {
  it("identifies command roles without changing original spelling", () => {
    const code = "  git diff --stat './src/my file.ts' 2>>errors.log | rg -n 'failure'\r\n";
    expect(
      commandSyntaxRanges(code).map(({ start, end, role }) => [code.slice(start, end), role]),
    ).toEqual([
      ["git", "heading"],
      ["diff", "subcommand"],
      ["--stat", "flag"],
      ["'./src/my file.ts'", "path"],
      ["2>>", "redirect"],
      ["errors.log", "path"],
      ["rg", "heading"],
      ["-n", "flag"],
      ["'failure'", "string"],
    ]);
  });
});

it("colors numbers, variables and quoted arguments by role", () => {
  const code = "run '$literal' \"$HOME\" 42";
  expect(
    commandSyntaxRanges(code).map(({ start, end, role }) => [code.slice(start, end), role]),
  ).toEqual([
    ["run", "heading"],
    ["'$literal'", "string"],
    ["$HOME", "variable"],
    ["42", "number"],
  ]);
});

it("highlights recognizable jq and sed syntax in mapped shell arguments", () => {
  const cases = [
    [
      `jq --arg key current '.items[] | select(.id == $key)' data.json`,
      [
        [".items", "property"],
        ["select", "keyword"],
        [".id", "property"],
        ["$key", "variable"],
      ],
    ],
    [
      `sed -n '1,3p' input.txt`,
      [
        ["1", "number"],
        ["3", "number"],
        ["p", "keyword"],
      ],
    ],
  ] as const;
  for (const [code, expected] of cases) {
    const ranges = commandSyntaxRanges(code).filter(
      ({ role }) =>
        role === "property" || role === "keyword" || role === "variable" || role === "number",
    );
    expect(ranges.map(({ start, end, role }) => [code.slice(start, end), role])).toEqual(expected);
  }
});
