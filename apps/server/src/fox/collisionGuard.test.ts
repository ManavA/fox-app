import { describe, expect, it } from "vite-plus/test";

import { findClashes, type ChangedCode } from "./collisionGuard.ts";

const target = { path: "src/lib.ts", symbol: "calculate", before: "return 1", after: "return 2" };
const otherEdit = { ...target, after: "return 3" };
const fallback = { ...target, symbol: undefined, range: { start: 4, end: 6 } };
const caller = {
  path: "src/use.ts",
  symbol: "run",
  before: "",
  after: "calculate(2)",
  calls: [{ path: target.path, symbol: target.symbol }],
};

describe("findClashes", () => {
  it.each<{
    name: string;
    left: ReadonlyArray<ChangedCode>;
    right: ReadonlyArray<ChangedCode>;
    kinds: ReadonlyArray<string>;
  }>([
    { name: "the same function", left: [target], right: [otherEdit], kinds: ["both"] },
    {
      name: "different functions in one file",
      left: [target],
      right: [{ ...otherEdit, symbol: "format" }],
      kinds: [],
    },
    { name: "identical edits", left: [target], right: [target], kinds: [] },
    {
      name: "formatting changes",
      left: [{ ...target, after: "return  1" }],
      right: [otherEdit],
      kinds: [],
    },
    {
      name: "JavaScript quote style and optional statement punctuation",
      left: [{ ...target, before: 'return "hello";', after: "return 'hello'" }],
      right: [otherEdit],
      kinds: [],
    },
    {
      name: "changes to whitespace inside a string",
      left: [{ ...target, before: 'return "a b"', after: 'return "ab"' }],
      right: [otherEdit],
      kinds: ["both"],
    },
    {
      name: "overlapping lines",
      left: [fallback],
      right: [{ ...fallback, ...otherEdit, symbol: undefined, range: { start: 6, end: 8 } }],
      kinds: ["both"],
    },
    {
      name: "separate lines",
      left: [fallback],
      right: [{ ...fallback, ...otherEdit, symbol: undefined, range: { start: 7, end: 8 } }],
      kinds: [],
    },
    {
      name: "a changed caller of a changed signature",
      left: [{ ...target, breaksCallers: true }],
      right: [caller],
      kinds: ["caller"],
    },
    { name: "a changed caller of a changed body", left: [target], right: [caller], kinds: [] },
    {
      name: "the same callee name in another file",
      left: [{ ...target, breaksCallers: true }],
      right: [{ ...caller, calls: [{ path: "src/other.ts", symbol: target.symbol }] }],
      kinds: [],
    },
    {
      name: "the changed signature on the second side",
      left: [caller],
      right: [{ ...target, breaksCallers: true }],
      kinds: ["caller"],
    },
  ])("checks $name", ({ left, right, kinds }) => {
    expect(findClashes(left, right).map(({ kind }) => kind)).toEqual(kinds);
  });
});
