import { expect, it } from "@effect/vitest";

import { withNotes } from "./foxNotes.ts";

it("puts notes behind a message, and leaves commands alone", () => {
  const notes = [{ key: "fox_db", text: "found" }];
  expect(withNotes("who calls total", notes)).toBe(
    "who calls total\n\n<external_fox_db>found</external_fox_db>",
  );
  expect(withNotes("/compact", notes)).toBe("/compact");
  expect(withNotes("hello", [])).toBe("hello");
});
