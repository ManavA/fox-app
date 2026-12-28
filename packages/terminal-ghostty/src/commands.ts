import type { GhosttyRuntime, GhosttySemanticPrompt } from "./runtime.ts";

const TERMINAL_DATA_COLS = 1;
const TERMINAL_DATA_CURSOR_X = 3;
const TERMINAL_DATA_CURSOR_Y = 4;
const TERMINAL_DATA_CURSOR_PENDING_WRAP = 5;
const POINT_ACTIVE = 0;
const POINT_SCREEN = 2;
// Holds a pointer or one row value.
const SLOT_BYTES = 8;
const ROW_DATA_SEMANTIC_PROMPT = 6;
const ROW_SEMANTIC_NONE = 0;
const COMMAND_LINE_PREFIX = "\x1b]133;C;cmdline_url=";
const INPUT_OR_COMMAND = /\x1b\]133;(B;fox_plain_input=1|C;cmdline_url=([^\x07\x1b]*))\x07/g;
const PLAIN_INPUT_MARKER = "\x1b]133;B;fox_plain_input=1\x07";

/** A place in the screen and scrollback: `y` counts from the oldest kept row. */
export interface TerminalPoint {
  readonly x: number;
  readonly y: number;
}

export type TerminalCommandStatus = "running" | "succeeded" | "failed" | "unknown";

export interface TerminalCommandMark {
  /** The row in the viewport. */
  readonly row: number;
  readonly status: TerminalCommandStatus;
}

/** Handles of tracked grid references, which follow their cell through scrolling and reflow. */
interface TrackedCommand {
  prompt: number;
  input: number;
  output: number;
  end: number;
  exitCode: number | null;
  plainInput: boolean;
  inputAfterCell: boolean;
  commandLine: string | null;
}

/** The commands a shell reported with OSC 133, oldest first. The last one can be a bare prompt. */
export class TerminalCommands {
  /** Grows with every report, so a renderer can tell when its marks are out of date. */
  version = 0;
  private commands: TrackedCommand[] = [];
  private promptTail = "";
  private reportingPlainInput = false;
  private reportingCommandLine: string | null = null;
  private readonly runtime: GhosttyRuntime;
  private readonly terminal: number;
  private readonly isAlternateScreen: () => boolean;
  private readonly point: number;
  private readonly slot: number;
  private readonly gridRef: number;

  constructor(runtime: GhosttyRuntime, terminal: number, isAlternateScreen: () => boolean) {
    this.runtime = runtime;
    this.terminal = terminal;
    this.isAlternateScreen = isAlternateScreen;
    this.point = runtime.alloc(runtime.layout("GhosttyPoint").size);
    this.slot = runtime.alloc(SLOT_BYTES);
    this.gridRef = runtime.alloc(runtime.layout("GhosttyGridRef").size);
    runtime.attachSemanticPrompt(terminal, this.onReport);
  }

  private readonly onReport = ({ kind, exitCode }: GhosttySemanticPrompt) => {
    if (this.isAlternateScreen()) return;
    this.version += 1;
    if (kind === "prompt") this.forgetErased();
    const last = this.commands.at(-1);
    switch (kind) {
      case "prompt": {
        const prompt = this.trackCursor();
        const point = this.position(prompt);
        // A redraw or a program can report several prompts at the same cell.
        while (this.commands.length) {
          const previous = this.commands.at(-1)!;
          const previousPoint = this.position(previous.prompt);
          if (
            previous.output &&
            previousPoint &&
            point &&
            (previousPoint.y < point.y ||
              (previousPoint.y === point.y && previousPoint.x < point.x))
          )
            break;
          this.free(this.commands.pop()!);
        }
        const previous = this.commands.at(-1);
        if (previous && !previous.end) previous.end = this.trackCursor();
        this.commands.push({
          prompt,
          input: 0,
          output: 0,
          end: 0,
          exitCode: null,
          plainInput: false,
          inputAfterCell: false,
          commandLine: null,
        });
        return;
      }
      case "input":
        if (last && !last.output && (!last.input || this.reportingPlainInput)) {
          if (last.input) this.runtime.call("ghostty_tracked_grid_ref_free", last.input);
          last.input = this.trackCursor();
          this.runtime.call(
            "ghostty_terminal_get",
            this.terminal,
            TERMINAL_DATA_CURSOR_PENDING_WRAP,
            this.slot,
          );
          last.inputAfterCell = this.runtime.view(this.slot, 1).getUint8(0) !== 0;
          last.plainInput = this.reportingPlainInput;
        }
        return;
      case "output":
        if (last && !last.output) {
          last.output = this.trackCursor();
          if (last.plainInput) last.commandLine = this.reportingCommandLine;
        }
        return;
      case "end":
        if (!last?.output || last.end) return;
        last.end = this.trackCursor();
        last.exitCode = exitCode;
    }
  };

