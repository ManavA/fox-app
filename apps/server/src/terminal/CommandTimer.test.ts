import { assert, describe, it } from "@effect/vitest";

import { makeCommandTimer, timeCommands } from "./CommandTimer.ts";

const start = (text: string) => `\x1b]133;C;cmdline_url=${encodeURIComponent(text)}\x07`;
const end = (code: number) => `\x1b]133;D;${code}\x07`;

describe("timeCommands", () => {
  it("reports a command that ran for ten seconds, and not a shorter one", () => {
    const timer = makeCommandTimer();
    assert.isNull(timeCommands(timer, `${start("ls")}a\r\n${end(0)}${start("npm test — é")}`, 0));
    assert.isNull(timeCommands(timer, "output\r\n", 9_000));
    assert.deepEqual(timeCommands(timer, `${end(1)}\x1b]133;A\x07$ `, 12_000), {
      text: "npm test — é",
      exitCode: 1,
      durationMs: 12_000,
    });
    assert.isNull(timeCommands(timer, end(0), 30_000));
  });

  it("reads reports split at any place, with either ending", () => {
    for (const terminator of ["\x07", "\x1b\\"]) {
      const first = `\x1b[1mx\x1b]133;C;cmdline_url=make${terminator}out`;
      const last = `done\x1b]133;D;2${terminator}`;
      for (let cut = 0; cut <= last.length; cut += 1) {
        const timer = makeCommandTimer();
        for (const character of first) timeCommands(timer, character, 0);
        const results = [last.slice(0, cut), last.slice(cut)].map((part) =>
          timeCommands(timer, part, 20_000),
        );
        assert.deepEqual(
          results.filter((result) => result !== null),
          [{ text: "make", exitCode: 2, durationMs: 20_000 }],
        );
      }
    }
  });

  it("takes a new prompt for the end when the shell reports none", () => {
    const timer = makeCommandTimer();
    timeCommands(timer, "\x1b]133;C\x07", 0);
    assert.deepEqual(timeCommands(timer, "\x1b]133;A\x07$ ", 15_000), {
      text: null,
      exitCode: null,
      durationMs: 15_000,
    });
  });

  it("does not hold back output that never ends a report", () => {
    const timer = makeCommandTimer();
    timeCommands(timer, `\x1b]133;C;${"x".repeat(5_000)}`, 0);
    assert.strictEqual(timer.pending, "");
  });
});
