import { expect, it } from "vite-plus/test";

import { noteText } from "./noteText";

it("keeps a short message as one plain line", () => {
  expect(noteText("**Deploy** with\n\n`make ship`")).toBe("Deploy with make ship");
});

it("cuts a long message after its last full sentence", () => {
  const long = `First. Second one. ${"word ".repeat(100)}`;
  expect(noteText(long)).toBe("First. Second one.");
});

it("cuts between words when no sentence ends in time", () => {
  const text = noteText("word ".repeat(100));
  expect(text.length).toBeLessThanOrEqual(360);
  expect(text.endsWith("word")).toBe(true);
});
