import { expect, it } from "vite-plus/test";

import { changedCode } from "./collisionChanges.ts";
import { findClashes } from "./collisionGuard.ts";

it.each([
  {
    path: "src/lib.ts",
    base: "export function value(x: number) {\n  return x;\n}\nexport function display() {\n  return value(1);\n}\n",
    body: "  return x + 1;",
    signature: "export function value(x: number, y: number) {",
    caller: "  return value(2);",
  },
  {
    path: "src/lib.rs",
    base: "pub fn value(x: i32) -> i32 {\n    x\n}\npub fn display() -> i32 {\n    value(1)\n}\n",
    body: "    x + 1",
    signature: "pub fn value(x: i32, y: i32) -> i32 {",
    caller: "    value(2)",
  },
])(
  "matches edits at different lines of a function in $path",
  ({ path, base, body, signature, caller }) => {
    const change = (index: number, replacement: string) => {
      const lines = base.split("\n");
      const original = lines[index]!;
      lines[index] = replacement;
      const line = index + 1;
      return changedCode(path, base, lines.join("\n"), [
        {
          start: line,
          count: 1,
          newStart: line,
          newCount: 1,
          before: original,
          after: replacement,
        },
      ]);
    };
    expect(findClashes(change(1, body), change(0, signature)).map(({ kind }) => kind)).toEqual([
      "both",
    ]);
    expect(findClashes(change(1, body), change(4, caller))).toEqual([]);
    expect(findClashes(change(0, signature), change(4, caller)).map(({ kind }) => kind)).toEqual([
      "caller",
    ]);
  },
);

it("leaves edits to different nested functions independent", () => {
  const path = "nested.ts";
  const base =
    "function outer() {\n  function first() {\n    return 1;\n  }\n  function second() {\n    return 2;\n  }\n}\n";
  const edit = (line: number, before: string, after: string) =>
    changedCode(path, base, base.replace(before, after), [
      {
        start: line,
        count: 1,
        newStart: line,
        newCount: 1,
        before,
        after,
      },
    ]);
  expect(findClashes(edit(3, "return 1", "return 3"), edit(6, "return 2", "return 4"))).toEqual([]);
});

it("shares a symbol across a TypeScript arrow declaration and its body", () => {
  const path = "arrow.ts";
  const base = "export const total = (x: number) => {\n  return x;\n};\n";
  const signature = "export const total = (x: number, y: number) => {";
  const signatureChange = changedCode(path, base, base.replace(base.split("\n")[0]!, signature), [
    {
      start: 1,
      count: 1,
      newStart: 1,
      newCount: 1,
      before: base.split("\n")[0]!,
      after: signature,
    },
  ]);
  const body = changedCode(path, base, base.replace("return x", "return x + 1"), [
    {
      start: 2,
      count: 1,
      newStart: 2,
      newCount: 1,
      before: "return x",
      after: "return x + 1",
    },
  ]);
  expect(findClashes(signatureChange, body).map(({ kind }) => kind)).toEqual(["both"]);
});

it("ignores a function already integrated into the main checkout", () => {
  const base = "function a() { return 0; }\nfunction b() { return 0; }\n";
  const main = "function a() { return 1; }\nfunction b() { return 0; }\n";
  const worker = "function a() { return 1; }\nfunction b() { return 2; }\n";
  const hunks = [{ start: 1, count: 2, newStart: 1, newCount: 2, before: base, after: worker }];
  expect(changedCode("a.ts", base, worker, hunks, main).map(({ symbol }) => symbol)).toEqual(["b"]);
});

it("does not mistake a string or a shadowed import for a call", () => {
  const after =
    "import { parse } from './parse';\nfunction report(parse: () => number) {\n  return 'parse(' + parse();\n}\n";
  const caller = changedCode("src/report.ts", "", after, [
    { start: 0, count: 0, newStart: 1, newCount: 4, before: "", after },
  ]);
  expect(
    findClashes(
      [
        {
          path: "src/parse.ts",
          symbol: "parse",
          before: "parse(x)",
          after: "parse(x, y)",
          breaksCallers: true,
        },
      ],
      caller,
    ),
  ).toEqual([]);
});

it("matches two edits to one TypeScript class method independently of its neighbors", () => {
  const path = "counter.ts";
  const base =
    "class Counter {\n  current(n: number) {\n    return n;\n  }\n  reset() {\n    return 0;\n  }\n}\n";
  const edit = (line: number, before: string, after: string) =>
    changedCode(path, base, base.replace(before, after), [
      {
        start: line,
        count: 1,
        newStart: line,
        newCount: 1,
        before,
        after,
      },
    ]);
  const signature = edit(2, "n: number", "n: number, step: number");
  expect(
    findClashes(signature, edit(3, "return n", "return n + 1")).map(({ target }) => target.symbol),
  ).toEqual(["Counter.current"]);
  expect(findClashes(signature, edit(6, "return 0", "return 1"))).toEqual([]);
});

it("keeps a top-level edit next to a function inside the same hunk", () => {
  const path = "flags.ts";
  const base = "const enabled = false;\nfunction value() { return 1; }\n";
  const leftText = "const enabled = true;\nfunction value() { return 2; }\n";
  const rightText = "const enabled = getFlag();\nfunction value() { return 1; }\n";
  const left = changedCode(path, base, leftText, [
    {
      start: 1,
      count: 2,
      newStart: 1,
      newCount: 2,
      before: base.trimEnd(),
      after: leftText.trimEnd(),
    },
  ]);
  const right = changedCode(path, base, rightText, [
    {
      start: 1,
      count: 1,
      newStart: 1,
      newCount: 1,
      before: base.split("\n")[0]!,
      after: rightText.split("\n")[0]!,
    },
  ]);
  expect(findClashes(left, right).map(({ target }) => target.range)).toEqual([
    { start: 1, end: 1 },
  ]);
});

it("omits an upstreamed top-level hunk and keeps a separate unmerged edit", () => {
  const path = "flags.ts";
  const base = "const flag = 0;\n\nconst limit = 10;\n";
  const integrated = "const flag = 1;\n\nconst limit = 10;\n";
  const worker = "const flag = 1;\n\nconst limit = 20;\n";
  const edits = changedCode(
    path,
    base,
    worker,
    [
      {
        start: 1,
        count: 1,
        newStart: 1,
        newCount: 1,
        before: "const flag = 0;",
        after: "const flag = 1;",
      },
      {
        start: 3,
        count: 1,
        newStart: 3,
        newCount: 1,
        before: "const limit = 10;",
        after: "const limit = 20;",
      },
    ],
    integrated,
  );
  expect(edits.map(({ range, after }) => ({ range, after }))).toEqual([
    { range: { start: 3, end: 3 }, after: "const limit = 20;" },
  ]);
});
