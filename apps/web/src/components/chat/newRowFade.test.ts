import { expect, it } from "vite-plus/test";

import { rowsAddedAtEnd } from "./newRowFade";

const row = (id: string, kind = "message") => ({ id, kind });

it("finds rows added at the end, above the working line", () => {
  const before = [row("a"), row("b"), row("w", "working")];
  expect(rowsAddedAtEnd(before, [row("a"), row("b"), row("c"), row("w", "working")])).toEqual([
    "c",
  ]);
  expect(rowsAddedAtEnd(before, before)).toEqual([]);
});

it("ignores older rows loaded above and a list that was replaced", () => {
  expect(rowsAddedAtEnd([row("b")], [row("a"), row("b")])).toEqual([]);
  expect(rowsAddedAtEnd([row("a")], [row("x"), row("y")])).toEqual([]);
  expect(rowsAddedAtEnd([], [row("x")])).toEqual([]);
});
