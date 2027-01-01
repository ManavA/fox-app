import { expect, it } from "vite-plus/test";

import { noteText, withoutNote } from "./noteText";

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

it("takes only the saved part out of a message", () => {
  const rest = "word ".repeat(100);
  const long = `**First.** Second\none.\n\n**Then** ${rest}`;
  expect(withoutNote(long, noteText(long))).toBe(`**Then** ${rest}`);
  expect(withoutNote("**Deploy** with\n`make ship`\n", "Deploy with make ship")).toBe("");
});

it("keeps the message when the saved note says something else", () => {
  expect(withoutNote("Deploy with make ship", "Deploy with make")).toBe("ship");
  expect(withoutNote("Deploy with make ship", "Never deploy")).toBe("Deploy with make ship");
  expect(withoutNote("Deploy with make ship", "Dep")).toBe("Deploy with make ship");
});
