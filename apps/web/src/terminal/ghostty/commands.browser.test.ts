import { GhosttyTerminalCore } from "@t3tools/terminal-ghostty/core";
import { GhosttyTerminalSurface } from "@t3tools/terminal-ghostty/surface";
import { describe, expect, it, vi } from "vite-plus/test";

const COLS = 20;
const ROWS = 6;
const PROMPT = "\x1b]133;A;redraw=0\x07$ \x1b]133;B\x07";

/** What a shell prints for one command, up to the next prompt. */
const run = (command: string, output: string, exitCode = 0) =>
  `${PROMPT}${command}\r\n\x1b]133;C\x07${output}\x1b]133;D;${exitCode}\x07`;

async function createCore() {
  const color = { r: 0, g: 0, b: 0 };
  const core = await GhosttyTerminalCore.create(
    COLS,
    ROWS,
    8,
    16,
    { foreground: color, background: color, cursor: color },
    () => {},
  );
  return Object.assign(core, { [Symbol.dispose]: () => core.dispose() });
}

const outputAt = (core: GhosttyTerminalCore, row: number, cols = COLS) => {
  const command = core.commands.at(row);
  return command?.outputStart ? core.textBetween(command.outputStart, command.end, cols) : null;
};

describe("terminal commands", () => {
  it("tracks input only when a plain input prompt opts in", async () => {
    using core = await createCore();
    core.write(PROMPT + "echo unknown");
    expect(core.commands.plainInputStart()).toBeNull();
    core.write("\r\n\x1b]133;A;redraw=0\x07$ \x1b]133;B;fox_plain_");
    expect(core.commands.plainInputStart()).toBeNull();
    core.write("input=1\x07echo typed");
    expect(core.commands.plainInputStart()).toEqual({ x: 2, y: 1 });
    core.write("\r\n\x1b]133;C\x07echo output");
    expect(core.commands.plainInputStart()).toBeNull();
    core.resetAndWrite(PROMPT);
    expect(core.commands.plainInputStart()).toBeNull();
  });

  it("does not use an alternate-screen marker for a primary-screen prompt", async () => {
    using core = await createCore();
    const plain = PROMPT.replace("133;B", "133;B;fox_plain_input=1");
    core.write(PROMPT + "echo primary\x1b[?1049h" + plain + "\x1b[?1049l");
    expect(core.commands.plainInputStart()).toBeNull();
  });

  it("marks how each command ended, and none for an empty line", async () => {
    using core = await createCore();
    core.write(run("true", "") + run("false", "no\r\n", 1) + `${PROMPT}\r\n` + PROMPT);
    core.write("sleep 9\r\n\x1b]133;C\x07");
    expect(core.commands.marks(0, ROWS)).toEqual([
      { row: 4, status: "running" },
      { row: 1, status: "failed" },
      { row: 0, status: "succeeded" },
    ]);
  });

  it("starts a command at a prompt that was drawn before its mark, without a new line", async () => {
    using core = await createCore();
    core.write("\x1b7stand-in \x1b]133;P;k=i\x07\x1b8\x1b[J$ ls\r\n\x1b]133;C\x07one\r\n");
    core.write(`\x1b]133;D;0\x07${PROMPT}`);
    expect(core.commands.marks(0, ROWS)).toEqual([{ row: 0, status: "succeeded" }]);
    expect(outputAt(core, 0)).toBe("one");
  });

  it("returns one command's output, without its prompt or the next one", async () => {
    using core = await createCore();
    core.write(run("ls", "one\r\ntwo\r\n") + run("printf x", "no newline") + run("true", ""));
    core.write(PROMPT);
    core.setSelection({ x: 0, y: 1 }, { x: 2, y: 1 });
    expect(outputAt(core, 0)).toBe("one\ntwo");
    expect(outputAt(core, 2)).toBe("one\ntwo");
    expect(outputAt(core, 4)).toBe("no newline");
    expect(outputAt(core, 5)).toBeNull();
    expect(core.selectionText()).toBe("two");
  });

  it("does not take an empty line after a command for its output", async () => {
    using core = await createCore();
    core.write(run("ls", "one\r\n") + `${PROMPT}\r\n` + PROMPT);
    expect(outputAt(core, 1)).toBe("one");
    expect(core.commands.at(2)).toBeNull();
  });

  it("finds the prompts before and after a row", async () => {
    using core = await createCore();
    core.write(run("a", "1\r\n2\r\n") + run("b", "1\r\n2\r\n") + PROMPT);
    expect(core.commands.adjacentRow(4, "previous")).toBe(3);
    expect(core.commands.adjacentRow(3, "previous")).toBe(0);
    expect(core.commands.adjacentRow(0, "previous")).toBeNull();
    expect(core.commands.adjacentRow(0, "next")).toBe(3);
    expect(core.commands.adjacentRow(3, "next")).toBe(6);
    expect(core.commands.adjacentRow(6, "next")).toBeNull();
  });

  it("follows its rows when the terminal gets narrower", async () => {
    using core = await createCore();
    core.write(run("a", "x".repeat(16) + "\r\n") + run("b", "out\r\n", 1) + PROMPT);
    core.resize(8, ROWS, 8, 16);
    expect(core.commands.marks(0, ROWS)).toEqual([
      { row: 3, status: "failed" },
      { row: 0, status: "succeeded" },
    ]);
    expect(outputAt(core, 0, 8)).toBe("x".repeat(16));
  });

  it("rebuilds the marks from replayed scrollback instead of adding to them", async () => {
    using core = await createCore();
    const history = run("a", "1\r\n") + run("b", "2\r\n", 1) + PROMPT;
    core.write(history);
    core.resetAndWrite(history);
    expect(core.commands.marks(0, ROWS).map((mark) => mark.status)).toEqual([
      "failed",
      "succeeded",
    ]);
  });

  it("forgets commands that `clear` removed", async () => {
    using core = await createCore();
    core.write(run("a", "1\r\n") + `${PROMPT}clear\r\n\x1b]133;C\x07\x1b[H\x1b[2J\x1b[3J`);
    core.write(`\x1b]133;D;0\x07${PROMPT}`);
    expect(core.commands.marks(0, ROWS)).toEqual([]);
    expect(core.commands.adjacentRow(1, "previous")).toBe(0);
  });

  it("ignores prompts drawn on the alternate screen", async () => {
    using core = await createCore();
    core.write(`${PROMPT}tmux\r\n\x1b]133;C\x07\x1b[?1049h${run("ls", "x\r\n")}\x1b[?1049l`);
    expect(core.commands.marks(0, ROWS)).toEqual([{ row: 0, status: "running" }]);
  });
});

