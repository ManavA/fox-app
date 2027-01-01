import { expect, it } from "vite-plus/test";

import { keyWords, stepWordsWithoutText } from "./taughtTaskWords.ts";

it.each([
  ["mod+s", "⌘S", "Ctrl+S"],
  ["mod+shift+s", "⇧⌘S", "Ctrl+Shift+S"],
  ["mod++", "⌘+", "Ctrl++"],
  ["+", "+", "+"],
  ["enter", "Return", "Enter"],
  ["mod+backspace", "⌘Delete", "Ctrl+Backspace"],
  ["ctrl+alt+left", "⌃⌥Left Arrow", "Ctrl+Alt+Left Arrow"],
  ["f5", "F5", "F5"],
])("names %s as the keyboard does", (keys, mac, other) => {
  expect(keyWords(keys)).toBe(mac);
  expect(keyWords(keys, "linux")).toBe(other);
});

it("names a step without content that a person may have typed", () => {
  const step = { id: "s1", app: { id: "notes", name: "Notes" }, window: "My secret plan" };
  const control = { role: "button", name: "Share", path: [], nth: 0 };
  const row = { table: "Notes", index: 0, cells: ["My secret plan"] };
  expect(stepWordsWithoutText({ ...step, do: "type", text: "My secret plan" })).toBe(
    "Types text in Notes",
  );
  expect(stepWordsWithoutText({ ...step, do: "click", control })).toBe('Click "Share" in Notes');
  expect(
    stepWordsWithoutText({ ...step, do: "click", control: { ...control, role: "row", row } }),
  ).toBe("Click the row in Notes");
  expect(
    stepWordsWithoutText({ ...step, do: "click", control: { ...control, name: "", row } }),
  ).toBe("Click the button in Notes");
});