  /** Erasing the screen leaves references in place, on rows that no longer hold a prompt. */
  private forgetErased(): void {
    // Scrollback prunes the oldest rows, while clear erases the active screen at the other end.
    let first = 0;
    while (first < this.commands.length && !this.isOnPrompt(this.commands[first]!.prompt)) first++;
    if (first > 0) for (const command of this.commands.splice(0, first)) this.free(command);
    while (this.commands.length && !this.isOnPrompt(this.commands.at(-1)!.prompt)) {
      this.free(this.commands.pop()!);
    }
  }

  private isOnPrompt(ref: number): boolean {
    const { runtime, gridRef, slot, terminal } = this;
    const place = this.position(ref);
    if (!place) return false;
    this.setPoint(POINT_SCREEN, place);
    if (runtime.call("ghostty_terminal_grid_ref", terminal, this.point, gridRef) !== 0)
      return false;
    if (runtime.call("ghostty_grid_ref_row", gridRef, slot) !== 0) return false;
    const row = runtime.memoryDataView().getBigUint64(slot, true);
    if (runtime.call("ghostty_row_get", row, ROW_DATA_SEMANTIC_PROMPT, slot) !== 0) return false;
    return runtime.memoryDataView().getUint32(slot, true) !== ROW_SEMANTIC_NONE;
  }

  writeWithPlainInput(data: string, write: (text: string) => void): void {
    if (!this.promptTail && !data.includes("\x1b")) {
      write(data);
      return;
    }
    const previousLength = this.promptTail.length;
    const source = this.promptTail + data;
    const tailStart = source.lastIndexOf("\x1b");
    const tail =
      tailStart >= 0 && source.length - tailStart <= 1_560 ? source.slice(tailStart) : "";
    this.promptTail =
      PLAIN_INPUT_MARKER.startsWith(tail) ||
      COMMAND_LINE_PREFIX.startsWith(tail) ||
      (tail.startsWith(COMMAND_LINE_PREFIX) && !tail.includes("\x07"))
        ? tail
        : "";
    let offset = 0;
    for (const match of source.matchAll(INPUT_OR_COMMAND)) {
      const start = Math.max(0, match.index - previousLength);
      const end = match.index + match[0].length - previousLength;
      if (start > offset) write(data.slice(offset, start));
      // The callback accepts the markers only when Ghostty sees them on the primary screen.
      this.reportingPlainInput = match[2] === undefined;
      this.reportingCommandLine = decodeCommandLine(match[2]);
      try {
        write(data.slice(start, end));
      } finally {
        this.reportingPlainInput = false;
        this.reportingCommandLine = null;
      }
      offset = end;
    }
    if (offset < data.length) write(offset === 0 ? data : data.slice(offset));
  }

  plainInputStart(): TerminalPoint | null {
    const last = this.commands.at(-1);
    if (!last?.plainInput || last.output || this.isAlternateScreen()) return null;
    return this.inputStart(last);
  }

  *submittedInputs(firstRow: number, rowCount: number) {
    if (this.isAlternateScreen()) return;
    const first = this.firstAtOrAfter(firstRow, (command) => command.output || command.prompt);
    for (let index = first; index < this.commands.length; index++) {
      const command = this.commands[index]!;
      const start = this.inputStart(command);
      if (start && start.y >= firstRow + rowCount) break;
      if (!start || !command.plainInput || !command.output || !this.isOnPrompt(command.prompt))
        continue;
      const end = this.position(command.output);
      if (end)
        yield {
          key: command,
          start,
          end,
          commandLine: command.commandLine,
          outputEnd: this.position(command.end),
        };
    }
  }

  clear(): void {
    this.version += 1;
    this.promptTail = "";
    for (const command of this.commands) this.free(command);
    this.commands = [];
  }

  dispose(): void {
    this.runtime.detachSemanticPrompt(this.terminal);
    this.clear();
    this.runtime.free(this.point, this.runtime.layout("GhosttyPoint").size);
    this.runtime.free(this.slot, SLOT_BYTES);
    this.runtime.free(this.gridRef, this.runtime.layout("GhosttyGridRef").size);
  }

  /** The marks of the commands whose typed line is on one of `count` rows from `firstRow`. */
  marks(firstRow: number, count: number): TerminalCommandMark[] {
    const marks: TerminalCommandMark[] = [];
    const first = this.firstAtOrAfter(firstRow, (command) => command.input || command.prompt);
    for (let index = first; index < this.commands.length; index++) {
      const command = this.commands[index]!;
      const row = this.position(command.input || command.prompt)?.y;
      if (row === undefined) continue;
      if (row >= firstRow + count) break;
      if (command.output && this.isOnPrompt(command.prompt)) {
        marks.push({ row: row - firstRow, status: statusOf(command) });
      }
    }
    return marks.reverse();
  }

