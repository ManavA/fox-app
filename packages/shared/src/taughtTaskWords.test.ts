import { expect, it } from "vite-plus/test";

import { keyWords } from "./taughtTaskWords.ts";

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
