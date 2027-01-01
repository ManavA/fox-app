import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";

import { fitPromptsToAnyWidth, withoutIdlePrompt } from "@t3tools/shared/terminalPromptRedraws";
import { terminalScreen } from "./terminalScreen.ts";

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
    `${ran("one")}${ran("two")}\x1b]133;A;redraw=0\x07\r${clear}\x1b[?2004h${drawn}`,
  );
});

it("keeps what was switched on or off between two drawings", () => {
  const waiting = `${prompt}\x1b[?1h\x1b=`;
  const settled = fitPromptsToAnyWidth(
    `${waiting}${redraw(1)}\x1b[?2004l\x1b[?25l${redraw(1)}\x1b[?25h`,
  );
  expect(settled.split("person@computer")).toHaveLength(2);
  const modes = settled.match(/\x1b(?:\[\?\d+[hl]|=)/gu);
  expect(modes).toEqual([
    "\x1b[?2004h",
    "\x1b[?1h",
    "\x1b=",
    "\x1b[?2004l",
    "\x1b[?25l",
    "\x1b[?25h",
  ]);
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

const name = "person@computer invoice-demo %";
const enter = "\x1b[?2004l\r\r\n";
const report = (command: string) => `\x1b]133;C;cmdline_url=${encodeURIComponent(command)}\x07`;
const draw = (history: string, cols: number) =>
  terminalScreen(
    { history: fitPromptsToAnyWidth(history), cols, rows: 30 } as never,
    undefined,
  ).pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
const rows = (line: string, cols: number) =>
  line.match(new RegExp(`.{1,${cols}}`, "gu"))!.map((row) => row.trimEnd());
/** What zsh writes for a text that is typed at the end of a row: the next letter, then a return. */
const wrapped = (command: string, ...ends: ReadonlyArray<number>) =>
  ends.reduceRight(
    (text, end) => `${text.slice(0, end)}\x1b[K${text[end]}\r${text.slice(end)}`,
    `${command[0]}\b${command}`,
  );

it.each([40, 47, 66, 120])("shows wrapped commands whole at %i columns", async (cols) => {
  const long = `echo ${"abcdefgh ".repeat(14)}end`;
  for (const [command, typed] of [
    ["git log --oneline", "g\bgit log --o\x1b[Kn\rneline"],
    [long, wrapped(long, 20, 67, 114)],
    [`echo "it's 100%" 'a;b'`, wrapped(`echo "it's 100%" 'a;b'`, 14)],
    ["echo größer für Übung", wrapped("echo größer für Übung", 15)],
  ] as const) {
    const history = `${ran("one")}${prompt}${typed}${enter}${report(command)}out\r\n`;
    expect((await draw(history, cols)).split("\n")).toEqual([
      ...rows(`${name} echo one`, cols),
      "one",
      ...rows(`${name} ${command}`, cols),
      "out",
    ]);
  }
});

it("leaves the drawing of a command that the report does not give whole", () => {
  const typed = `${prompt}for i in 1 2\r\r\n\r${clear}for> echo $i\x1b[Kx\rx${enter}`;
  const history = `${typed}${report("for i in 1 2\necho $ix")}1\r\n`;
  expect(fitPromptsToAnyWidth(history)).toBe(history);
  const cut = "x".repeat(512);
  for (const mark of [report(cut), "\x1b]133;C\x07", "\x1b]133;C;cmdline_url=%C3\x07"]) {
    const unknown = `${prompt}${wrapped(cut, 20)}${enter}${mark}out\r\n`;
    expect(fitPromptsToAnyWidth(unknown)).toBe(unknown);
  }
  const short = `${prompt}e\becho hi${enter}${report("echo hi")}hi\r\n`;
  expect(fitPromptsToAnyWidth(short)).toBe(short);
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
