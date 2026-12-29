import { describe, expect, it } from "vite-plus/test";

import { readSavedHistory, savedMark, withoutSavedMarks } from "./KeptTerminal.ts";

const state = {
  title: "50% \u001b done;\u0007",
  directory: "/srv/ä b",
  running: null,
  promptAt: 5,
  typed: "nothing",
} as const;

describe("saved marks", () => {
  it("say where the output of their own terminal goes on", () => {
    const text = `one${savedMark("other", 9, state)}two${savedMark("mine", 6, state)}thr`;
    expect(readSavedHistory(text, "mine")).toEqual({ history: "onetwo", offset: 6, state });
    expect(readSavedHistory(text, "new")).toEqual({
      history: "onetwothr",
      offset: 0,
      state: null,
    });
  });

  it.each(["%ZZ", "%", "%7Bbroken", "%7B%22title%22%3A1%7D"])(
    "keep the text when their state is %s",
    (broken) => {
      const text = `one\u001b]6973;mine;3;${broken}\u0007two`;
      expect(readSavedHistory(text, "mine")).toEqual({ history: "one", offset: 3, state: null });
    },
  );

  it("never reach over other text", () => {
    const text = "a\u001b]6973;mine;1;x\u001b[1mshown\r\n\u0007b";
    expect(withoutSavedMarks(text)).toBe(text);
    expect(readSavedHistory(text, "mine").history).toBe(text);
  });
});
