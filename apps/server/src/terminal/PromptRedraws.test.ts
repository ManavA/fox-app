import { expect, it } from "vite-plus/test";

import { fitPromptsToAnyWidth, withoutIdlePrompt } from "./PromptRedraws.ts";

const reset = "\x1b[?25h\x1b[>4m";
const clear = "\x1b[0m\x1b[27m\x1b[24m\x1b[J";
const drawn = "\x1b]133;P;k=i;redraw=0\x07person@computer invoice-demo % \x1b]133;B\x07";
const prompt = `\x1b]133;A;redraw=0\x07\r${clear}${drawn}\x1b[K\x1b[?2004h`;
const ran = (text: string) =>
  `${prompt}echo ${text}\x1b[?2004l\r\r\n\x1b]133;C\x07${text}\r\n\x1b]133;D;0\x07`;
const redraw = (rows: number) => `\r\r${"\x1b[A".repeat(rows)}${clear}${drawn}`;

it("keeps the output above a prompt that was drawn again at another width", () => {
  const history = ran("one") + ran("two") + prompt + redraw(2) + redraw(1) + redraw(1) + redraw(0);
  expect(fitPromptsToAnyWidth(history)).toBe(
    `${ran("one")}${ran("two")}\x1b]133;A;redraw=0\x07\r${clear}${drawn}`,
  );
});

it("keeps the text typed at the last drawing", () => {
  const history = `${ran("one")}${prompt}git st${redraw(1)}git st\r\n\x1b]133;C\x07clean\r\n`;
  const settled = fitPromptsToAnyWidth(history);
  expect(settled).not.toContain("\x1b[A");
  expect(settled.split("git st")).toHaveLength(2);
  expect(settled).toContain("clean");
});

it("keeps a report that was printed between two drawings", () => {
  const history = `${ran("one")}${prompt}\r\n[1]  + done  sleep 1\r\n\r${clear}${drawn}`;
  expect(fitPromptsToAnyWidth(history)).toBe(history);
});

it("keeps a command that filled its row exactly", () => {
  const typed = (end: string) => `${prompt}echo direct \r\x1b[K\x1b[K${end}`;
  const end = "\r\r\n\x1b]133;C\x07direct\r\n";
  expect(fitPromptsToAnyWidth(typed(end))).toBe(`${prompt}echo direct\x1b[K\x1b[K${end}`);
  // The shell still counts the rows of a line that is being typed.
  expect(fitPromptsToAnyWidth(typed(""))).toBe(typed(""));
});

it("leaves history without prompt marks alone", () => {
  const history = `one\r\n$ \r\x1b[A\x1b[J$ two`;
  expect(fitPromptsToAnyWidth(history)).toBe(history);
});

it("drops the waiting prompts of earlier starts", () => {
  expect(withoutIdlePrompt(ran("one") + prompt + reset + prompt, reset)).toBe(ran("one"));
  expect(withoutIdlePrompt(ran("one"), reset)).toBe(ran("one"));
  const typed = `${ran("one")}${prompt}rm -r`;
  expect(withoutIdlePrompt(typed, reset)).toBe(typed);
  const entered = `${ran("one")}${prompt}\r\n`;
  expect(withoutIdlePrompt(entered, reset)).toBe(entered);
});