async function createSurface() {
  const mount = document.createElement("div");
  mount.style.cssText = "position:fixed;left:0;top:0;width:400px;height:120px";
  document.body.append(mount);
  const white = { r: 255, g: 255, b: 255 };
  const surface = await GhosttyTerminalSurface.create(mount, {
    theme: { foreground: white, background: { r: 0, g: 0, b: 0 }, cursor: white },
    onData: () => {},
    onBinary: () => {},
    onReply: () => {},
    onResize: () => {},
    onSelectionChange: () => {},
    beforeKey: () => true,
    onLinkActivate: () => {},
  });
  return Object.assign(surface, {
    [Symbol.dispose]: () => {
      surface.dispose();
      mount.remove();
    },
  });
}

describe("terminal surface commands", () => {
  it("colors only plain shell input and clears the overlay when disabled", async () => {
    using surface = await createSurface();
    const highlight = vi.fn(() => [{ start: 0, end: 4, color: { r: 255, g: 0, b: 0 } }]);
    surface.setInputHighlighter(highlight);
    surface.focus();
    surface.write(PROMPT + "echo ordinary");
    expect(highlight).not.toHaveBeenCalled();
    surface.write("\r\n" + PROMPT.replace("133;B", "133;B;fox_plain_input=1") + "echo typed");
    await vi.waitFor(() => expect(highlight).toHaveBeenCalledWith("echo typed"));
    const hasRed = () => {
      const canvas = surface.canvas;
      const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((red, index) => index % 4 === 0 && red > 180 && pixels[index + 1]! < 15);
    };
    expect(hasRed()).toBe(true);
    surface.setInputHighlighter(null);
    await vi.waitFor(() => expect(hasRed()).toBe(false));
  });

  it("jumps between prompts and reads the command under the pointer", async () => {
    using surface = await createSurface();
    const lines = (name: string) =>
      Array.from({ length: 30 }, (_, index) => `${name}${index}\r\n`).join("");
    surface.write(run("first", lines("a")) + run("second", lines("b"), 1) + PROMPT);
    const top = { clientX: 20, clientY: 8 };

    expect(surface.jumpToCommand("previous")).toBe(true);
    expect(surface.commandAt(top)?.row).toBe(31);
    expect(surface.commandAt(top)?.text()).toMatch(/^\$ second\nb0\nb1\n[^]*\nb29$/);
    expect(surface.jumpToCommand("previous")).toBe(true);
    expect(surface.commandAt(top)?.output?.()).toMatch(/^a0\n[^]*\na29$/);
    expect(surface.jumpToCommand("previous")).toBe(false);
    expect(surface.jumpToCommand("next")).toBe(true);
    expect(surface.commandAt(top)?.row).toBe(31);
    expect(surface.jumpToCommand("next")).toBe(true);
    expect(surface.isAtBottom()).toBe(true);
  });
});

it("keeps shell input colors after submission and while inspecting history", async () => {
  using surface = await createSurface();
  const highlight = vi.fn(() => [{ start: 0, end: 4, color: { r: 255, g: 0, b: 0 } }]);
  const hasRed = () => {
    const canvas = surface.canvas;
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some((red, index) => index % 4 === 0 && red > 180 && pixels[index + 1]! < 15);
  };
  surface.setInputHighlighter(highlight);
  const plain = PROMPT.replace("133;B", "133;B;fox_plain_input=1");
  surface.write(
    plain +
      "echo typed   right\r\n\x1b]133;C;cmdline_url=echo%20typed\x07" +
      "output\r\n".repeat(30) +
      "\x1b]133;D;0\x07" +
      plain,
  );
  expect(surface.jumpToCommand("previous")).toBe(true);
  await vi.waitFor(() => expect(hasRed()).toBe(true));
  expect(highlight).toHaveBeenCalledExactlyOnceWith("echo typed");
  surface.scrollToBottom();
  await vi.waitFor(() => expect(hasRed()).toBe(false));
  expect(surface.jumpToCommand("previous")).toBe(true);
  await vi.waitFor(() => expect(hasRed()).toBe(true));
  expect(surface.commandAt({ clientX: 20, clientY: 8 })?.text()).toContain("echo typed   right");
  surface.write("\x1b[?1049h" + plain + "echo alternate");
  await vi.waitFor(() => expect(hasRed()).toBe(false));
  expect(highlight).toHaveBeenCalledTimes(1);
});
