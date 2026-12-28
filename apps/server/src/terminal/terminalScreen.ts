import type { TerminalSessionSnapshot } from "@t3tools/contracts/terminal";
import { GhosttyTerminalCore } from "@t3tools/terminal-ghostty/core";
import { GhosttyRuntime } from "@t3tools/terminal-ghostty/runtime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

declare const __T3CODE_TERMINAL_WASM__: readonly [string, string] | undefined;

const foreground = { r: 255, g: 255, b: 255 };
const theme = { foreground, background: { r: 0, g: 0, b: 0 }, cursor: foreground };

class TerminalScreenError extends Schema.TaggedError<TerminalScreenError>()("TerminalScreenError", {
  cause: Schema.Defect(),
}) {}

const withTerminalScreen = Effect.fn("terminal.screen")(function* <A>(
  snapshot: TerminalSessionSnapshot,
  lines: number,
  read: (terminal: GhosttyTerminalCore) => A,
) {
  const files = ["ghostty-vt.wasm", "ghostty-write-pty.wasm"];
  const assets =
    typeof __T3CODE_TERMINAL_WASM__ !== "undefined"
      ? __T3CODE_TERMINAL_WASM__.map((asset) => Buffer.from(asset, "base64"))
      : yield* Effect.forEach(files, (file) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const filename = yield* path.fromFileUrl(
              new URL(import.meta.resolve(`@t3tools/terminal-ghostty/vendor/${file}`)),
            );
            return yield* fs.readFile(filename);
          }),
        );
  return yield* Effect.tryPromise({
    try: async () => {
      const [vt, writePty] = assets;
      if (!vt || !writePty) throw new Error("Terminal renderer assets missing");
      const runtime = await GhosttyRuntime.load({
        vt: new Uint8Array(vt),
        writePty: new Uint8Array(writePty),
      });
      const terminal = await GhosttyTerminalCore.create(
        snapshot.cols ?? 80,
        snapshot.rows ?? 24,
        1,
        1,
        theme,
        () => {},
        lines,
        runtime,
      );
      try {
        terminal.write(snapshot.history);
        return read(terminal);
      } finally {
        terminal.dispose();
      }
    },
    catch: (cause) => new TerminalScreenError({ cause }),
  });
});

export const terminalScreen = (snapshot: TerminalSessionSnapshot, lines: number | undefined) =>
  withTerminalScreen(snapshot, lines ?? 0, (terminal) => {
    if (lines === undefined) {
      return terminal
        .snapshot()
        .rowData.map((row) => row.text.trimEnd())
        .join("\n")
        .trimEnd();
    }
    terminal.selectAll();
    return terminal.selectionText({ unwrap: false }).trimEnd().split("\n").slice(-lines).join("\n");
  });

export const terminalPaste = (snapshot: TerminalSessionSnapshot, text: string) =>
  withTerminalScreen(snapshot, 0, (terminal) => terminal.encodePaste(text));