  private firstAtOrAfter(row: number, reference: (command: TrackedCommand) => number): number {
    let low = 0;
    let high = this.commands.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const point = this.position(reference(this.commands[middle]!));
      if (!point || point.y < row) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** The prompt row of the closest command before or after `row`. */
  adjacentRow(row: number, direction: "previous" | "next"): number | null {
    let next: number | null = null;
    for (let index = this.commands.length - 1; index >= 0; index -= 1) {
      const command = this.commands[index]!;
      const prompt = this.position(command.prompt)?.y;
      if (prompt === undefined || !this.isOnPrompt(command.prompt)) continue;
      if (prompt < row) return direction === "previous" ? prompt : next;
      if (prompt > row) next = prompt;
    }
    return direction === "previous" ? null : next;
  }

  /** The command shown on `row`, from its prompt to the last cell of its output. */
  at(row: number): {
    readonly start: TerminalPoint;
    /** Null when the command printed nothing. */
    readonly outputStart: TerminalPoint | null;
    /** Exclusive. */
    readonly end: TerminalPoint;
  } | null {
    for (let index = this.commands.length - 1; index >= 0; index -= 1) {
      const command = this.commands[index]!;
      const start = this.position(command.prompt);
      if (!start) return null;
      if (start.y > row || !this.isOnPrompt(command.prompt)) continue;
      const output = this.position(command.output);
      if (!output) return null;
      const end = command.end ? this.position(command.end) : this.cursor();
      if (!end || row > end.y || (row === end.y && end.x === 0)) return null;
      const isEmpty = end.y < output.y || (end.y === output.y && end.x <= output.x);
      return { start, outputStart: isEmpty ? null : output, end };
    }
    return null;
  }

  private free(command: TrackedCommand): void {
    for (const ref of [command.prompt, command.input, command.output, command.end]) {
      if (ref) this.runtime.call("ghostty_tracked_grid_ref_free", ref);
    }
  }

  private inputStart(command: TrackedCommand): TerminalPoint | null {
    const point = this.position(command.input || command.prompt);
    if (!point || !command.inputAfterCell) return point;
    // At the right margin Ghostty tracks the last prompt cell until the first input wraps.
    this.runtime.call("ghostty_terminal_get", this.terminal, TERMINAL_DATA_COLS, this.slot);
    const cols = this.runtime.view(this.slot, 2).getUint16(0, true);
    return point.x + 1 < cols ? { x: point.x + 1, y: point.y } : { x: 0, y: point.y + 1 };
  }

  private cursor(): TerminalPoint | null {
    const ref = this.trackCursor();
    const point = this.position(ref);
    if (ref) this.runtime.call("ghostty_tracked_grid_ref_free", ref);
    return point;
  }

  private trackCursor(): number {
    const { runtime, slot, terminal } = this;
    runtime.call("ghostty_terminal_get", terminal, TERMINAL_DATA_CURSOR_X, slot);
    const x = runtime.view(slot, 2).getUint16(0, true);
    runtime.call("ghostty_terminal_get", terminal, TERMINAL_DATA_CURSOR_Y, slot);
    const y = runtime.view(slot, 2).getUint16(0, true);
    this.setPoint(POINT_ACTIVE, { x, y });
    runtime.memoryDataView().setUint32(slot, 0, true);
    runtime.call("ghostty_terminal_grid_ref_track", terminal, this.point, slot);
    return runtime.readPointer(slot);
  }

  private setPoint(tag: number, { x, y }: TerminalPoint): void {
    this.runtime.setField(this.point, "GhosttyPoint", "tag", tag);
    const value = this.point + this.runtime.layout("GhosttyPoint").fields.value!.offset;
    const view = this.runtime.memoryDataView();
    view.setUint16(value, x, true);
    view.setUint32(value + 4, y, true);
  }

  private position(ref: number): TerminalPoint | null {
    if (!ref) return null;
    // GhosttyPointCoordinate is the value inside GhosttyPoint, so the same storage holds it.
    const found = this.runtime.call(
      "ghostty_tracked_grid_ref_point",
      ref,
      POINT_SCREEN,
      this.point,
    );
    if (found !== 0) return null;
    return {
      x: this.runtime.readField(this.point, "GhosttyPointCoordinate", "x"),
      y: this.runtime.readField(this.point, "GhosttyPointCoordinate", "y"),
    };
  }
}

function decodeCommandLine(encoded: string | undefined): string | null {
  if (!encoded || encoded.replace(/%[\da-f]{2}/gi, "_").length >= 512) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

function statusOf(command: TrackedCommand): TerminalCommandStatus {
  if (!command.end) return "running";
  if (command.exitCode === null) return "unknown";
  return command.exitCode === 0 ? "succeeded" : "failed";
}
