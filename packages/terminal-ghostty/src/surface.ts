import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import {
  countThreadSearchOccurrences,
  findThreadSearchOccurrences,
} from "@t3tools/shared/threadSearch";
import { defaultGhosttyHost, type GhosttyHost, resolveGhosttyHost } from "./host";
import {
  collectWrappedTerminalLinkLine,
  extractTerminalLinks,
  type TerminalLinkMatch,
} from "./links";
import {
  GHOSTTY_CELL_WIDE,
  GhosttyTerminalCore,
  ghosttyColorsEqual,
  type GhosttyCell,
  type GhosttyColor,
  type GhosttyCursor,
  type GhosttyScrollbar,
  type GhosttyRow,
  type GhosttySnapshot,
  type GhosttyTheme,
} from "./core";
import {
  cssColor,
  measureGhosttyCell,
  renderGhosttySnapshot,
  terminalGridSize,
  type GhosttyCellRange,
  type GhosttyColumnRange,
  type GhosttyCellMetrics,
} from "./renderer";
import symbolsFontUrl from "./fonts/SymbolsNerdFontMono-Regular.woff2?url";

const DEFAULT_TERMINAL_FONT_SIZE = 12;
const MIN_TERMINAL_FONT_SIZE = 6;
const MAX_TERMINAL_FONT_SIZE = 32;
const TERMINAL_GLYPH_FALLBACKS =
  '"Symbols Nerd Font Mono", "Symbols Nerd Font", "JetBrainsMono Nerd Font", ' +
  '"JetBrainsMono NF", "FiraCode Nerd Font", "Hack Nerd Font", "MesloLGS NF", ' +
  '"CaskaydiaCove Nerd Font", "PowerlineSymbols", monospace';
// The platform's own monospace faces; concrete names only, because an
// unknown keyword (like ui-monospace) makes canvas font shorthand parsing
// reject the whole string.
const DEFAULT_TERMINAL_FONT_FAMILY =
  '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", ' + TERMINAL_GLYPH_FALLBACKS;
const CONTENT_PADDING = 4;
// Wide enough for the command marks to stand clear of the text.
const SIDE_PADDING = 10;
/** How long the server has to answer a resize before its grid counts as another viewer's. */
const SHARED_SIZE_SETTLE_MS = 1_000;
const MIN_SCROLLBAR_THUMB_HEIGHT = 18;
const CURSOR_BLINK_INTERVAL_MS = 500;
/** Then the cursor stays on: each blink redraws and wakes the computer in a terminal nobody uses. */
const CURSOR_BLINK_DURATION_MS = 10_000;
const TERMINAL_LINK_HOVER_DELAY_MS = 250;
/** End an unterminated synchronized update instead of freezing the last frame. */
const SYNCHRONIZED_OUTPUT_RENDER_TIMEOUT_MS = 500;
const TERMINAL_FONT_LOAD_TEXT = "iMW0@# .";
const TERMINAL_FONT_LOAD_VARIANTS = [
  "normal 400",
  "normal 700",
  "italic 400",
  "italic 700",
] as const;

export interface GhosttyTerminalFont {
  readonly family?: string;
  readonly size?: number;
}

// A canvas draws with its own document's fonts, and a thread pop-out is another document.
const symbolsFontLoads = new WeakMap<Document, Promise<void>>();

function ensureTerminalSymbolsFont(doc: Document): Promise<void> {
  const loading = symbolsFontLoads.get(doc);
  if (loading !== undefined) return loading;
  const load = (async () => {
    try {
      const DocumentFontFace = doc.defaultView?.FontFace ?? FontFace;
      // An empty pop-out document has no URL of its own to resolve the font against.
      const url = new URL(symbolsFontUrl, document.baseURI).href;
      const face = new DocumentFontFace("Symbols Nerd Font Mono", `url(${url})`);
      doc.fonts.add(await face.load());
    } catch {}
  })();
  symbolsFontLoads.set(doc, load);
  return load;
}

function quoteTerminalFontFamilies(list: string): string {
  return list
    .split(",")
    .map((name) => {
      const bare = name.trim();
      if (bare.length === 0) return "";
      if (/^(['"]).*\1$/.test(bare)) return bare;
      if (/^[a-zA-Z][a-zA-Z0-9-]*$/.test(bare)) return bare;
      return `"${bare.replaceAll('"', "")}"`;
    })
    .filter((name) => name.length > 0)
    .join(", ");
}

function uncheckedTerminalFontFamily(family?: string): string {
  const custom = family === undefined ? "" : quoteTerminalFontFamilies(family);
  return custom.length === 0
    ? DEFAULT_TERMINAL_FONT_FAMILY
    : `${custom}, ${TERMINAL_GLYPH_FALLBACKS}`;
}

function terminalFontFamily(host: GhosttyHost, family?: string): string {
  // Quote non-ident names ("3270 Nerd Font", "M+ 1m"): an unquoted one makes
  // the whole canvas font string invalid and the assignment silently no-ops.
  const custom = family === undefined ? "" : quoteTerminalFontFamilies(family);
  if (custom.length === 0) return DEFAULT_TERMINAL_FONT_FAMILY;
  if (!host.isMonospaceFamily(custom)) return DEFAULT_TERMINAL_FONT_FAMILY;
  return uncheckedTerminalFontFamily(custom);
}

async function loadTerminalFontFamily(
  host: GhosttyHost,
  fonts: FontFaceSet,
  family: string | undefined,
  size: number,
  environment?: {
    readonly load: (font: string, text: string) => Promise<unknown>;
    readonly resolve: (family: string | undefined) => string;
  },
): Promise<string> {
  const candidate = uncheckedTerminalFontFamily(family);
  const load = environment?.load ?? ((font: string, text: string) => fonts.load(font, text));
  try {
    await Promise.all(
      TERMINAL_FONT_LOAD_VARIANTS.map((variant) =>
        load(`${variant} ${size}px ${candidate}`, TERMINAL_FONT_LOAD_TEXT),
      ),
    );
  } catch {}
  return environment?.resolve ? environment.resolve(family) : terminalFontFamily(host, family);
}

function terminalFontSize(size?: number): number {
  if (size === undefined || !Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.max(MIN_TERMINAL_FONT_SIZE, Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(size)));
}

function shouldBlinkTerminalCursor(state: {
  readonly focused: boolean;
  readonly cursorBlinking: boolean;
  readonly cursorVisible: boolean;
  readonly reducedMotion: boolean;
}): boolean {
  return state.focused && state.cursorBlinking && state.cursorVisible && !state.reducedMotion;
}

export function terminalContentOriginY(
  mountHeight: number,
  padding: number,
  rows: number,
  cellHeight: number,
  anchorBottom: boolean,
): number {
  if (!anchorBottom) return padding;
  const slack = mountHeight - padding * 2 - rows * cellHeight;
  return padding + Math.max(0, slack);
}

export interface TerminalScrollbarGeometry {
  readonly thumbHeight: number;
  readonly thumbTop: number;
  readonly maxOffset: number;
}

function terminalScrollbarGeometry(
  state: GhosttyScrollbar,
  trackHeight: number,
): TerminalScrollbarGeometry | null {
  const total = Math.max(0, state.total);
  const len = Math.max(0, Math.min(state.len, total));
  const maxOffset = Math.max(0, total - len);
  if (trackHeight <= 0 || len <= 0 || maxOffset === 0) return null;
  const thumbHeight = Math.min(
    trackHeight,
    Math.max(MIN_SCROLLBAR_THUMB_HEIGHT, (trackHeight * len) / total),
  );
  const travel = Math.max(0, trackHeight - thumbHeight);
  const offset = Math.max(0, Math.min(state.offset, maxOffset));
  return {
    thumbHeight,
    thumbTop: travel * (offset / maxOffset),
    maxOffset,
  };
}

function terminalScrollbarOffsetAtPointer(
  state: GhosttyScrollbar,
  trackHeight: number,
  pointerY: number,
  pointerOffset: number,
): number {
  const geometry = terminalScrollbarGeometry(state, trackHeight);
  if (geometry === null) return 0;
  const travel = Math.max(0, trackHeight - geometry.thumbHeight);
  if (travel === 0) return 0;
  const thumbTop = Math.max(0, Math.min(pointerY - pointerOffset, travel));
  return Math.round((thumbTop / travel) * geometry.maxOffset);
}

function terminalGridCellAt(options: {
  bounds: { left: number; top: number };
  clientX: number;
  clientY: number;
  cols: number;
  rows: number;
  metrics: Pick<GhosttyCellMetrics, "width" | "height">;
  padding: number;
  originY: number;
}): { x: number; y: number } | null {
  const { bounds, clientX, clientY, cols, rows, metrics, padding, originY } = options;
  const gridX = clientX - bounds.left - padding;
  const gridY = clientY - bounds.top - originY;
  if (gridX < 0 || gridY < 0 || gridX >= cols * metrics.width || gridY >= rows * metrics.height) {
    return null;
  }
  return {
    x: Math.floor(gridX / metrics.width),
    y: Math.floor(gridY / metrics.height),
  };
}

function terminalCellText(cell: GhosttyCell): string {
  if (cell.wide === GHOSTTY_CELL_WIDE.spacerTail || cell.wide === GHOSTTY_CELL_WIDE.spacerHead) {
    return "";
  }
  return cell.text || " ";
}

let accessibleLineIds = 0;

// The core replaces a row object whenever the row changes, so text can be cached by identity.
const accessibleRows = new WeakMap<GhosttySnapshot["rowData"][number], string>();

function accessibleRowText(row: GhosttySnapshot["rowData"][number]): string {
  const cached = accessibleRows.get(row);
  if (cached !== undefined) return cached;
  const text = row.cells.map((cell) => (cell.invisible ? " " : terminalCellText(cell))).join("");
  const line = row.wrapsToNext ? text : text.trimEnd() + "\n";
  accessibleRows.set(row, line);
  return line;
}

/** The cursor's line, joined across soft wraps, and the cursor's offset in it. */
function terminalCursorLine(
  rows: GhosttySnapshot["rowData"],
  cursorX: number,
  cursorY: number,
): { readonly text: string; readonly caret: number } {
  const cursorRow = rows[cursorY];
  if (!cursorRow || cursorX < 0) return { text: "", caret: 0 };
  let start = cursorY;
  while (start > 0 && rows[start - 1]!.wrapsToNext) start -= 1;
  let end = cursorY;
  while (end < rows.length - 1 && rows[end]!.wrapsToNext) end += 1;
  let text = "";
  let caret = 0;
  for (let y = start; y <= end; y += 1) {
    if (y === cursorY) {
      caret = text.length;
      for (const cell of cursorRow.cells.slice(0, cursorX)) {
        caret += cell.invisible ? 1 : terminalCellText(cell).length;
      }
    }
    text += accessibleRowText(rows[y]!);
  }
  // Blank cells the cursor has passed are part of the line; the ones after it are not.
  return { text: text.trimEnd().padEnd(caret), caret };
}

function terminalRowText(row: GhosttySnapshot["rowData"][number], trimRight: boolean): string {
  const text = row.cells.map(terminalCellText).join("");
  return trimRight ? text.trimEnd() : text;
}

function terminalColumnOffset(row: GhosttySnapshot["rowData"][number], column: number): number {
  let offset = 0;
  for (let cellIndex = 0; cellIndex < column; cellIndex += 1) {
    const cell = row.cells[cellIndex];
    offset += cell ? terminalCellText(cell).length : 1;
  }
  return offset;
}

export interface TerminalLinkWithRange {
  readonly text: string;
  readonly range: GhosttyCellRange;
  /** The link to use when `text` is no file; absent unless the pointer is on it. */
  readonly fallback?: TerminalLinkWithRange;
}

function isSameTerminalLink(
  left: TerminalLinkWithRange,
  right: TerminalLinkWithRange | null,
): boolean {
  return (
    right?.text === left.text &&
    (left.fallback
      ? isSameTerminalLink(left.fallback, right.fallback ?? null)
      : right.fallback === undefined) &&
    right.range.start.x === left.range.start.x &&
    right.range.start.y === left.range.start.y &&
    right.range.end.x === left.range.end.x &&
    right.range.end.y === left.range.end.y
  );
}

function terminalColumnAtOffset(row: GhosttySnapshot["rowData"][number], offset: number): number {
  let nextOffset = 0;
  for (let column = 0; column < row.cells.length; column += 1) {
    const cell = row.cells[column];
    nextOffset += cell ? terminalCellText(cell).length : 1;
    if (offset < nextOffset) return column;
  }
  return Math.max(0, row.cells.length - 1);
}

function findColumnsInRow(row: GhosttyRow, query: string): GhosttyColumnRange[] {
  const lengths: number[] = [];
  const offsets = findThreadSearchOccurrences(terminalRowText(row, false), query, lengths);
  return offsets.map((offset, index) => {
    const lastColumn = terminalColumnAtOffset(row, offset + lengths[index]! - 1);
    const isWide = row.cells[lastColumn + 1]?.wide === GHOSTTY_CELL_WIDE.spacerTail;
    return {
      start: terminalColumnAtOffset(row, offset),
      end: isWide ? lastColumn + 1 : lastColumn,
    };
  });
}

type TerminalLinkExtractor = (line: string) => readonly TerminalLinkMatch[];

export function terminalLinkAtPositionWithRange(
  rows: GhosttySnapshot["rowData"],
  rowIndex: number,
  column: number,
  extract: TerminalLinkExtractor = extractTerminalLinks,
): TerminalLinkWithRange | null {
  if (rows[rowIndex]?.cells[column]?.wide === GHOSTTY_CELL_WIDE.spacerHead) return null;
  const wrappedLine = collectWrappedTerminalLinkLine(rowIndex + 1, (index) => {
    const row = rows[index];
    if (!row) return null;
    return {
      isWrapped: row.isWrapContinuation,
      translateToString: (trimRight = false) => terminalRowText(row, trimRight),
    };
  });
  if (!wrappedLine) return null;
  // A wrapped line starting above the viewport would produce a truncated, incorrect link.
  const firstSegment = wrappedLine.segments[0];
  if (firstSegment && rows[firstSegment.bufferLineNumber - 1]?.isWrapContinuation) {
    return null;
  }
  const segment = wrappedLine.segments.find((value) => value.bufferLineNumber === rowIndex + 1);
  const row = rows[rowIndex];
  if (!segment || !row) return null;
  const lastSegment = wrappedLine.segments.at(-1);
  const lastRow = lastSegment ? rows[lastSegment.bufferLineNumber - 1] : undefined;
  const continuesBelowViewport = lastRow !== undefined && lastRow.wrapsToNext;
  const hitColumn = row.cells[column]?.wide === GHOSTTY_CELL_WIDE.spacerTail ? column - 1 : column;
  const offset = segment.startIndex + terminalColumnOffset(row, hitColumn);
  const rangeOf = (start: number, end: number): GhosttyCellRange | null => {
    const startSegment = wrappedLine.segments.find(
      (value) => start >= value.startIndex && start < value.endIndex,
    );
    const endSegment = wrappedLine.segments.find(
      (value) => end - 1 >= value.startIndex && end - 1 < value.endIndex,
    );
    const startRow = startSegment ? rows[startSegment.bufferLineNumber - 1] : undefined;
    const endRow = endSegment ? rows[endSegment.bufferLineNumber - 1] : undefined;
    if (!startSegment || !endSegment || !startRow || !endRow) return null;
    const endColumn = terminalColumnAtOffset(endRow, end - 1 - endSegment.startIndex);
    return {
      start: {
        x: terminalColumnAtOffset(startRow, start - startSegment.startIndex),
        y: startSegment.bufferLineNumber - 1,
      },
      end: {
        x:
          endRow.cells[endColumn + 1]?.wide === GHOSTTY_CELL_WIDE.spacerTail
            ? endColumn + 1
            : endColumn,
        y: endSegment.bufferLineNumber - 1,
      },
    };
  };
  let link: TerminalLinkWithRange | null = null;
  for (const match of extract(wrappedLine.text).toReversed()) {
    if (offset < match.start || offset >= match.end) continue;
    if (match.end === wrappedLine.text.length && continuesBelowViewport) continue;
    const range = rangeOf(match.start, match.end);
    if (range) link = { text: match.text, range, ...(link ? { fallback: link } : {}) };
  }
  return link;
}

export function isTerminalCopyShortcut(
  event: Pick<KeyboardEvent, "altKey" | "code" | "ctrlKey" | "key" | "metaKey" | "shiftKey">,
  platform = navigator.platform,
) {
  const keys = resolveEventKeys(event);
  if (keys.has("insert") && !isMacPlatform(platform)) {
    return event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
  }
  if (!keys.has("c")) return false;
  if (event.altKey) return false;
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/** Primes native and Electron menu copy from the focused textarea; canvas has no DOM selection. */
export function primeTerminalCopyInput(
  input: Pick<HTMLTextAreaElement, "value" | "select">,
  selection: string,
): void {
  input.value = selection;
  if (selection.length === 0) return;
  input.select();
}

export function clearPrimedTerminalCopyInput(
  input: Pick<HTMLTextAreaElement, "value">,
  primedSelection: string,
): void {
  // Only clear the parked copy; other text may be an active CJK composition.
  if (primedSelection.length === 0 || input.value !== primedSelection) return;
  input.value = "";
}

export function applyTerminalCopyEvent(
  selection: string,
  clipboardData: { setData: (type: string, data: string) => void } | null | undefined,
): { preventDefault: boolean; claimWriteFallback: boolean } {
  if (selection.length === 0 || !clipboardData) {
    return { preventDefault: false, claimWriteFallback: false };
  }
  clipboardData.setData("text/plain", selection);
  return { preventDefault: true, claimWriteFallback: true };
}

const isWindowsPlatform = (platform: string): boolean => /^win(dows)?/i.test(platform);

function isTerminalPasteShortcut(
  event: Pick<KeyboardEvent, "altKey" | "code" | "ctrlKey" | "key" | "metaKey" | "shiftKey">,
  platform = navigator.platform,
) {
  const keys = resolveEventKeys(event);
  if (keys.has("insert") && !isMacPlatform(platform)) {
    return event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
  }
  if (!keys.has("v")) return false;
  if (isMacPlatform(platform)) {
    return event.metaKey && !event.ctrlKey && (!event.altKey || event.shiftKey);
  }
  // Windows terminals paste on Ctrl+V; Linux terminals keep it for the shell's ^V.
  if (isWindowsPlatform(platform)) return event.ctrlKey && !event.altKey && !event.metaKey;
  return event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
}

// X11/Wayland expects middle-click paste; macOS and Windows use it for autoscroll.
function isMiddleClickPastePlatform(): boolean {
  return /linux|bsd/i.test(navigator.platform);
}

function isTerminalCompositionCommitInput(event: Pick<InputEvent, "inputType">): boolean {
  return (
    event.inputType === "" ||
    event.inputType === "insertCompositionText" ||
    event.inputType === "insertFromComposition"
  );
}

export function isTerminalCompositionKey(
  event: Pick<KeyboardEvent, "isComposing" | "key" | "keyCode">,
  composing: boolean,
): boolean {
  return event.isComposing || composing || event.key === "Process" || event.keyCode === 229;
}

/** On-screen keyboards report no physical key: `code` is empty or "Unidentified". */
function isTerminalHardwareKey(
  event: Pick<KeyboardEvent, "code" | "isComposing" | "key" | "keyCode">,
  composing: boolean,
): boolean {
  return (
    event.code !== "" &&
    event.code !== "Unidentified" &&
    !isTerminalCompositionKey(event, composing)
  );
}

function isTerminalAltGraphText(event: Pick<KeyboardEvent, "getModifierState" | "key">): boolean {
  return event.getModifierState("AltGraph") && [...event.key].length === 1;
}

function shouldReportTerminalMouse(
  tracking: boolean,
  event: Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">,
): boolean {
  return tracking && !event.shiftKey && !event.ctrlKey && !event.metaKey;
}

// macOS Chromium reports Control-click as a primary press and opens the context menu on it.
function isTerminalPrimaryPress(event: Pick<MouseEvent, "button" | "ctrlKey">): boolean {
  return event.button === 0 && !(event.ctrlKey && isMacPlatform(navigator.platform));
}

type TerminalMouseAction = "press" | "release" | "motion";
type TerminalPress = Parameters<GhosttyHost["isPressMove"]>[0];
type TerminalMouseReport = ReturnType<GhosttyTerminalCore["encodeMouse"]>;

export function resolveTerminalMouseData(
  action: TerminalMouseAction,
  report: TerminalMouseReport,
  previousMotionData: TerminalMouseReport | null,
): { readonly send: boolean; readonly nextMotionData: TerminalMouseReport | null } {
  const nextMotionData = action === "motion" ? report : null;
  return {
    send:
      report.data.length > 0 &&
      (action !== "motion" ||
        report.data !== previousMotionData?.data ||
        report.binary !== previousMotionData?.binary),
    nextMotionData,
  };
}

function resolveTerminalMouseTrackingState(
  previousTracking: boolean,
  tracking: boolean,
  motionData: TerminalMouseReport | null,
): { readonly tracking: boolean; readonly motionData: TerminalMouseReport | null } {
  return {
    tracking,
    motionData: previousTracking === tracking ? motionData : null,
  };
}

export function terminalWheelDeltaRows(
  event: Pick<WheelEvent, "deltaY" | "deltaMode">,
  cellHeight: number,
  viewportRows: number,
  remainder: number,
): { readonly rows: number; readonly remainder: number } {
  const pixels =
    event.deltaMode === 1
      ? event.deltaY * cellHeight
      : event.deltaMode === 2
        ? event.deltaY * viewportRows * cellHeight
        : event.deltaY;
  const total = remainder + pixels / cellHeight;
  const rows = Math.trunc(total);
  return { rows, remainder: total - rows };
}

const WHEEL_NOTCH_DELTA = 120;

// Browsers count a mouse wheel notch as 120 in the legacy wheelDelta, whatever its pixel delta.
// Chromium divides that by page zoom and truncates it (99 for one notch at 120%).
function terminalWheelNotches(event: WheelEvent, zoomFactor: number): number {
  const { wheelDeltaY = 0 } = event as WheelEvent & { readonly wheelDeltaY?: number };
  const notchDelta = WHEEL_NOTCH_DELTA / zoomFactor;
  const notches = Math.round(wheelDeltaY / notchDelta);
  return Math.abs(wheelDeltaY - notches * notchDelta) < 1.5 ? -notches : 0;
}

// Ramp from 1 to 15 rows per autoscroll tick over the first 50px past the edge, as xterm.js does.
const SELECTION_AUTOSCROLL_RAMP_PX = 50;
const SELECTION_AUTOSCROLL_MAX_ROWS = 15;

export function terminalSelectionAutoscrollRows(
  clientY: number,
  top: number,
  bottom: number,
): number {
  const distance = clientY < top ? clientY - top : clientY > bottom ? clientY - bottom : 0;
  if (distance === 0) return 0;
  const ramp = Math.max(-1, Math.min(1, distance / SELECTION_AUTOSCROLL_RAMP_PX));
  return Math.sign(ramp) + Math.round(ramp * (SELECTION_AUTOSCROLL_MAX_ROWS - 1));
}

function terminalWheelArrowData(rows: number, applicationCursorKeys: boolean): string {
  if (rows === 0) return "";
  const sequence =
    rows < 0
      ? applicationCursorKeys
        ? "\u001bOA"
        : "\u001b[A"
      : applicationCursorKeys
        ? "\u001bOB"
        : "\u001b[B";
  return sequence.repeat(Math.abs(rows));
}

function ghosttyMouseButton(button: number): number | null {
  switch (button) {
    case 0:
      return 1;
    case 1:
      return 3;
    case 2:
      return 2;
    // X11 reserves buttons 4–7 for scrolling; browser Back/Forward are 8 and 9.
    case 3:
      return 8;
    case 4:
      return 9;
    default:
      return null;
  }
}

export interface TerminalSelectionClickSequence {
  readonly count: number;
  readonly time: number;
  readonly x: number;
  readonly y: number;
}

const TERMINAL_LINK_DRAG_THRESHOLD_PX = 4;

export function advanceTerminalSelectionClickSequence(
  previous: TerminalSelectionClickSequence | null,
  event: Pick<PointerEvent, "clientX" | "clientY" | "timeStamp">,
  multiClickIntervalMs = defaultGhosttyHost.selectionMultiClickIntervalMs,
): TerminalSelectionClickSequence {
  const repeats =
    previous !== null &&
    event.timeStamp - previous.time <= multiClickIntervalMs &&
    Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <=
      TERMINAL_LINK_DRAG_THRESHOLD_PX;
  return {
    count: repeats ? (previous.count >= 3 ? 1 : previous.count + 1) : 1,
    time: event.timeStamp,
    x: event.clientX,
    y: event.clientY,
  };
}

/** A find match: the `index`th one on screen row `row`, scrollback included. */
export interface TerminalFindMatch {
  readonly row: number;
  readonly index: number;
}

export interface GhosttySelectionPosition {
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
}

/** Which macOS Option keys work as Alt instead of typing characters such as å. */
export type OptionAsAlt = "off" | "both" | "left" | "right";

/** Whether pasted text could run or control something. Tabs only indent. */
export function isRiskyPaste(text: string): boolean {
  return /[^\P{Cc}\t]/u.test(text);
}

export async function readClipboardImages(clipboard: Clipboard | undefined): Promise<File[]> {
  if (!clipboard?.read) return [];
  const items = await clipboard.read();
  return Promise.all(
    items.flatMap((item) => {
      const type = item.types.find((candidate) => candidate.startsWith("image/"));
      if (!type) return [];
      return [
        item
          .getType(type)
          .then((blob) => new File([blob], `clipboard.${type.split("/")[1]}`, { type })),
      ];
    }),
  );
}

export interface TerminalInputStyle {
  readonly start: number;
  readonly end: number;
  readonly color?: GhosttyColor;
  readonly underline?: GhosttyColor;
}

export type TerminalInputHighlighter = (
  text: string,
  missingPrograms?: ReadonlySet<string>,
) => readonly TerminalInputStyle[];

/** A part of the grid in pixels from the top left of the mount. */
export interface TerminalCellRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface GhosttyTerminalSurfaceOptions {
  readonly theme: GhosttyTheme;
  readonly font?: GhosttyTerminalFont;
  /** Lines to keep. Ghostty's own default size when absent or lower. */
  readonly historyLines?: number;
  /** Read after font and WASM loading. */
  readonly visible?: boolean;
  readonly onData: (data: string) => void;
  /** Input bytes that are not UTF-8, one UTF-16 code unit per byte. */
  readonly onBinary: (data: string) => void;
  /** The terminal's own answers to queries from the PTY (DA, DSR, DECRQM), never typed input. */
  readonly onReply: (data: string) => void;
  readonly onResize: (cols: number, rows: number) => void;
  /** Whether the shared grid stays different from the one that would fill this surface. */
  readonly onSharedSizeChange?: (differs: boolean) => void;
  readonly onSelectionChange: () => void;
  /** The cursor of a focused terminal was drawn at another cell. */
  readonly onCursorMove?: (from: TerminalCellRect, to: TerminalCellRect) => void;
  /** The view moves by this many pixels in the next frame; the canvas still shows the old text. */
  readonly onScroll?: (canvas: HTMLCanvasElement, pixels: number) => void;
  /** Text was copied; one rectangle per visible row of it. */
  readonly onCopy?: (rows: readonly TerminalCellRect[]) => void;
  readonly beforeKey: (event: KeyboardEvent) => boolean;
  /**
   * Asked before a paste with line breaks or control characters, unless the program takes pastes as
   * one block. Without it every paste goes through.
   */
  readonly onPasteFiles?: (files: File[]) => void;
  readonly confirmPaste?: (text: string) => Promise<boolean | "edit">;
  readonly onLinkActivate: (text: string, event: MouseEvent) => void;
  readonly canActivateLink?: (text: string) => boolean;
  readonly validateLink?: (text: string) => Promise<boolean>;
  /**
   * Reports hovered candidates once their rendered text is stable for 250 ms; null cancels.
   * `fallbackTexts` are the candidate's shorter readings in order, each used when none before it
   * is a file.
   */
  readonly onLinkHover?: (text: string | null, ...fallbackTexts: string[]) => void;
  /** The host must prevent the default menu; native Paste cannot reach a canvas terminal. */
  readonly onContextMenu?: (event: MouseEvent) => void;
  /** The app's resize batching, labels and font probe; omitted fields use the defaults. */
  readonly host?: Partial<GhosttyHost>;
}

interface SubmittedInputStyles {
  readonly finished: boolean;
  readonly text: string;
  readonly styles: readonly TerminalInputStyle[];
  cols: number;
  readonly offsets: Map<number, number>;
}

export class GhosttyTerminalSurface {
  readonly canvas: HTMLCanvasElement;
  readonly input: HTMLTextAreaElement;
  readonly scrollbar: HTMLDivElement;
  /** The drawn grid: the shared PTY grid, clamped to the measured one until a resize of ours lands. */
  cols = 1;
  rows = 1;

  private readonly mount: HTMLElement;
  /** The window that shows the terminal: a thread pop-out's, or this page's. */
  private readonly view: Window;
  private measuredCols = 1;
  private measuredRows = 1;
  private sharedGrid: { readonly cols: number; readonly rows: number } | null = null;
  /** Sizes this surface reported and the server has not answered yet, oldest first. */
  private reportedGrids: string[] = [];
  /** Another viewer decides the size, so a grid larger than this surface is panned. */
  private followsShared = false;
  private sharedSizeDiffers = false;
  /** Panning by hand stops the view following the cursor until the next key. */
  private pansToCursor = true;
  private sharedSizeTimer: number | null = null;
  private readonly context: CanvasRenderingContext2D;
  private readonly core: GhosttyTerminalCore;
  private readonly options: GhosttyTerminalSurfaceOptions;
  private readonly host: GhosttyHost;
  private visible: boolean;
  private hasSize = false;
  private metrics: GhosttyCellMetrics;
  private fontFamily: string;
  private requestedFontFamily: string | undefined;
  private fontSize: number;
  private fontEpoch = 0;
  private pendingFontEpoch: number | null = null;
  private readonly stopObservingResize: () => void;
  private readonly scrollbarThumb: HTMLDivElement;
  private snapshot: GhosttySnapshot | null = null;
  // Scrollback search reads the entire terminal. Selection and scrolling do
  // not change screen coordinates, but output and reflow do.
  private findCache: {
    query: string;
    matches: readonly TerminalFindMatch[];
    source: { text: string; start: { x: number; y: number } } | null;
  } | null = null;
  private highlightedQuery = "";
  private frame = 0;
  private synchronizedRenderTimer: number | null = null;
  private cursorTimer: number | null = null;
  private compositionInputToSuppress: string | null = null;
  private compositionSuppressionTimer: number | null = null;
  private cursorOn = true;
  private cursorBlinkEndsAt = 0;
  private renderedCursorY: number | null = null;
  private renderedCommandsVersion = 0;
  private showsCommandMarks = false;
  private inputHighlighter: TerminalInputHighlighter | null = null;
  private previousInputRows: readonly number[] = [];
  private submittedInputStyles = new WeakMap<object, SubmittedInputStyles>();
  private styledInput: { text: string; styles: readonly TerminalInputStyle[] } | null = null;
  private optionAsAlt: OptionAsAlt = "off";
  /** Events name the side only when an Option key itself is pressed. */
  private readonly heldOptionKeys = new Set<string>();
  private forceFullRender = true;
  private scrollbarDirty = true;
  private scrollbarState: GhosttyScrollbar | null = null;
  private scrollbarPress: TerminalPress | null = null;
  private scrollbarPointerOffset = 0;
  private disposed = false;
  private resizeNotifyTimer: number | null = null;
  private originY = CONTENT_PADDING;
  private mountHeight = 0;
  private selectionEnd: { x: number; y: number } | null = null;
  private selectionPressCell: { x: number; y: number } | null = null;
  private selectionAnchorScreen: { x: number; y: number } | null = null;
  private selectionMode: "cell" | "word" | "line" = "cell";
  private selectionBase: {
    start: { x: number; y: number };
    end: { x: number; y: number };
  } | null = null;
  private selectionScrollTimer: number | null = null;
  private selectionScrollDelta = 0;
  private selectionPointer: { x: number; y: number } | null = null;
  // The non-touch press the canvas holds captured, whatever it is doing.
  private canvasPress: TerminalPress | null = null;
  private mouseReportingPointerId: number | null = null;
  private mouseReportingButton: number | null = null;
  private linkActivationPointerId: number | null = null;
  private linkActivationLink: TerminalLinkWithRange | null = null;
  private linkActivationValidation: Promise<boolean> | undefined;
  private linkActivationRequestId = 0;
  private linkActivationOrigin: {
    x: number;
    y: number;
    clickCount: number;
  } | null = null;
  private hoveredLink: TerminalLinkWithRange | null = null;
  private explicitHoverRange: TerminalLinkWithRange | null = null;
  // Pointer moves and repaints rescan the same wrapped line; extraction depends only on its text.
  private hoverLinkScan: {
    readonly line: string;
    readonly matches: readonly TerminalLinkMatch[];
  } | null = null;
  private hoverPointer: { x: number; y: number } | null = null;
  private linkHoverCandidate: TerminalLinkWithRange | null = null;
  private linkHoverTimer: number | null = null;
  private linkRowStability: Array<{
    row: GhosttySnapshot["rowData"][number];
    changedAt: number;
  }> = [];
  private selectionClickSequence: TerminalSelectionClickSequence | null = null;
  private selectionMoved = false;
  private composing = false;
  private focused = false;
  private resizeNotified = false;
  private canvasConfigured = false;
  private canvasDevicePixelRatio = 0;
  private pendingCanvasConfiguration: {
    readonly width: number;
    readonly height: number;
    readonly ratio: number;
  } | null = null;
  private theme: GhosttyTheme;
  // App capture can hide keydowns, so only encoded presses qualify for Kitty releases.
  private readonly encodedKeyCodes = new Set<string>();
  private pasteShortcutToken = 0;
  // Chromium can deliver native paste after the clipboard read resolves.
  // Suppress its duplicate only for the current shortcut gesture.
  private pasteShortcutGesture: { code: string; readText: string; readFiles: boolean } | null =
    null;
  private copyShortcutToken = 0;
  private copyRow: { readonly cursor: number; readonly anchor: number } | null = null;
  private clearSelectionAfterCopy = false;
  private primedCopySelection = "";
  // The focused textarea is also the IME buffer, which has to be empty when text arrives in it.
  // It holds the cursor's line for screen readers only while keys come from a hardware keyboard,
  // which the terminal encodes itself; an on-screen keyboard or IME would edit a mirrored line.
  private hardwareKeys = false;
  // The cursor's line when Up or Down was sent to the shell, until the shell redraws it.
  private lineBeforeHistoryKey: string | null = null;
  private inputMirrored = false;
  // Firefox pastes PRIMARY after a middle click the terminal already pasted or reported.
  private middleClickHandled = false;
  private wheelRemainder = 0;
  private wheelTarget: "viewport" | "mouse" | "alternate" | null = null;
  private touchScroll: {
    pointerId: number;
    startX: number;
    startY: number;
    lastY: number;
    remainder: number;
    moved: boolean;
  } | null = null;
  private lastMouseMotionData: TerminalMouseReport | null = null;
  private mouseAnyEventTracking = false;
  private dprMedia: MediaQueryList | null = null;
  // Watch reduced motion changes to restart blink cycles that have no remaining timer.
  private readonly reducedMotionMedia = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  private inputLeft = -1;
  private inputTop = -1;

  private constructor(
    mount: HTMLElement,
    canvas: HTMLCanvasElement,
    input: HTMLTextAreaElement,
    private readonly accessibleOutput: HTMLPreElement,
    private readonly accessibleLine: HTMLDivElement,
    private readonly lineAnnouncement: HTMLDivElement,
    scrollbar: HTMLDivElement,
    scrollbarThumb: HTMLDivElement,
    context: CanvasRenderingContext2D,
    core: GhosttyTerminalCore,
    metrics: GhosttyCellMetrics,
    fontFamily: string,
    options: GhosttyTerminalSurfaceOptions,
    private readonly stopObservingI18n: () => void,
  ) {
    this.mount = mount;
    this.view = mount.ownerDocument.defaultView ?? window;
    this.canvas = canvas;
    this.input = input;
    this.scrollbar = scrollbar;
    this.scrollbarThumb = scrollbarThumb;
    this.context = context;
    this.core = core;
    this.mouseAnyEventTracking = core.isMouseAnyEventTracking();
    this.metrics = metrics;
    this.options = options;
    this.host = resolveGhosttyHost(options.host);
    this.visible = options.visible ?? true;
    this.theme = options.theme;
    this.fontFamily = fontFamily;
    this.requestedFontFamily = options.font?.family;
    this.fontSize = terminalFontSize(options.font?.size);
    this.installEvents();
    // The input is mounted before the core loads, so focus can land before the listeners.
    this.focused = input.ownerDocument.activeElement === input;
    this.watchDevicePixelRatio();
    this.reducedMotionMedia?.addEventListener("change", this.onReducedMotionChange);
    mount.ownerDocument.fonts.addEventListener("loadingdone", this.onFontsLoaded);
    this.stopObservingResize = this.host.observeResize(mount, () => this.fit());
  }

  static async create(
    mount: HTMLElement,
    options: GhosttyTerminalSurfaceOptions,
  ): Promise<GhosttyTerminalSurface> {
    const host = resolveGhosttyHost(options.host);
    const canvas = document.createElement("canvas");
    canvas.className = "block size-full cursor-text";
    canvas.style.touchAction = "pan-x pinch-zoom";
    canvas.setAttribute("aria-hidden", "true");

    const input = document.createElement("textarea");
    input.className = "t3-ghostty-input";
    input.autocapitalize = "off";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.wrap = "off";
    input.style.cssText =
      "position:absolute;left:4px;top:4px;width:1px;height:1px;opacity:0;padding:0;border:0;resize:none;pointer-events:none;" +
      // The canvas draws the cursor; the unseen caret here would still redraw the page as it blinks.
      "field-sizing:content;overflow:hidden;outline:none;caret-animation:manual;";

    const scrollbar = document.createElement("div");
    scrollbar.className =
      "group absolute top-1 right-px bottom-1 z-1 w-[var(--app-scrollbar-width)] cursor-default touch-none";
    scrollbar.setAttribute("role", "scrollbar");
    scrollbar.setAttribute("aria-orientation", "vertical");
    scrollbar.tabIndex = 0;
    scrollbar.hidden = true;
    const scrollbarThumb = document.createElement("div");
    scrollbarThumb.className =
      "absolute inset-x-px top-0 rounded-[3px] bg-[var(--app-scrollbar-thumb)] transition-[background-color] duration-[120ms] ease-[ease-out] group-hover:bg-[var(--app-scrollbar-thumb-hover)] group-focus-visible:bg-[var(--app-scrollbar-thumb-hover)]";
    scrollbar.append(scrollbarThumb);
    const updateAccessibleNames = () => {
      const labels = host.labels();
      input.setAttribute("aria-label", labels.input);
      scrollbar.setAttribute("aria-label", labels.scrollback);
    };
    // Keep output available in browse mode without announcing every streaming write.
    const accessibleOutput = document.createElement("pre");
    accessibleOutput.className = "sr-only";
    // The input's description: the cursor's line while the input itself has to stay empty.
    // Hidden, so browse mode reads the line once, in the output above.
    const accessibleLine = document.createElement("div");
    accessibleLine.id = `t3-ghostty-line-${++accessibleLineIds}`;
    accessibleLine.hidden = true;
    input.setAttribute("aria-describedby", accessibleLine.id);
    // Speaks a recalled command: the shell redraws the line after the screen reader has
    // already read the focused input for the arrow key.
    const lineAnnouncement = document.createElement("div");
    lineAnnouncement.className = "sr-only";
    lineAnnouncement.setAttribute("aria-live", "polite");
    lineAnnouncement.setAttribute("aria-atomic", "true");
    mount.replaceChildren(
      canvas,
      accessibleOutput,
      accessibleLine,
      lineAnnouncement,
      input,
      scrollbar,
    );

    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Canvas 2D is unavailable");
    context.fillStyle = `rgb(${options.theme.background.r}, ${options.theme.background.g}, ${options.theme.background.b})`;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const stopObservingI18n = host.subscribeLabels(updateAccessibleNames);
    try {
      await updateAccessibleNames();
      const fontSize = terminalFontSize(options.font?.size);
      try {
        // Load bundled fonts before measuring; fallback metrics would size the wrong grid.
        await ensureTerminalSymbolsFont(mount.ownerDocument);
      } catch {}
      const fontFamily = await loadTerminalFontFamily(
        host,
        mount.ownerDocument.fonts,
        options.font?.family,
        fontSize,
      );
      const metrics = measureGhosttyCell(context, fontSize, fontFamily);
      const grid = terminalGridSize(
        mount.clientWidth,
        mount.clientHeight,
        metrics,
        SIDE_PADDING,
        CONTENT_PADDING,
      );
      const core = await GhosttyTerminalCore.create(
        grid.cols,
        grid.rows,
        metrics.width,
        metrics.height,
        options.theme,
        options.onReply,
        options.historyLines,
      );
      const surface = new GhosttyTerminalSurface(
        mount,
        canvas,
        input,
        accessibleOutput,
        accessibleLine,
        lineAnnouncement,
        scrollbar,
        scrollbarThumb,
        context,
        core,
        metrics,
        fontFamily,
        options,
        stopObservingI18n,
      );
      surface.fit();
      return surface;
    } catch (error) {
      stopObservingI18n();
      throw error;
    }
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.visible === visible) return;
    this.visible = visible;
    this.restartCursorBlink();
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    if (!visible) {
      this.cancelPendingPaste();
      if (this.composing) this.input.style.opacity = "0";
      this.linkActivationRequestId += 1;
      this.clearHoveredLink();
      this.linkRowStability = [];
      this.cancelRender();
      this.setSelectionAutoscroll(0);
      return;
    }
    this.fit();
  }

  write(data: string): void {
    if (this.disposed) return;
    this.findCache = null;
    this.core.write(
      data,
      this.synchronizedRenderTimer === null
        ? undefined
        : () => this.cancelSynchronizedRenderTimer(),
    );
    this.synchronizeMouseTrackingState();
    this.restartCursorBlink();
    this.scrollbarDirty = true;
    this.requestRender();
  }

  resetAndWrite(data: string): void {
    if (this.disposed) return;
    this.cancelSynchronizedRenderTimer();
    this.lastMouseMotionData = null;
    this.wheelRemainder = 0;
    this.wheelTarget = null;
    this.findCache = null;
    this.core.resetAndWrite(data);
    this.synchronizeMouseTrackingState();
    this.restartCursorBlink();
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.requestRender();
  }

  setTheme(theme: GhosttyTheme): void {
    if (this.disposed) return;
    this.theme = theme;
    this.core.setTheme(theme);
    this.forceFullRender = true;
    this.requestRender();
  }

  setOptionAsAlt(optionAsAlt: OptionAsAlt): void {
    this.optionAsAlt = optionAsAlt;
  }

  private treatsOptionAsAlt(event: KeyboardEvent): boolean {
    if (this.optionAsAlt === "off" || !event.altKey || !isMacPlatform(navigator.platform)) {
      return false;
    }
    return (
      this.optionAsAlt === "both" ||
      this.heldOptionKeys.has(this.optionAsAlt === "left" ? "AltLeft" : "AltRight")
    );
  }

  private trackOptionKey(event: KeyboardEvent): void {
    if (event.key !== "Alt") {
      // A release in another window goes unseen.
      if (!event.altKey) this.heldOptionKeys.clear();
    } else if (event.type === "keydown") this.heldOptionKeys.add(event.code);
    else this.heldOptionKeys.delete(event.code);
  }

  setCursor(cursor: GhosttyCursor): void {
    if (this.disposed) return;
    this.core.setCursor(cursor);
    this.restartCursorBlink();
    this.requestRender();
  }

  refreshLinkActivation(): void {
    if (this.disposed) return;
    this.refreshHoveredLink();
  }

  /** Mount height, in CSS pixels, that shows exactly `rows` rows at the current font. */
  heightForRows(rows: number): number {
    return Math.ceil(rows * this.metrics.height + CONTENT_PADDING * 2);
  }

  async setFont(font: GhosttyTerminalFont): Promise<void> {
    if (this.disposed) return;
    const fontSize = terminalFontSize(font.size);
    // Commit fields with loaded metrics; the epoch makes the newest overlapping call win.
    const epoch = ++this.fontEpoch;
    this.pendingFontEpoch = epoch;
    const fontFamily = await loadTerminalFontFamily(
      this.host,
      this.mount.ownerDocument.fonts,
      font.family,
      fontSize,
    );
    if (this.disposed || epoch !== this.fontEpoch) return;
    this.pendingFontEpoch = null;
    this.fontFamily = fontFamily;
    this.requestedFontFamily = font.family;
    this.fontSize = fontSize;
    this.applyFontMetrics();
  }

  private applyFontMetrics(): void {
    this.metrics = measureGhosttyCell(this.context, this.fontSize, this.fontFamily);
    if (this.composing) this.sizeComposition();
    this.findCache = null;
    this.core.resize(this.cols, this.rows, this.metrics.width, this.metrics.height);
    this.inputLeft = -1;
    this.inputTop = -1;
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.fit();
    this.requestRender();
  }

  private readonly onReducedMotionChange = () => {
    if (this.disposed) return;
    // Restart from render; reduced motion left the steady cursor with no blink timer.
    this.restartCursorBlink();
    this.requestRender();
  };

  private readonly onFontsLoaded = () => {
    if (this.disposed) return;
    // Explicit loads validate and apply the newest request; ignore their events for the old face.
    if (this.pendingFontEpoch !== null) return;
    const fontFamily = terminalFontFamily(this.host, this.requestedFontFamily);
    if (fontFamily !== this.fontFamily) {
      this.fontFamily = fontFamily;
      this.applyFontMetrics();
      return;
    }
    const metrics = measureGhosttyCell(this.context, this.fontSize, this.fontFamily);
    if (
      metrics.width === this.metrics.width &&
      metrics.height === this.metrics.height &&
      metrics.baseline === this.metrics.baseline
    ) {
      return;
    }
    this.applyFontMetrics();
  };

  /** The grid that would fill this surface, which can differ from the shared one it draws. */
  get fittingGrid(): { readonly cols: number; readonly rows: number } {
    return { cols: this.measuredCols, rows: this.measuredRows };
  }

  resendSize(): void {
    this.resizeNotified = false;
    this.fit();
  }

  fit(): boolean {
    if (this.disposed || !this.visible) return false;
    const width = this.mount.clientWidth;
    const height = this.mount.clientHeight;
    if (width <= 0 || height <= 0) {
      this.hasSize = false;
      this.forceFullRender = true;
      this.cancelRender();
      return false;
    }
    this.hasSize = true;
    const grid = terminalGridSize(width, height, this.metrics, SIDE_PADDING, CONTENT_PADDING);
    const measuredChanged = grid.cols !== this.measuredCols || grid.rows !== this.measuredRows;
    this.measuredCols = grid.cols;
    this.measuredRows = grid.rows;
    const content = this.layOutContent(width, height);
    const ratio = this.view.devicePixelRatio || 1;
    const pixelWidth = Math.max(1, Math.round(content.width * ratio));
    const pixelHeight = Math.max(1, Math.round(content.height * ratio));
    let shouldRender = false;
    // First fit must install DPR even if backing size matches the canvas default.
    if (
      this.canvas.width !== pixelWidth ||
      this.canvas.height !== pixelHeight ||
      !this.canvasConfigured ||
      this.canvasDevicePixelRatio !== ratio
    ) {
      // A backing-size change clears the canvas. Apply it with the gated paint
      // so a DPR change cannot erase a frame while synchronized output is open.
      this.pendingCanvasConfiguration = { width: pixelWidth, height: pixelHeight, ratio };
      this.forceFullRender = true;
      this.scrollbarDirty = true;
      shouldRender = true;
    } else {
      // A resize can return to the painted size before its queued frame runs.
      this.pendingCanvasConfiguration = null;
    }
    this.mountHeight = content.height;
    // onResize is the only PTY resize channel, so the first successful fit must
    // notify even when the measured grid equals the 1x1 construction sentinel.
    if (measuredChanged || !this.resizeNotified) this.notifyResize();
    if (this.applyGrid()) shouldRender = true;
    // Repaint synchronously before paint so resize never stretches the old backing store.
    if (shouldRender || this.forceFullRender) this.renderFrame();
    return true;
  }

  /**
   * Other clients can share this PTY, so the server owns its grid. Drawing that grid
   * keeps wrapping and cursor positions in step with the PTY. While it answers our own
   * resize it lags, so it is clamped to this surface's fit; another viewer's grid is
   * drawn whole, and panned where it does not fit.
   */
  setSharedGrid(grid: { readonly cols: number; readonly rows: number } | null): void {
    if (this.disposed) return;
    if (this.sharedGrid?.cols === grid?.cols && this.sharedGrid?.rows === grid?.rows) return;
    this.sharedGrid = grid;
    const answered = grid ? this.reportedGrids.indexOf(`${grid.cols}x${grid.rows}`) : -1;
    this.followsShared = grid !== null && answered === -1;
    if (answered !== -1) this.reportedGrids.splice(0, answered);
    this.settleSharedSize();
    if (!this.hasSize) return;
    if (this.visible) this.fit();
    else this.applyGrid();
  }

  private readonly settleSharedSize = () => {
    if (this.sharedSizeTimer !== null) window.clearTimeout(this.sharedSizeTimer);
    this.sharedSizeTimer = null;
    if (!this.sharedGridDiffers()) {
      this.reportSharedSize(false);
      return;
    }
    this.sharedSizeTimer = window.setTimeout(() => {
      this.sharedSizeTimer = null;
      const differs = this.sharedGridDiffers();
      if (differs && !this.followsShared) {
        this.followsShared = true;
        this.fit();
      }
      this.reportSharedSize(differs);
    }, SHARED_SIZE_SETTLE_MS);
  };

  private sharedGridDiffers(): boolean {
    return (
      this.sharedGrid !== null &&
      (this.sharedGrid.cols !== this.measuredCols || this.sharedGrid.rows !== this.measuredRows)
    );
  }

  private reportSharedSize(differs: boolean): void {
    if (this.sharedSizeDiffers === differs) return;
    this.sharedSizeDiffers = differs;
    this.options.onSharedSizeChange?.(differs);
  }

  private drawnGrid(): { readonly cols: number; readonly rows: number } {
    const measured = this.fittingGrid;
    if (this.sharedGrid === null) return measured;
    if (this.followsShared) return this.sharedGrid;
    return {
      cols: Math.min(this.sharedGrid.cols, measured.cols),
      rows: Math.min(this.sharedGrid.rows, measured.rows),
    };
  }

  private pans(): boolean {
    const { cols, rows } = this.drawnGrid();
    return cols > this.measuredCols || rows > this.measuredRows;
  }

  /** Sizes the canvas to the drawn grid, or to the mount when all of it fits. */
  private layOutContent(width: number, height: number): { width: number; height: number } {
    const pans = this.pans();
    const { cols, rows } = this.drawnGrid();
    const content = {
      width: Math.max(width, pans ? Math.ceil(cols * this.metrics.width) + SIDE_PADDING * 2 : 0),
      height: Math.max(height, pans ? this.heightForRows(rows) : 0),
    };
    this.mount.style.overflow = pans ? "auto" : "";
    this.mount.style.scrollbarWidth = pans ? "none" : "";
    this.canvas.style.width = pans ? `${content.width}px` : "";
    this.canvas.style.height = pans ? `${content.height}px` : "";
    return content;
  }

  private canPan(deltaY: number): boolean {
    if (!this.pans()) return false;
    const { scrollTop, scrollHeight, clientHeight } = this.mount;
    return deltaY < 0 ? scrollTop > 0 : scrollTop + clientHeight < scrollHeight - 1;
  }

  private readonly onPan = () => {
    this.scrollbar.style.translate = `${this.mount.scrollLeft}px ${this.mount.scrollTop}px`;
  };

  private panToCursor(left: number, top: number): void {
    const { mount, metrics } = this;
    const x = Math.max(
      left + metrics.width + SIDE_PADDING - mount.clientWidth,
      Math.min(mount.scrollLeft, left - SIDE_PADDING),
    );
    const y = Math.max(
      top + metrics.height + CONTENT_PADDING - mount.clientHeight,
      Math.min(mount.scrollTop, top - CONTENT_PADDING),
    );
    mount.scrollTo(x, y);
  }

  private applyGrid(): boolean {
    const { cols, rows } = this.drawnGrid();
    if (cols === this.cols && rows === this.rows) return false;
    this.cols = cols;
    this.rows = rows;
    this.findCache = null;
    this.core.resize(cols, rows, this.metrics.width, this.metrics.height);
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    return true;
  }

  /**
   * The local grid reflows immediately, but the PTY only hears about settled
   * dimensions: notifying on every drag step makes the shell reprint its
   * prompt mid-drag, which reads as jitter.
   */
  private notifyResize(): void {
    this.resizeNotified = true;
    if (this.resizeNotifyTimer !== null) window.clearTimeout(this.resizeNotifyTimer);
    this.resizeNotifyTimer = window.setTimeout(() => {
      this.resizeNotifyTimer = null;
      if (!this.disposed) this.reportSize();
    }, 150);
  }

  private reportSize(): void {
    const { cols, rows } = this.fittingGrid;
    this.reportedGrids.push(`${cols}x${rows}`);
    this.options.onResize(cols, rows);
    this.settleSharedSize();
  }

  // Flush on release so immediate typing reaches a shell with the settled width.
  private readonly onWindowPointerRelease = () => {
    if (this.disposed || this.resizeNotifyTimer === null) return;
    this.fit();
    if (this.resizeNotifyTimer === null) return;
    window.clearTimeout(this.resizeNotifyTimer);
    this.resizeNotifyTimer = null;
    this.reportSize();
  };

  focus(): void {
    if (this.disposed || !this.visible) return;
    this.input.focus({ preventScroll: true });
  }

  /** Claims before reading; later shortcut or native pastes supersede the pending read. */
  async pasteFromClipboard(
    readText: () => Promise<string | File[]>,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    const token = ++this.pasteShortcutToken;
    const text = await readText();
    if (!this.visible || this.disposed || this.pasteShortcutToken !== token || !isCurrent()) return;
    this.pasteShortcutToken += 1;
    if (typeof text === "string") this.paste(text);
    else if (text.length > 0) this.options.onPasteFiles?.(text);
  }

  /** Types `text` as a paste. A risky one waits for the person when the app asks to confirm. */
  paste(text: string): void {
    if (this.disposed || text.length === 0) return;
    const { confirmPaste } = this.options;
    if (!confirmPaste || !isRiskyPaste(text) || this.core.acceptsPasteAsBlock()) {
      this.sendPaste(text);
      return;
    }
    void confirmPaste(text).then((confirmed) => {
      if (this.disposed) return;
      if (confirmed === true) this.sendPaste(text);
      if (confirmed !== "edit") this.focus();
    });
  }

  acceptsPasteAsBlock(): boolean {
    return this.core.acceptsPasteAsBlock();
  }

  encodePaste(text: string): string {
    return this.core.encodePaste(text);
  }

  private sendPaste(text: string): void {
    const encoded = this.encodePaste(text);
    if (encoded.length > 0) this.options.onData(encoded);
  }

  // The terminal selection is the only browser-readable PRIMARY-like buffer.
  private pasteTerminalSelection(): boolean {
    const selection = this.getSelection();
    if (selection.length === 0) return false;
    void this.pasteFromClipboard(() => Promise.resolve(selection));
    return true;
  }

  hasSelection(): boolean {
    return this.core.selectionText().length > 0;
  }

  getSelection(): string {
    return this.core.selectionText();
  }

  /** The selection with one line per terminal row, soft-wrapped rows included. */
  getSelectionRows(): string {
    return this.core.selectionText({ unwrap: false });
  }

  /** An upper bound on the selection's size, read without formatting its text. */
  getSelectionCellCount(): number {
    const range = this.core.selectionRange();
    return range ? (Math.abs(range.end.y - range.start.y) + 1) * this.cols : 0;
  }

  selectAll(): void {
    this.linkActivationRequestId += 1;
    this.clearPrimedCopy();
    const range = this.core.selectAll();
    this.selectionAnchorScreen = range?.start ?? null;
    this.selectionEnd = range ? this.core.screenPointToViewport(range.end.x, range.end.y) : null;
    this.selectionMode = "cell";
    this.selectionBase = null;
    this.setSelectionAutoscroll(0);
    this.options.onSelectionChange();
    this.forceFullRender = true;
    this.requestRender();
  }

  getSelectionPosition(): GhosttySelectionPosition | null {
    // Ask Ghostty rather than the gesture's coordinates, which go stale once
    // output scrolls the selected rows (alternate screen, scrollback pruning).
    const range = this.hasSelection() ? this.core.selectionRange() : null;
    if (!range) return null;
    const { start, end } = range;
    const before = start.y < end.y || (start.y === end.y && start.x <= end.x);
    return before ? { start, end } : { start: end, end: start };
  }

  /** Reports the copied rows to the host, which may point them out. */
  showCopied(): void {
    const range = this.options.onCopy ? this.getSelectionPosition() : null;
    const view = this.readScrollbarState();
    if (range === null) return;
    const { width, height } = this.metrics;
    const offset = view?.offset ?? 0;
    const rows: TerminalCellRect[] = [];
    const first = Math.max(range.start.y, offset);
    const last = Math.min(range.end.y, offset + this.rows - 1);
    for (let y = first; y <= last; y += 1) {
      const start = y === range.start.y ? range.start.x : 0;
      const end = y === range.end.y ? range.end.x + 1 : this.cols;
      rows.push({
        left: SIDE_PADDING + start * width,
        top: this.originY + (y - offset) * height,
        width: (end - start) * width,
        height,
      });
    }
    this.options.onCopy?.(rows);
  }

  clearSelection({ source = "user" }: { source?: "user" | "output" } = {}): void {
    if (source === "user") this.linkActivationRequestId += 1;
    this.clearPrimedCopy();
    this.core.clearSelection();
    this.copyRow = null;
    this.selectionEnd = null;
    this.selectionAnchorScreen = null;
    this.selectionMode = "cell";
    this.selectionBase = null;
    this.setSelectionAutoscroll(0);
    this.options.onSelectionChange();
    // Selection highlights span rows Ghostty may not mark dirty for this change.
    this.forceFullRender = true;
    this.requestRender();
  }

  selectHistoryRows(
    move: "current" | "previous" | "next" | "page-up" | "page-down" | "first" | "last",
    extend = false,
  ): void {
    const viewport = this.readScrollbarState();
    if (viewport === null) return;
    const selection = this.core.selectionRange();
    const cursor = this.snapshot?.cursorY ?? -1;
    const current =
      this.copyRow?.cursor ??
      selection?.end.y ??
      viewport.offset + (cursor >= 0 ? cursor : viewport.len - 1);
    const destination =
      move === "first"
        ? 0
        : move === "last"
          ? viewport.total - 1
          : current +
            (move === "previous"
              ? -1
              : move === "next"
                ? 1
                : move === "page-up"
                  ? -viewport.len
                  : move === "page-down"
                    ? viewport.len
                    : 0);
    const line = Math.max(0, Math.min(viewport.total - 1, destination));
    if (line < viewport.offset) this.scrollViewport(line - viewport.offset);
    else if (line >= viewport.offset + viewport.len) {
      this.scrollViewport(line - viewport.offset - viewport.len + 1);
    }
    const anchor = extend ? (this.copyRow?.anchor ?? current) : line;
    this.copyRow = { cursor: line, anchor };
    this.linkActivationRequestId += 1;
    this.clearPrimedCopy();
    this.core.setSelection(
      { x: anchor > line ? this.cols - 1 : 0, y: anchor, tag: 2 },
      { x: anchor > line ? 0 : this.cols - 1, y: line, tag: 2 },
    );
    this.selectionAnchorScreen = { x: 0, y: anchor };
    this.selectionEnd = this.core.screenPointToViewport(this.cols - 1, line);
    this.selectionMode = "cell";
    this.selectionBase = null;
    this.options.onSelectionChange();
    this.forceFullRender = true;
    this.requestRender();
  }

  clearFindCache(): void {
    this.findCache = null;
  }

  /** Marks every match on screen until the query is empty. */
  highlightMatches(query: string): void {
    if (this.disposed || this.highlightedQuery === query) return;
    this.highlightedQuery = query;
    this.forceFullRender = true;
    this.requestRender();
  }

  /** Matches in the scrollback and screen, top to bottom. A match does not span a soft wrap. */
  findMatches(query: string): readonly TerminalFindMatch[] {
    if (this.findCache?.query === query) return this.findCache.matches;
    let source = this.findCache?.source;
    this.findCache = null;
    if (query.length === 0) return [];
    if (!source) {
      const previous = this.core.selectionRange();
      const all = this.core.selectAll();
      const text = all ? this.core.selectionText({ unwrap: false }) : "";
      if (previous) {
        this.core.setSelection({ ...previous.start, tag: 2 }, { ...previous.end, tag: 2 });
      } else {
        this.core.clearSelection();
      }
      if (!all) return [];
      source = { text, start: all.start };
    }
    const { text, start } = source;
    const matches: TerminalFindMatch[] = [];
    text.split(/\r?\n/).forEach((line, offset) => {
      // Ghostty's select-all starts after the first row's leading blanks; reveal reads the whole row.
      const row = offset === 0 ? " ".repeat(start.x) + line : line;
      const count = countThreadSearchOccurrences(row, query);
      for (let index = 0; index < count; index += 1) {
        matches.push({ row: start.y + offset, index });
      }
    });
    // Bound retained scrollback while typing; reflow and output already invalidate the cache.
    // An empty read can be a formatter allocation failure, so retry it on the next query.
    const keep = text.length > 0 && text.length <= 1_048_576;
    this.findCache = { query, matches, source: keep ? source : null };
    return matches;
  }

  /** Scrolls a match into view and selects it, which paints it in the selection color. */
  revealMatch(match: TerminalFindMatch, query: string): void {
    this.copyRow = null;
    const state = this.readScrollbarState();
    if (state !== null && (match.row < state.offset || match.row >= state.offset + state.len)) {
      this.scrollViewport(match.row - state.offset - Math.floor(state.len / 2));
    }
    const point = this.core.screenPointToViewport(0, match.row);
    if (point === null) return;
    // Columns come from the cells, as wide characters take two columns for one character.
    // Read them directly: a render can defer during synchronized output and leave the snapshot stale.
    // The full render requested below repaints every row this read marked clean.
    this.snapshot = this.core.snapshot();
    const row = this.snapshot.rowData[point.y];
    if (!row) return;
    const ranges = findColumnsInRow(row, query);
    const range = ranges[Math.min(match.index, ranges.length - 1)];
    if (!range) return;
    const { start, end } = range;
    this.linkActivationRequestId += 1;
    this.clearPrimedCopy();
    this.core.setSelection({ x: start, y: point.y }, { x: end, y: point.y });
    this.selectionAnchorScreen = { x: start, y: match.row };
    this.selectionEnd = { x: end, y: point.y };
    this.selectionMode = "cell";
    this.selectionBase = null;
    this.options.onSelectionChange();
    this.forceFullRender = true;
    this.requestRender();
  }

  /** Whether to draw how each command the shell reported ended. Off until set. */
  setCommandMarks(shown: boolean): void {
    if (this.disposed || this.showsCommandMarks === shown) return;
    this.showsCommandMarks = shown;
    this.forceFullRender = true;
    this.requestRender();
  }

  setInputHighlighter(highlight: TerminalInputHighlighter | null): void {
    if (this.disposed || this.inputHighlighter === highlight) return;
    this.inputHighlighter = highlight;
    this.styledInput = null;
    this.submittedInputStyles = new WeakMap();
    this.requestRender();
  }

  private snapshotWithInputStyles(
    snapshot: GhosttySnapshot,
    firstRow: number | undefined,
  ): GhosttySnapshot {
    const styledRows = new Map<number, GhosttyRow>();
    if (this.inputHighlighter && firstRow !== undefined) {
      for (const command of this.core.commands.submittedInputs(firstRow, snapshot.rows)) {
        const { key, start, end, outputEnd } = command;
        const finished = outputEnd !== null;
        let cached = this.submittedInputStyles.get(key);
        if (!cached || cached.finished !== finished) {
          const gridText =
            end.y - start.y > 1024
              ? ""
              : this.core.textBetween(start, end, snapshot.cols).trimEnd();
          const text =
            command.commandLine && gridText.startsWith(command.commandLine)
              ? command.commandLine
              : gridText;
          const output =
            outputEnd && text.length > 0
              ? this.core.textBetween(
                  end,
                  outputEnd.y > end.y + 4 ? { x: 0, y: end.y + 4 } : outputEnd,
                  snapshot.cols,
                )
              : "";
          const missingPrograms = new Set(
            Array.from(
              output.matchAll(/^zsh: command not found: (\S+)\s*$/gmu),
              (match) => match[1]!,
            ),
          );
          cached = {
            text,
            finished,
            styles:
              missingPrograms.size === 0 && this.styledInput?.text === text
                ? this.styledInput.styles
                : text.length > 0 && text.length <= 1024
                  ? missingPrograms.size > 0
                    ? this.inputHighlighter(text, missingPrograms)
                    : this.inputHighlighter(text)
                  : [],
            cols: snapshot.cols,
            offsets: new Map(),
          };
          this.submittedInputStyles.set(key, cached);
        }
        if (!cached.styles.length) continue;
        const first = Math.max(firstRow, start.y);
        const last = Math.min(firstRow + snapshot.rows - 1, end.y);
        if (cached.cols !== snapshot.cols) {
          cached.cols = snapshot.cols;
          cached.offsets.clear();
        }
        const rowOffset = first - start.y;
        let offset = 0;
        if (rowOffset > 0) {
          offset =
            cached.offsets.get(rowOffset) ??
            this.core.textBetween(start, { x: 0, y: first }, snapshot.cols).length;
          cached.offsets.set(rowOffset, offset);
        }
        const cells: { row: number; column: number; start: number; end: number }[] = [];
        for (let y = first; y <= last && offset < cached.text.length; y++) {
          const row = snapshot.rowData[y - firstRow]!;
          const limit = y === end.y ? end.x : row.cells.length;
          for (let column = y === start.y ? start.x : 0; column < limit; column++) {
            const cell = row.cells[column]!;
            const glyph = terminalCellText(cell);
            if (!glyph || !cached.text.startsWith(glyph, offset)) continue;
            if (
              !cell.invisible &&
              !cell.underline &&
              ghosttyColorsEqual(cell.foreground, snapshot.foreground)
            ) {
              cells.push({ row: y - firstRow, column, start: offset, end: offset + glyph.length });
            }
            offset += glyph.length;
          }
          if (cached.text[offset] === "\n") offset++;
        }
        this.applyInputStyles(snapshot, styledRows, cells, cached.styles);
      }
    }
    const start =
      this.inputHighlighter &&
      !this.composing &&
      firstRow !== undefined &&
      snapshot.cursorVisible &&
      !this.core.isMouseTracking()
        ? this.core.commands.plainInputStart()
        : null;
    if (start && firstRow !== undefined) {
      const row = start.y - firstRow;
      if (row >= 0 && row <= snapshot.cursorY && row < snapshot.rows) {
        this.styleInputRows(snapshot, start.x, row, styledRows);
      }
    }
    if (!styledRows.size && !this.previousInputRows.length) return snapshot;
    const dirtyRows = new Set([
      ...snapshot.dirtyRows,
      ...this.previousInputRows,
      ...styledRows.keys(),
    ]);
    this.previousInputRows = [...styledRows.keys()];
    return {
      ...snapshot,
      dirtyRows,
      rowData: snapshot.rowData.map((row, index) => styledRows.get(index) ?? row),
    };
  }

  private styleInputRows(
    snapshot: GhosttySnapshot,
    startColumn: number,
    startRow: number,
    styledRows: Map<number, GhosttyRow>,
  ): void {
    let text = "";
    const cells: { row: number; column: number; start: number; end: number }[] = [];
    let y = startRow;
    for (; y < snapshot.rows; y++) {
      const row = snapshot.rowData[y];
      const from = y === startRow ? startColumn : 0;
      if (!row || (y > startRow && !row.isWrapContinuation)) return;
      for (let column = from; column < row.cells.length; column++) {
        const cell = row.cells[column]!;
        const glyph = terminalCellText(cell);
        if (!glyph) continue;
        if (
          cell.invisible ||
          cell.underline ||
          !ghosttyColorsEqual(cell.foreground, snapshot.foreground)
        )
          return;
        cells.push({ row: y, column, start: text.length, end: text.length + glyph.length });
        text += glyph;
        if (text.length > 1024) return;
      }
      if (!row.wrapsToNext) break;
    }
    if (y < snapshot.cursorY || y >= snapshot.rows) return;
    text = text.trimEnd();
    if (!text) return;
    if (this.styledInput?.text !== text) {
      this.styledInput = { text, styles: this.inputHighlighter?.(text) ?? [] };
    }
    this.applyInputStyles(snapshot, styledRows, cells, this.styledInput.styles);
  }

  private applyInputStyles(
    snapshot: GhosttySnapshot,
    styledRows: Map<number, GhosttyRow>,
    cells: readonly { row: number; column: number; start: number; end: number }[],
    styles: readonly TerminalInputStyle[],
  ): void {
    let index = 0;
    let current: GhosttyCell[] | undefined;
    let currentRow = -1;
    for (const cell of cells) {
      while (styles[index] && styles[index]!.end <= cell.start) index++;
      const style = styles[index];
      if (!style) break;
      if (style.start >= cell.end) continue;
      const row = snapshot.rowData[cell.row]!;
      if (cell.row !== currentRow || !current) {
        current = [...(styledRows.get(cell.row) ?? row).cells];
        currentRow = cell.row;
        styledRows.set(currentRow, { ...row, cells: current });
      }
      const original = current[cell.column]!;
      current[cell.column] = {
        ...original,
        ...(style.color && { foreground: style.color }),
        ...(style.underline && { underline: true, underlineColor: style.underline }),
      };
    }
  }

  /** Scrolls the prompt before or after the top row to the top. False when there is none. */
  jumpToCommand(direction: "previous" | "next"): boolean {
    const state = this.readScrollbarState();
    if (state === null || this.core.isAlternateScreen()) return false;
    const row = this.core.commands.adjacentRow(state.offset, direction);
    if (row === null) return false;
    this.scrollViewport(row - state.offset);
    return true;
  }

  /** The command under the pointer, as text. Null outside a command the shell reported. */
  commandAt(event: { readonly clientX: number; readonly clientY: number }): {
    /** The first row of the prompt, counted from the oldest kept row. */
    readonly row: number;
    /** The prompt, the typed line and the output. */
    readonly text: () => string;
    /** Null when the command printed nothing. */
    readonly output: (() => string) | null;
  } | null {
    const state = this.readScrollbarState();
    if (state === null || this.core.isAlternateScreen()) return null;
    const command = this.core.commands.at(
      state.offset + this.cellAt(event.clientX, event.clientY).y,
    );
    if (!command) return null;
    const { start, outputStart, end } = command;
    const text = (from: typeof start) => () =>
      this.core.textBetween(from, end, this.cols).trimEnd();
    return { row: start.y, text: text(start), output: outputStart && text(outputStart) };
  }

  scrollToBottom(): void {
    this.core.scrollToBottom();
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.requestRender();
  }

  isAtBottom(): boolean {
    return this.core.isViewportActive();
  }

  isAlternateScreen(): boolean {
    return this.core.isAlternateScreen();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearHoveredLink();
    this.stopObservingResize();
    this.stopObservingI18n();
    this.mount.ownerDocument.fonts.removeEventListener("loadingdone", this.onFontsLoaded);
    this.dprMedia?.removeEventListener("change", this.onDevicePixelRatioChange);
    this.dprMedia = null;
    this.reducedMotionMedia?.removeEventListener("change", this.onReducedMotionChange);
    if (this.selectionScrollTimer !== null) window.clearInterval(this.selectionScrollTimer);
    if (this.resizeNotifyTimer !== null) {
      window.clearTimeout(this.resizeNotifyTimer);
      this.resizeNotifyTimer = null;
      this.options.onResize(this.measuredCols, this.measuredRows);
    }
    if (this.sharedSizeTimer !== null) window.clearTimeout(this.sharedSizeTimer);
    this.cancelRender();
    if (this.compositionSuppressionTimer !== null) {
      window.clearTimeout(this.compositionSuppressionTimer);
    }
    this.removeEvents();
    this.findCache = null;
    this.core.dispose();
    if (
      this.canvas.parentElement === this.mount ||
      this.input.parentElement === this.mount ||
      this.scrollbar.parentElement === this.mount
    ) {
      this.canvas.remove();
      this.accessibleOutput.remove();
      this.accessibleLine.remove();
      this.lineAnnouncement.remove();
      this.input.remove();
      this.scrollbar.remove();
    }
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    this.pansToCursor = true;
    // A consumed repeat still owes the original encoded press a release.
    if (!event.repeat) this.encodedKeyCodes.delete(event.code);
    this.setHardwareKeys(isTerminalHardwareKey(event, this.composing));
    this.clearLineAnnouncement();
    this.trackOptionKey(event);
    const optionAsAlt = this.treatsOptionAsAlt(event);
    if (isTerminalAltGraphText(event) && !optionAsAlt) return;
    if (!this.options.beforeKey(event)) return;
    // IME candidates belong to the textarea, even if the key also resembles
    // a local shortcut. Safari signals the initial composition with code 229.
    if (isTerminalCompositionKey(event, this.composing)) {
      // Option+E and other dead keys would start a composition; as Alt they are plain keys.
      if (!optionAsAlt || event.isComposing || this.composing) return;
    }
    const mac = isMacPlatform(navigator.platform);
    const primaryModifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const selectAllShortcut =
      resolveEventKeys(event).has("a") &&
      primaryModifier &&
      !event.altKey &&
      (mac ? !event.shiftKey : event.shiftKey);
    if (selectAllShortcut) {
      event.preventDefault();
      event.stopPropagation();
      this.selectAll();
      return;
    }
    const pageHistory =
      event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.key === "PageUp" || event.key === "PageDown");
    const jumpHistory =
      event.shiftKey &&
      !event.altKey &&
      primaryModifier &&
      (event.key === "Home" || event.key === "End");
    if ((pageHistory || jumpHistory) && !this.core.isAlternateScreen()) {
      const state = this.readScrollbarState();
      if (state !== null) {
        event.preventDefault();
        event.stopPropagation();
        const delta =
          event.key === "Home"
            ? -state.offset
            : event.key === "End"
              ? state.total - state.len - state.offset
              : Math.max(1, state.len) * (event.key === "PageUp" ? -1 : 1);
        this.scrollViewport(delta);
        return;
      }
    }
    const copyShortcut = isTerminalCopyShortcut(event);
    const selection = copyShortcut ? this.getSelection() : "";
    if (selection.length > 0) {
      // WebKit can omit copy without DOM selection. Ctrl+Shift+C and Ctrl+Insert need synthesized copy events.
      this.primeCopy(selection);
      if (event.shiftKey || event.key.toLowerCase() === "insert") {
        event.preventDefault();
        this.input.ownerDocument.execCommand("copy");
      } else {
        // Clear after plain non-mac Ctrl+C so the next press sends SIGINT.
        this.clearSelectionAfterCopy = !event.shiftKey && !isMacPlatform(navigator.platform);
        const clipboard = this.view.navigator.clipboard;
        if (typeof clipboard?.writeText === "function") {
          // Defer fallback writes until native copy can claim the token; browsers may omit copy events.
          const token = ++this.copyShortcutToken;
          void Promise.resolve().then(() => {
            if (this.disposed || this.copyShortcutToken !== token) return;
            void clipboard.writeText(selection).then(
              () => {
                if (this.disposed || this.copyShortcutToken !== token) return;
                if (this.clearSelectionAfterCopy) {
                  this.clearSelectionAfterCopy = false;
                  this.clearSelection();
                }
              },
              () => {
                if (this.copyShortcutToken === token) {
                  this.clearSelectionAfterCopy = false;
                }
              },
            );
          });
        }
      }
      return;
    }
    const copyChord =
      primaryModifier &&
      !event.altKey &&
      (mac ? !event.shiftKey : event.shiftKey || event.key.toLowerCase() === "insert");
    if (copyChord && copyShortcut) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (isTerminalPasteShortcut(event)) {
      if (this.input.readOnly) return;
      const gesture = { code: event.code, readText: "", readFiles: false };
      this.pasteShortcutGesture = gesture;
      const clipboard = this.view.navigator.clipboard;
      if (typeof clipboard?.readText === "function") {
        // Firefox and Safari lack clipboard-read permission and prompt even when
        // native paste arrives later. Only permission-aware browsers use the fallback.
        const token = ++this.pasteShortcutToken;
        this.view.setTimeout(async () => {
          try {
            const permission = await this.view.navigator.permissions.query({
              name: "clipboard-read" as PermissionName,
            });
            if (permission.state === "denied") return;
          } catch {
            return;
          }
          if (this.disposed || this.pasteShortcutToken !== token) return;
          try {
            const text = await clipboard.readText();
            if (this.disposed || this.pasteShortcutToken !== token || this.input.readOnly) return;
            if (text.length > 0) {
              this.pasteShortcutToken += 1;
              gesture.readText = text;
              this.paste(text);
            } else if (this.options.onPasteFiles) {
              const files = await readClipboardImages(clipboard);
              if (
                this.disposed ||
                this.pasteShortcutToken !== token ||
                this.input.readOnly ||
                files.length === 0
              )
                return;
              this.pasteShortcutToken += 1;
              gesture.readFiles = true;
              this.options.onPasteFiles(files);
            }
          } catch {
            // The native paste event can still deliver the clipboard.
          }
        }, 0);
      }
      return;
    }
    this.clearPrimedCopy();
    const data = this.core.encodeKey(event, "press", optionAsAlt);
    if (data.length === 0) return;
    // Don't insert delayed clipboard text into the prompt after an interrupt or EOF. Kitty
    // keyboard mode sends these keys as CSI u sequences rather than control bytes.
    if (
      data === "\x03" ||
      data === "\x04" ||
      (event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey &&
        /^[cd]$/i.test(event.key))
    )
      this.cancelPendingPaste();
    this.encodedKeyCodes.add(event.code);
    event.preventDefault();
    event.stopPropagation();
    const snapshot = this.snapshot;
    if (
      snapshot &&
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !this.core.isAlternateScreen()
    ) {
      this.lineBeforeHistoryKey = terminalCursorLine(
        snapshot.rowData,
        snapshot.cursorX,
        snapshot.cursorY,
      ).text.trimEnd();
    }
    this.options.onData(data);
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    this.trackOptionKey(event);
    // macOS can omit V keyup while Command is held.
    if (
      event.code === this.pasteShortcutGesture?.code ||
      event.key === "Meta" ||
      event.key === "Control" ||
      event.key === "Shift"
    ) {
      this.pasteShortcutGesture = null;
    }
    if (!this.encodedKeyCodes.delete(event.code)) return;
    if (isTerminalCompositionKey(event, this.composing)) {
      return;
    }
    // Ghostty emits release codes only for Kitty report-event-types sessions.
    const data = this.core.encodeKey(event, "release", this.treatsOptionAsAlt(event));
    if (data.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.options.onData(data);
  };

  // A release elsewhere must not leave a press for a later app shortcut to inherit.
  private readonly onWindowKeyUp = (event: KeyboardEvent) => {
    if (event.composedPath().includes(this.input)) return;
    this.trackOptionKey(event);
    this.encodedKeyCodes.delete(event.code);
  };

  // A fresh press proves a release was missed; repeats can span a focus round trip.
  private readonly onWindowKeyDown = (event: KeyboardEvent) => {
    if (!event.repeat) this.encodedKeyCodes.delete(event.code);
    // The key that opens or focuses the terminal never reaches the input.
    if (isTerminalHardwareKey(event, this.composing)) this.setHardwareKeys(true);
  };

  private setHardwareKeys(hardwareKeys: boolean): void {
    if (this.hardwareKeys === hardwareKeys) return;
    this.hardwareKeys = hardwareKeys;
    if (hardwareKeys) this.requestRender();
    else this.clearInputMirror();
  }

  private readonly onFocus = () => {
    this.setFocused(true);
    this.restartCursorBlink();
    this.requestRender();
  };

  private readonly onBlur = () => {
    if (this.composing) this.input.style.opacity = "0";
    this.setFocused(false);
    this.cancelPendingPaste();
    this.refreshHoveredLink();
    this.restartCursorBlink();
    this.requestRender();
  };

  // DOM focus events can repeat without a change; report only real transitions.
  private setFocused(focused: boolean): void {
    if (this.focused === focused) return;
    this.focused = focused;
    const data = this.core.encodeFocus(focused);
    if (data.length > 0) this.options.onData(data);
  }

  private readonly onDevicePixelRatioChange = () => {
    this.watchDevicePixelRatio();
    this.fit();
  };

  private watchDevicePixelRatio(): void {
    this.dprMedia?.removeEventListener("change", this.onDevicePixelRatioChange);
    // Resolution queries track only their initial ratio; re-arm after every change.
    this.dprMedia = this.view.matchMedia(`(resolution: ${this.view.devicePixelRatio}dppx)`);
    this.dprMedia.addEventListener("change", this.onDevicePixelRatioChange);
  }

  private primeCopy(selection: string): void {
    if (selection.length > 0) this.showCopied();
    this.primedCopySelection = selection;
    this.inputMirrored = false;
    primeTerminalCopyInput(this.input, selection);
  }

  private clearPrimedCopy(): void {
    clearPrimedTerminalCopyInput(this.input, this.primedCopySelection);
    this.primedCopySelection = "";
  }

  private readonly onCopyEvent = (event: ClipboardEvent) => {
    const selection = this.getSelection() || (this.inputMirrored ? "" : this.input.value);
    // Menu Copy skips keydown; prime the textarea even without clipboardData for the native action.
    this.primeCopy(selection);
    const result = applyTerminalCopyEvent(selection, event.clipboardData);
    if (result.preventDefault) event.preventDefault();
    if (result.claimWriteFallback) {
      // Native copy wrote successfully; invalidate writeText so it cannot overwrite a later copy.
      this.copyShortcutToken += 1;
      if (this.clearSelectionAfterCopy) {
        this.clearSelectionAfterCopy = false;
        this.clearSelection();
      }
    }
  };

  private cancelPendingPaste(): void {
    this.pasteShortcutToken += 1;
    this.pasteShortcutGesture = null;
  }

  private readonly onPaste = (event: ClipboardEvent) => {
    // Default textarea insertion would bypass bracketed-paste encoding through onInput.
    event.preventDefault();
    if (this.input.readOnly) return;
    const data = event.clipboardData?.getData("text/plain") ?? "";
    if (data.length === 0) {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length > 0) {
        const previous = this.pasteShortcutGesture;
        this.cancelPendingPaste();
        if (!previous?.readText && !previous?.readFiles) this.options.onPasteFiles?.(files);
      }
      return;
    }
    if (data === this.pasteShortcutGesture?.readText) {
      // The shortcut's clipboard read already sent this paste.
      this.pasteShortcutGesture = null;
      return;
    }
    // The native paste won the race with actual text; a pending clipboard read
    // must not double. An empty native paste leaves the read as the only path.
    this.pasteShortcutToken += 1;
    this.paste(data);
  };

  // Text is about to land in the textarea; the input handler reads the whole value as typed.
  private readonly onBeforeInput = () => {
    this.clearInputMirror();
  };

  private clearLineAnnouncement(): void {
    this.lineBeforeHistoryKey = null;
    if (this.lineAnnouncement.textContent !== "") this.lineAnnouncement.textContent = "";
  }

  private clearInputMirror(): void {
    if (!this.inputMirrored) return;
    this.inputMirrored = false;
    this.input.value = "";
  }

  private syncInputMirror(snapshot: GhosttySnapshot): void {
    if (this.composing || this.primedCopySelection.length > 0) return;
    const { text, caret } = this.focused
      ? terminalCursorLine(snapshot.rowData, snapshot.cursorX, snapshot.cursorY)
      : { text: "", caret: 0 };
    if (!this.focused) this.clearLineAnnouncement();
    // Shells can move cursor-home, erase, and redraw across frames; ignore unchanged or blank frames.
    if (this.lineBeforeHistoryKey !== null) {
      if (this.core.isAlternateScreen()) {
        this.clearLineAnnouncement();
      } else {
        const line = text.trimEnd();
        if (line.length > 0 && line !== this.lineBeforeHistoryKey) {
          this.lineBeforeHistoryKey = null;
          this.lineAnnouncement.textContent = text;
        }
      }
    }
    // An on-screen keyboard or IME needs the value empty, so the line is the description instead.
    const description = this.hardwareKeys ? "" : text;
    if (this.accessibleLine.textContent !== description) {
      this.accessibleLine.textContent = description;
    }
    if (!this.focused || !this.hardwareKeys) {
      this.clearInputMirror();
      return;
    }
    // A value left by anything else is typed text on its way to the input handler.
    if (!this.inputMirrored && this.input.value.length > 0) return;
    if (this.input.value !== text) this.input.value = text;
    this.inputMirrored = text.length > 0;
    if (this.input.selectionStart !== caret || this.input.selectionEnd !== caret) {
      this.input.setSelectionRange(caret, caret);
    }
  }

  private readonly onCompositionStart = () => {
    this.clearInputMirror();
    this.clearPrimedCopy();
    this.clearCompositionInputSuppression();
    this.composing = true;
    this.requestRender();
    // The PTY only receives committed text. Let the native textarea draw the
    // preedit and its selection at the cursor until the IME commits or cancels.
    this.sizeComposition();
    this.positionInput();
  };

  private sizeComposition(): void {
    const style = this.input.style;
    style.font = `${this.fontSize}px/${this.metrics.height}px ${this.fontFamily}`;
    if (style.fieldSizing === "content") {
      style.width = "auto";
      return;
    }

    // Without field-sizing, auto reserves 20 columns. Measure the actual text
    // and leave one pixel for the caret without forcing a DOM layout.
    this.context.save();
    this.context.font = style.font;
    const width = this.context.measureText(this.input.value).width;
    this.context.restore();
    style.width = `${Math.ceil(width) + 1}px`;
  }

  private readonly onCompositionEnd = (event: CompositionEvent) => {
    this.composing = false;
    this.requestRender();
    this.input.style.opacity = "0";
    this.input.style.width = "1px";
    this.input.style.transform = "";
    const data = this.input.value || event.data;
    if (data.length > 0) this.options.onData(data);
    this.input.value = "";
    this.compositionInputToSuppress = data;
    this.compositionSuppressionTimer = window.setTimeout(() => {
      this.compositionInputToSuppress = null;
      this.compositionSuppressionTimer = null;
    }, 100);
  };

  private readonly onInput = (event: Event) => {
    const inputEvent = event as InputEvent;
    if (this.composing) {
      if (this.input.style.fieldSizing !== "content") this.sizeComposition();
      return;
    }
    if (inputEvent.isComposing) return;
    const data = this.input.value || inputEvent.data || "";
    if (data === this.compositionInputToSuppress && isTerminalCompositionCommitInput(inputEvent)) {
      this.clearCompositionInputSuppression();
      this.input.value = "";
      return;
    }
    this.clearCompositionInputSuppression();
    if (data.length > 0) this.options.onData(data);
    this.input.value = "";
  };

  private clearCompositionInputSuppression(): void {
    if (this.compositionSuppressionTimer !== null) {
      window.clearTimeout(this.compositionSuppressionTimer);
      this.compositionSuppressionTimer = null;
    }
    this.compositionInputToSuppress = null;
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    this.linkActivationRequestId += 1;
    if (event.pointerType === "touch") {
      event.preventDefault();
      if (!event.isPrimary || this.touchScroll !== null) return;
      this.pansToCursor = false;
      this.touchScroll = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastY: event.clientY,
        remainder: 0,
        moved: false,
      };
      this.clearHoveredLink();
      this.canvas.setPointerCapture(event.pointerId);
      return;
    }
    this.focus();
    if (shouldReportTerminalMouse(this.core.isMouseTracking(), event)) {
      const button = ghosttyMouseButton(event.button);
      if (button === null) return;
      event.preventDefault();
      event.stopPropagation();
      this.clearHoveredLink("default");
      this.mouseReportingPointerId = event.pointerId;
      this.mouseReportingButton = button;
      this.sendMouse("press", button, event);
      this.middleClickHandled = event.button === 1;
      this.captureCanvasPress(event);
      return;
    }
    if (event.button === 1 && isMiddleClickPastePlatform()) {
      // Keep pointerdown uncancelled so compatibility mousedown activates the split pane.
      this.middleClickHandled = this.host.primaryPasteEnabled() && this.pasteTerminalSelection();
      return;
    }
    if (!isTerminalPrimaryPress(event)) return;
    const clickCount = this.recordSelectionClick(event);
    const link = this.linkAt(event.clientX, event.clientY, true);
    if (link && !event.shiftKey && clickCount === 1) {
      event.preventDefault();
      event.stopPropagation();
      this.linkActivationPointerId = event.pointerId;
      this.linkActivationLink = link;
      this.linkActivationValidation = this.validateLink(link.text);
      this.linkActivationOrigin = {
        x: event.clientX,
        y: event.clientY,
        clickCount,
      };
      this.captureCanvasPress(event);
      return;
    }
    this.clearHoveredLink();
    this.beginSelection(event, clickCount);
    this.captureCanvasPress(event);
  };

  private captureCanvasPress(event: PointerEvent): void {
    this.canvasPress = { pointerId: event.pointerId, pointerType: event.pointerType };
    this.canvas.setPointerCapture(event.pointerId);
  }

  private recordSelectionClick(
    event: Pick<PointerEvent, "clientX" | "clientY" | "timeStamp">,
  ): number {
    this.selectionClickSequence = advanceTerminalSelectionClickSequence(
      this.selectionClickSequence,
      event,
      this.host.selectionMultiClickIntervalMs,
    );
    return this.selectionClickSequence.count;
  }

  private beginSelection(event: { clientX: number; clientY: number }, clickCount: number): void {
    const cell = this.cellAt(event.clientX, event.clientY);
    this.selectionMoved = false;
    this.selectionPressCell = cell;
    this.selectionMode = clickCount >= 3 ? "line" : clickCount === 2 ? "word" : "cell";
    const range =
      this.selectionMode === "line"
        ? this.core.selectLine(cell.x, cell.y)
        : this.selectionMode === "word"
          ? this.core.selectWord(cell.x, cell.y)
          : null;
    if (range) {
      this.selectionBase = range.screen;
      this.selectionEnd = range.viewport.end;
      this.selectionAnchorScreen = range.screen.start;
      this.options.onSelectionChange();
    } else {
      this.selectionMode = "cell";
      this.selectionBase = null;
      this.selectionEnd = cell;
      const screen = this.core.viewportPointToScreen(cell.x, cell.y);
      this.selectionAnchorScreen = screen;
      if (screen) {
        this.core.setSelection({ ...screen, tag: 2 }, { ...screen, tag: 2 });
      } else {
        this.core.setSelection(cell, cell);
      }
    }
    this.forceFullRender = true;
    this.requestRender();
  }

  private readonly onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      const touch = this.touchScroll;
      if (touch?.pointerId !== event.pointerId) return;
      event.preventDefault();
      touch.moved ||=
        Math.hypot(event.clientX - touch.startX, event.clientY - touch.startY) >
        TERMINAL_LINK_DRAG_THRESHOLD_PX;
      if (!touch.moved) return;
      const panned = touch.lastY - event.clientY;
      if (this.canPan(panned)) {
        this.mount.scrollTop += panned;
        touch.lastY = event.clientY;
        return;
      }
      const delta = terminalWheelDeltaRows(
        { deltaY: touch.lastY - event.clientY, deltaMode: 0 },
        this.metrics.height,
        this.rows,
        touch.remainder,
      );
      touch.lastY = event.clientY;
      touch.remainder = delta.remainder;
      this.scrollRows(delta.rows, event);
      return;
    }
    const press = this.canvasPress;
    const pressId =
      press !== null &&
      this.canvas.hasPointerCapture(press.pointerId) &&
      this.host.isPressMove(press, event)
        ? press.pointerId
        : null;
    if (pressId !== null && this.linkActivationPointerId === pressId) {
      const origin = this.linkActivationOrigin;
      if (
        origin === null ||
        Math.hypot(event.clientX - origin.x, event.clientY - origin.y) <=
          TERMINAL_LINK_DRAG_THRESHOLD_PX
      ) {
        return;
      }
      this.linkActivationPointerId = null;
      this.linkActivationLink = null;
      this.linkActivationValidation = undefined;
      this.linkActivationOrigin = null;
      this.clearHoveredLink();
      this.beginSelection(
        {
          clientX: origin.x,
          clientY: origin.y,
        },
        origin.clickCount,
      );
    }
    // Only DEC 1003 reports hover motion without a captured pressed button.
    const anyEventTracking = this.synchronizeMouseTrackingState();
    if (
      (pressId !== null && this.mouseReportingPointerId === pressId) ||
      (pressId === null &&
        !this.canvas.hasPointerCapture(event.pointerId) &&
        shouldReportTerminalMouse(anyEventTracking, event))
    ) {
      event.preventDefault();
      this.hoverPointer = { x: event.clientX, y: event.clientY };
      this.setHoveredLink(null);
      this.canvas.style.cursor = "default";
      this.sendMouse("motion", this.buttonFromButtons(event.buttons), event);
      return;
    }
    this.lastMouseMotionData = null;
    if (!this.selectionAnchorScreen || pressId === null) {
      this.updateHoverCursor(event);
      return;
    }
    this.clearHoveredLink();
    this.selectionPointer = { x: event.clientX, y: event.clientY };
    const bounds = this.canvas.getBoundingClientRect();
    const top = Math.max(bounds.top, 0) + CONTENT_PADDING;
    const bottom = Math.min(bounds.bottom, this.view.innerHeight) - CONTENT_PADDING;
    const autoscrollRows = terminalSelectionAutoscrollRows(event.clientY, top, bottom);
    this.setSelectionAutoscroll(autoscrollRows);
    const cell = this.cellAt(event.clientX, event.clientY);
    // Jitter inside the pressed cell keeps a double-click able to become a triple-click.
    if (
      autoscrollRows !== 0 ||
      cell.x !== this.selectionPressCell?.x ||
      cell.y !== this.selectionPressCell.y
    ) {
      this.selectionClickSequence = null;
    }
    if (cell.x === this.selectionEnd?.x && cell.y === this.selectionEnd.y) return;
    this.extendSelectionTo(event.clientX, event.clientY);
  };

  private extendSelectionTo(clientX: number, clientY: number): void {
    if (this.selectionAnchorScreen === null) return;
    // Ghostty moves its selection with output; keep the drag on those rows too.
    const anchorScreen = this.core.selectionRange()?.start;
    if (!anchorScreen) return;
    const rowDelta = anchorScreen.y - this.selectionAnchorScreen.y;
    if (this.selectionBase && rowDelta !== 0) {
      const { start, end } = this.selectionBase;
      this.selectionBase = {
        start: { x: start.x, y: start.y + rowDelta },
        end: { x: end.x, y: end.y + rowDelta },
      };
    }
    const cell = this.cellAt(clientX, clientY);
    this.selectionMoved = true;
    this.selectionEnd = cell;
    const range =
      this.selectionMode === "line"
        ? this.core.selectLine(cell.x, cell.y)
        : this.selectionMode === "word"
          ? this.core.selectWord(cell.x, cell.y)
          : null;
    const cellScreen = this.core.viewportPointToScreen(cell.x, cell.y);
    if (cellScreen === null) return;
    const base = this.selectionBase;
    const beforeBase =
      base !== null &&
      (cellScreen.y < base.start.y ||
        (cellScreen.y === base.start.y && cellScreen.x < base.start.x));
    const anchor = base === null ? anchorScreen : beforeBase ? base.end : base.start;
    const end = range === null ? cellScreen : beforeBase ? range.screen.start : range.screen.end;
    this.selectionAnchorScreen = anchor;
    this.core.setSelection({ ...anchor, tag: 2 }, { ...end, tag: 2 });
    this.options.onSelectionChange();
    this.forceFullRender = true;
    this.requestRender();
  }

  private setSelectionAutoscroll(delta: number): void {
    this.selectionScrollDelta = delta;
    if (delta === 0) {
      if (this.selectionScrollTimer !== null) {
        window.clearInterval(this.selectionScrollTimer);
        this.selectionScrollTimer = null;
      }
      return;
    }
    if (this.selectionScrollTimer !== null) return;
    this.selectionScrollTimer = window.setInterval(() => {
      if (this.disposed || this.selectionScrollDelta === 0) return;
      this.scrollViewport(this.selectionScrollDelta);
      const pointer = this.selectionPointer;
      if (pointer) this.extendSelectionTo(pointer.x, pointer.y);
    }, 80);
  }

  private updateHoverCursor(event: PointerEvent): void {
    this.hoverPointer = { x: event.clientX, y: event.clientY };
    this.refreshHoveredLink();
  }

  private readonly onPointerLeave = () => {
    this.lastMouseMotionData = null;
    this.clearHoveredLink();
  };

  private clearHoveredLink(cursor = ""): void {
    this.hoverPointer = null;
    this.hoverLinkScan = null;
    this.updateLinkHover(null);
    this.setHoveredLink(null);
    this.canvas.style.cursor = cursor;
  }

  private refreshHoveredLink(): void {
    const pointer = this.hoverPointer;
    const link = pointer ? this.findLinkAt(pointer.x, pointer.y, true) : null;
    this.updateLinkHover(link);
    this.setHoveredLink(link && this.activatableLink(link));
  }

  private updateLinkHover(link: TerminalLinkWithRange | null): void {
    if (!this.options.onLinkHover) return;
    if (link ? isSameTerminalLink(link, this.linkHoverCandidate) : this.linkHoverCandidate === null)
      return;
    this.linkHoverCandidate = link;
    if (this.linkHoverTimer !== null) {
      window.clearTimeout(this.linkHoverTimer);
      this.linkHoverTimer = null;
    }
    this.options.onLinkHover(null);
    if (link !== null) {
      const now = performance.now();
      let changedAt = 0;
      for (let y = link.range.start.y; y <= link.range.end.y; y++) {
        changedAt = Math.max(changedAt, this.linkRowStability[y]?.changedAt ?? now);
      }
      const delay = Math.max(0, TERMINAL_LINK_HOVER_DELAY_MS - (now - changedAt));
      const fallbackTexts: string[] = [];
      for (let next = link.fallback; next; next = next.fallback) fallbackTexts.push(next.text);
      const report = () => this.options.onLinkHover?.(link.text, ...fallbackTexts);
      if (delay === 0) {
        report();
        return;
      }
      this.linkHoverTimer = window.setTimeout(() => {
        this.linkHoverTimer = null;
        report();
      }, delay);
    }
  }

  private updateLinkRowStability(reset: boolean): void {
    if (!this.options.onLinkHover || !this.snapshot) return;
    if (reset) {
      this.updateLinkHover(null);
      this.linkRowStability = [];
    }
    const now = performance.now();
    this.snapshot.rowData.forEach((row, y) => {
      const previous = this.linkRowStability[y]?.row;
      if (
        !previous ||
        previous.text !== row.text ||
        previous.cells.length !== row.cells.length ||
        previous.isWrapContinuation !== row.isWrapContinuation ||
        previous.wrapsToNext !== row.wrapsToNext
      )
        this.linkRowStability[y] = { row, changedAt: now };
    });
    this.linkRowStability.length = this.snapshot.rows;
  }

  private setHoveredLink(link: TerminalLinkWithRange | null): void {
    const previous = this.hoveredLink;
    const unchanged =
      previous?.text === link?.text &&
      previous?.range.start.x === link?.range.start.x &&
      previous?.range.start.y === link?.range.start.y &&
      previous?.range.end.x === link?.range.end.x &&
      previous?.range.end.y === link?.range.end.y;
    this.canvas.style.cursor = link ? "pointer" : "";
    if (unchanged) return;
    this.hoveredLink = link;
    this.forceFullRender = true;
    this.requestRender();
  }

  private readonly onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      const touch = this.touchScroll;
      if (touch?.pointerId !== event.pointerId) return;
      this.touchScroll = null;
      event.preventDefault();
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      if (event.type === "pointercancel" || touch.moved) return;
      this.focus();
      if (shouldReportTerminalMouse(this.core.isMouseTracking(), event)) {
        this.sendMouse("press", ghosttyMouseButton(0), event);
        this.sendMouse("release", ghosttyMouseButton(0), event);
      } else {
        const link = this.linkAt(event.clientX, event.clientY, true);
        if (link) this.activateLink(link, event);
        else this.clearSelection();
      }
      return;
    }
    this.setSelectionAutoscroll(0);
    if (this.canvasPress?.pointerId === event.pointerId) this.canvasPress = null;
    if (this.linkActivationPointerId === event.pointerId) {
      event.preventDefault();
      event.stopPropagation();
      const link = this.linkActivationLink;
      const validation = this.linkActivationValidation;
      this.linkActivationPointerId = null;
      this.linkActivationLink = null;
      this.linkActivationValidation = undefined;
      this.linkActivationOrigin = null;
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      if (event.type !== "pointercancel") {
        if (link && isSameTerminalLink(link, this.linkAt(event.clientX, event.clientY, true))) {
          this.activateLink(link, event, validation);
        }
      }
      return;
    }
    if (this.mouseReportingPointerId === event.pointerId) {
      event.preventDefault();
      event.stopPropagation();
      this.sendMouse("release", this.mouseReportingButton, event);
      this.mouseReportingPointerId = null;
      this.mouseReportingButton = null;
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      if (event.type === "pointercancel") {
        this.clearHoveredLink();
      } else {
        this.hoverPointer = { x: event.clientX, y: event.clientY };
        this.refreshHoveredLink();
      }
      return;
    }
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
    if (event.button === 1 && isMiddleClickPastePlatform()) {
      event.preventDefault();
      return;
    }
    if (!isTerminalPrimaryPress(event)) return;
    if (!this.selectionMoved && this.selectionMode === "cell") {
      this.clearSelection();
    }
    this.options.onSelectionChange();
  };

  private readonly onWheel = (event: WheelEvent) => {
    this.pansToCursor = false;
    if (event.deltaY === 0 || this.canPan(event.deltaY)) return;
    event.preventDefault();
    const target = this.wheelScrollTarget(event);
    const remainder = target === this.wheelTarget ? this.wheelRemainder : 0;
    // Programs that track the mouse expect one report per notch, not one per row it would scroll.
    const notches =
      target === "mouse" ? terminalWheelNotches(event, this.host.windowZoomFactor()) : 0;
    const delta =
      notches === 0
        ? terminalWheelDeltaRows(event, this.metrics.height, this.rows, remainder)
        : { rows: notches, remainder };
    this.wheelTarget = target;
    this.wheelRemainder = delta.remainder;
    this.scrollRows(delta.rows, event, target);
  };

  private wheelScrollTarget(event: MouseEvent): "viewport" | "mouse" | "alternate" {
    if (event.currentTarget === this.scrollbar && !this.scrollbar.hidden) {
      // The visible scrollbar is a local scrollback control, not part of the
      // application's mouse-reporting grid.
      return "viewport";
    }
    if (shouldReportTerminalMouse(this.core.isMouseTracking(), event)) return "mouse";
    if (this.core.isAlternateScreen()) return "alternate";
    return "viewport";
  }

  private scrollRows(
    rows: number,
    event: MouseEvent,
    target = this.wheelScrollTarget(event),
  ): void {
    if (rows === 0) return;
    if (target === "mouse") {
      const button = rows < 0 ? 4 : 5;
      this.sendMouse("press", button, event, Math.abs(rows));
      return;
    }
    if (target === "alternate") {
      // Alternate screens have no scrollback; send arrow keys like xterm.
      this.options.onData(terminalWheelArrowData(rows, this.core.isApplicationCursorKeys()));
      return;
    }
    this.scrollViewport(rows);
  }

  private readonly onMouseDown = (event: MouseEvent) => {
    if (event.button === 0 || (event.button === 1 && isMiddleClickPastePlatform())) {
      event.preventDefault();
    }
    this.focus();
  };

  // Chromium middle mouseup pastes PRIMARY into the focused textarea; prevent a second paste.
  private readonly onMouseUp = (event: MouseEvent) => {
    if (event.button === 1 && isMiddleClickPastePlatform()) event.preventDefault();
  };

  // Cancelling auxclick is what stops Firefox's PRIMARY paste event.
  private readonly onAuxClick = (event: MouseEvent) => {
    if (event.button !== 1) return;
    if (this.middleClickHandled) event.preventDefault();
    this.middleClickHandled = false;
  };

  private readonly onContextMenu = (event: MouseEvent) => {
    if (shouldReportTerminalMouse(this.core.isMouseTracking(), event)) {
      event.preventDefault();
      return;
    }
    this.options.onContextMenu?.(event);
  };

  private readonly onScrollbarPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const state = this.readScrollbarState();
    if (state === null) return;
    const bounds = this.scrollbar.getBoundingClientRect();
    const geometry = terminalScrollbarGeometry(state, bounds.height);
    if (geometry === null) return;
    event.preventDefault();
    event.stopPropagation();
    this.scrollbarPress = { pointerId: event.pointerId, pointerType: event.pointerType };
    this.scrollbarPointerOffset =
      event.target === this.scrollbarThumb
        ? event.clientY - bounds.top - geometry.thumbTop
        : geometry.thumbHeight / 2;
    this.scrollbar.setPointerCapture(event.pointerId);
    // WSLg moves arrive as an uncaptured pen that can leave the track, so follow them on the window.
    this.view.addEventListener("pointermove", this.onScrollbarPointerMove, { capture: true });
    this.scrollbarToPointer(event.clientY, bounds);
  };

  private readonly onScrollbarPointerMove = (event: PointerEvent) => {
    if (
      this.scrollbarPress === null ||
      this.scrollbarState === null ||
      !this.host.isPressMove(this.scrollbarPress, event)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.scrollbarToPointer(event.clientY, this.scrollbar.getBoundingClientRect());
  };

  private readonly onScrollbarPointerUp = (event: PointerEvent) => {
    if (event.pointerId !== this.scrollbarPress?.pointerId) return;
    event.preventDefault();
    this.endScrollbarPress();
    if (this.scrollbar.hasPointerCapture(event.pointerId)) {
      this.scrollbar.releasePointerCapture(event.pointerId);
    }
  };

  private endScrollbarPress(): void {
    this.scrollbarPress = null;
    this.view.removeEventListener("pointermove", this.onScrollbarPointerMove, { capture: true });
  }

  private readonly onScrollbarKeyDown = (event: KeyboardEvent) => {
    const state = this.readScrollbarState();
    if (state === null) return;
    let delta = 0;
    switch (event.key) {
      case "ArrowUp":
        delta = -1;
        break;
      case "ArrowDown":
        delta = 1;
        break;
      case "PageUp":
        delta = -Math.max(1, state.len);
        break;
      case "PageDown":
        delta = Math.max(1, state.len);
        break;
      case "Home":
        delta = -state.offset;
        break;
      case "End":
        delta = state.total - state.len - state.offset;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.scrollViewport(delta);
  };

  private installEvents(): void {
    this.input.addEventListener("keydown", this.onKeyDown);
    this.input.addEventListener("keyup", this.onKeyUp);
    // App shortcuts stop propagation at window, so observe the same capture target.
    this.view.addEventListener("keyup", this.onWindowKeyUp, { capture: true });
    this.view.addEventListener("keydown", this.onWindowKeyDown, { capture: true });
    this.input.addEventListener("focus", this.onFocus);
    this.input.addEventListener("blur", this.onBlur);
    this.input.addEventListener("beforeinput", this.onBeforeInput);
    this.input.addEventListener("input", this.onInput);
    this.input.addEventListener("paste", this.onPaste);
    this.input.addEventListener("copy", this.onCopyEvent);
    this.input.addEventListener("compositionstart", this.onCompositionStart);
    this.input.addEventListener("compositionend", this.onCompositionEnd);
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerUp);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.mount.addEventListener("scroll", this.onPan, { passive: true });
    this.canvas.addEventListener("mousedown", this.onMouseDown);
    this.canvas.addEventListener("mouseup", this.onMouseUp);
    this.canvas.addEventListener("auxclick", this.onAuxClick);
    this.canvas.addEventListener("contextmenu", this.onContextMenu);
    this.scrollbar.addEventListener("wheel", this.onWheel, { passive: false });
    this.scrollbar.addEventListener("pointerdown", this.onScrollbarPointerDown);
    this.scrollbar.addEventListener("pointermove", this.onScrollbarPointerMove);
    this.scrollbar.addEventListener("pointerup", this.onScrollbarPointerUp);
    this.scrollbar.addEventListener("pointercancel", this.onScrollbarPointerUp);
    this.scrollbar.addEventListener("keydown", this.onScrollbarKeyDown);
    this.view.addEventListener("pointerup", this.onWindowPointerRelease);
    this.view.addEventListener("pointercancel", this.onWindowPointerRelease);
  }

  private removeEvents(): void {
    this.input.removeEventListener("keydown", this.onKeyDown);
    this.input.removeEventListener("keyup", this.onKeyUp);
    this.view.removeEventListener("keyup", this.onWindowKeyUp, { capture: true });
    this.view.removeEventListener("keydown", this.onWindowKeyDown, { capture: true });
    this.input.removeEventListener("focus", this.onFocus);
    this.input.removeEventListener("blur", this.onBlur);
    this.input.removeEventListener("beforeinput", this.onBeforeInput);
    this.input.removeEventListener("input", this.onInput);
    this.input.removeEventListener("paste", this.onPaste);
    this.input.removeEventListener("copy", this.onCopyEvent);
    this.input.removeEventListener("compositionstart", this.onCompositionStart);
    this.input.removeEventListener("compositionend", this.onCompositionEnd);
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerUp);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.mount.removeEventListener("scroll", this.onPan);
    this.canvas.removeEventListener("mousedown", this.onMouseDown);
    this.canvas.removeEventListener("mouseup", this.onMouseUp);
    this.canvas.removeEventListener("auxclick", this.onAuxClick);
    this.canvas.removeEventListener("contextmenu", this.onContextMenu);
    this.scrollbar.removeEventListener("wheel", this.onWheel);
    this.scrollbar.removeEventListener("pointerdown", this.onScrollbarPointerDown);
    this.scrollbar.removeEventListener("pointermove", this.onScrollbarPointerMove);
    this.scrollbar.removeEventListener("pointerup", this.onScrollbarPointerUp);
    this.scrollbar.removeEventListener("pointercancel", this.onScrollbarPointerUp);
    this.scrollbar.removeEventListener("keydown", this.onScrollbarKeyDown);
    this.endScrollbarPress();
    this.view.removeEventListener("pointerup", this.onWindowPointerRelease);
    this.view.removeEventListener("pointercancel", this.onWindowPointerRelease);
  }

  private scrollViewport(deltaRows: number): void {
    let delta = Math.trunc(deltaRows);
    const state = this.readScrollbarState();
    if (state !== null) {
      const maxOffset = Math.max(0, state.total - state.len);
      const offset = Math.max(0, Math.min(state.offset + delta, maxOffset));
      delta = offset - state.offset;
      this.scrollbarState = { ...state, offset };
    }
    if (delta === 0) return;
    this.options.onScroll?.(this.canvas, delta * this.metrics.height);
    this.core.scroll(delta);
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.requestRender();
  }

  private scrollbarToPointer(clientY: number, bounds: DOMRect): void {
    const state = this.scrollbarState;
    if (state === null) return;
    const offset = terminalScrollbarOffsetAtPointer(
      state,
      bounds.height,
      clientY - bounds.top,
      this.scrollbarPointerOffset,
    );
    this.scrollViewport(offset - state.offset);
  }

  private updateScrollbar(state: GhosttyScrollbar | null, mountHeight: number): void {
    const geometry =
      state === null
        ? null
        : terminalScrollbarGeometry(state, Math.max(0, mountHeight - CONTENT_PADDING * 2));
    this.scrollbar.hidden = geometry === null;
    if (state === null || geometry === null) return;
    this.scrollbar.setAttribute("aria-valuemin", "0");
    this.scrollbar.setAttribute("aria-valuemax", String(geometry.maxOffset));
    this.scrollbar.setAttribute(
      "aria-valuenow",
      String(Math.max(0, Math.min(state.offset, geometry.maxOffset))),
    );
    this.scrollbarThumb.style.height = `${geometry.thumbHeight}px`;
    this.scrollbarThumb.style.transform = `translateY(${geometry.thumbTop}px)`;
  }

  private readScrollbarState(): GhosttyScrollbar | null {
    const state = this.core.scrollbarState();
    this.scrollbarState = state;
    return state;
  }

  private requestRender(): void {
    if (this.disposed || !this.visible || !this.hasSize) return;
    if (this.deferSynchronizedRender() || this.frame !== 0) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0;
      this.renderFrame();
    });
  }

  private cancelRender(): void {
    this.cancelSynchronizedRenderTimer();
    if (this.frame !== 0) {
      window.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    if (this.cursorTimer !== null) {
      window.clearTimeout(this.cursorTimer);
      this.cursorTimer = null;
    }
  }

  private cancelSynchronizedRenderTimer(): void {
    if (this.synchronizedRenderTimer === null) return;
    window.clearTimeout(this.synchronizedRenderTimer);
    this.synchronizedRenderTimer = null;
  }

  private deferSynchronizedRender(): boolean {
    if (!this.core.isSynchronizedOutput()) {
      this.cancelSynchronizedRenderTimer();
      return false;
    }
    // A frame queued before the opening marker would now consume partial rows.
    if (this.frame !== 0) {
      window.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    if (this.cursorTimer !== null) {
      window.clearTimeout(this.cursorTimer);
      this.cursorTimer = null;
    }
    if (this.synchronizedRenderTimer === null) {
      this.synchronizedRenderTimer = window.setTimeout(() => {
        this.synchronizedRenderTimer = null;
        this.core.endSynchronizedOutput();
        this.renderFrame();
      }, SYNCHRONIZED_OUTPUT_RENDER_TIMEOUT_MS);
    }
    return true;
  }

  private renderFrame(): void {
    if (this.disposed || !this.visible) return;
    if (this.frame !== 0) {
      window.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    // Read layout only here: every DOM write below comes after the last layout read.
    const mountHeight = this.mount.clientHeight;
    if (this.mount.clientWidth === 0 || mountHeight === 0) {
      this.hasSize = false;
      this.forceFullRender = true;
      this.cancelRender();
      return;
    }
    if (this.deferSynchronizedRender()) return;
    const canvasConfiguration = this.pendingCanvasConfiguration;
    if (canvasConfiguration !== null) {
      this.pendingCanvasConfiguration = null;
      this.canvas.width = canvasConfiguration.width;
      this.canvas.height = canvasConfiguration.height;
      this.context.setTransform(canvasConfiguration.ratio, 0, 0, canvasConfiguration.ratio, 0, 0);
      this.canvasConfigured = true;
      this.canvasDevicePixelRatio = canvasConfiguration.ratio;
    }
    const previousBackground = this.snapshot?.background;
    this.snapshot = this.core.snapshot();
    // Only a full render repaints the padding around the rows in the new default background.
    if (previousBackground && !ghosttyColorsEqual(previousBackground, this.snapshot.background)) {
      this.forceFullRender = true;
    }
    if (!this.blinkEnabled()) this.cursorOn = true;
    // Move the origin only on full repaint; dirty-row updates cannot mix origins.
    const scrollState = this.readScrollbarState();
    const anchorBottom = scrollState !== null && scrollState.total > scrollState.len;
    const nextOriginY = terminalContentOriginY(
      this.mountHeight,
      CONTENT_PADDING,
      this.rows,
      this.metrics.height,
      anchorBottom,
    );
    const geometryChanged = canvasConfiguration !== null || nextOriginY !== this.originY;
    if (nextOriginY !== this.originY) {
      this.originY = nextOriginY;
      this.forceFullRender = true;
    }
    const { commands } = this.core;
    if (commands.version !== this.renderedCommandsVersion) {
      this.renderedCommandsVersion = commands.version;
      this.forceFullRender = true;
    }
    this.updateLinkRowStability(geometryChanged);
    this.refreshHoveredLink();
    renderGhosttySnapshot({
      commandMarks:
        this.showsCommandMarks && scrollState !== null && !this.core.isAlternateScreen()
          ? commands.marks(scrollState.offset, this.rows)
          : [],
      palette: this.theme.palette,
      context: this.context,
      snapshot: this.snapshotWithInputStyles(this.snapshot, scrollState?.offset),
      metrics: this.metrics,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      padding: SIDE_PADDING,
      originY: this.originY,
      forceFull: this.forceFullRender,
      cursorOn: this.cursorOn,
      previousCursorY: this.renderedCursorY,
      focused: this.focused,
      hoveredLinkRange: this.hoveredLink?.range ?? null,
      ...(this.highlightedQuery
        ? { highlights: (row: GhosttyRow) => findColumnsInRow(row, this.highlightedQuery) }
        : {}),
      ...(this.theme.selectionBackground !== undefined
        ? { selectionBackground: this.theme.selectionBackground }
        : {}),
    });
    const output = this.snapshot.rowData.map(accessibleRowText).join("").trimEnd();
    if (this.accessibleOutput.textContent !== output) this.accessibleOutput.textContent = output;
    this.positionInput();
    this.syncInputMirror(this.snapshot);
    this.renderedCursorY =
      this.cursorOn && this.snapshot.cursorVisible && this.snapshot.cursorY >= 0
        ? this.snapshot.cursorY
        : null;
    if (this.scrollbarDirty) {
      this.explicitHoverRange = null;
      this.scrollbarDirty = false;
      this.updateScrollbar(scrollState, mountHeight);
    }
    this.forceFullRender = false;
    this.scheduleCursorBlink();
  }

  private restartCursorBlink(): void {
    this.cursorOn = true;
    this.cursorBlinkEndsAt = Date.now() + CURSOR_BLINK_DURATION_MS;
  }

  private scheduleCursorBlink(): void {
    if (this.cursorTimer !== null) window.clearTimeout(this.cursorTimer);
    this.cursorTimer = null;
    if (!this.blinkEnabled()) return;
    if (this.cursorOn && Date.now() >= this.cursorBlinkEndsAt) return;
    this.cursorTimer = window.setTimeout(() => {
      this.cursorTimer = null;
      this.cursorOn = !this.cursorOn;
      this.requestRender();
    }, CURSOR_BLINK_INTERVAL_MS);
  }

  private blinkEnabled(): boolean {
    const snapshot = this.snapshot;
    if (!snapshot || !this.visible || !this.hasSize) return false;
    return shouldBlinkTerminalCursor({
      focused: this.focused,
      cursorBlinking: snapshot.cursorBlinking,
      cursorVisible: snapshot.cursorVisible,
      reducedMotion: this.reducedMotionMedia?.matches ?? false,
    });
  }

  private positionInput(): void {
    const snapshot = this.snapshot;
    if (!snapshot || snapshot.cursorX < 0 || snapshot.cursorY < 0) {
      if (this.composing) this.input.style.opacity = "0";
      return;
    }
    const left = SIDE_PADDING + snapshot.cursorX * this.metrics.width;
    const top = this.originY + snapshot.cursorY * this.metrics.height;
    if (this.composing) {
      const style = this.input.style;
      style.opacity = this.focused && this.visible ? "1" : "0";
      style.color = cssColor(snapshot.foreground);
      style.backgroundColor = cssColor(snapshot.background);
      // Let the field grow with the preedit, shifting left only at the right edge.
      const gridWidth = this.cols * this.metrics.width;
      const remaining = gridWidth - snapshot.cursorX * this.metrics.width;
      style.maxWidth = `${gridWidth}px`;
      style.transform = `translateX(min(0px, calc(${remaining}px - 100%)))`;
    }
    if (left === this.inputLeft && top === this.inputTop) return;
    if (this.focused && this.inputLeft >= 0) {
      const { width, height } = this.metrics;
      this.options.onCursorMove?.(
        { left: this.inputLeft, top: this.inputTop, width, height },
        { left, top, width, height },
      );
    }
    this.inputLeft = left;
    this.inputTop = top;
    this.input.style.left = `${left}px`;
    this.input.style.top = `${top}px`;
    this.input.style.height = `${this.metrics.height}px`;
    if (this.focused && this.pansToCursor && this.pans()) this.panToCursor(left, top);
  }

  private cellAt(clientX: number, clientY: number): { x: number; y: number } {
    const bounds = this.canvas.getBoundingClientRect();
    return {
      x: Math.max(
        0,
        Math.min(
          this.cols - 1,
          Math.floor((clientX - bounds.left - SIDE_PADDING) / this.metrics.width),
        ),
      ),
      y: Math.max(
        0,
        Math.min(
          this.rows - 1,
          Math.floor((clientY - bounds.top - this.originY) / this.metrics.height),
        ),
      ),
    };
  }

  private activatableLink(link: TerminalLinkWithRange): TerminalLinkWithRange | null {
    const canActivate = this.options.canActivateLink;
    if (!canActivate) return link;
    for (let next: TerminalLinkWithRange | undefined = link; next; next = next.fallback) {
      if (canActivate(next.text)) return next;
    }
    return null;
  }

  private validateLink(text: string): Promise<boolean> | undefined {
    if (this.options.canActivateLink?.(text) !== false) return;
    const validation = this.options.validateLink?.(text);
    // A drag can abandon the press before activateLink subscribes to its result.
    void validation?.catch(() => {});
    return validation;
  }

  private activateLink(
    link: TerminalLinkWithRange,
    event: MouseEvent,
    validation = this.validateLink(link.text),
  ): void {
    if (!validation) {
      this.options.onLinkActivate(link.text, event);
      return;
    }
    const requestId = this.linkActivationRequestId;
    const settle = (candidate: TerminalLinkWithRange, pending: Promise<boolean>) =>
      void pending.then(
        (valid) => {
          if (
            this.disposed ||
            !this.visible ||
            requestId !== this.linkActivationRequestId ||
            !isSameTerminalLink(link, this.findLinkAt(event.clientX, event.clientY))
          )
            return;
          if (valid) return this.options.onLinkActivate(candidate.text, event);
          const fallback = candidate.fallback;
          const fallbackValidation = fallback && this.options.validateLink?.(fallback.text);
          if (fallback && fallbackValidation) settle(fallback, fallbackValidation);
          else this.clearSelection();
        },
        () => {},
      );
    settle(link, validation);
  }

  private linkAt(
    clientX: number,
    clientY: number,
    allowValidation = false,
  ): TerminalLinkWithRange | null {
    const link = this.findLinkAt(clientX, clientY);
    if (!link) return null;
    return allowValidation && this.options.validateLink ? link : this.activatableLink(link);
  }

  private readonly extractHoverLinks: TerminalLinkExtractor = (line) => {
    if (this.hoverLinkScan?.line === line) return this.hoverLinkScan.matches;
    const matches = extractTerminalLinks(line);
    this.hoverLinkScan = { line, matches };
    return matches;
  };

  private findLinkAt(
    clientX: number,
    clientY: number,
    hover = false,
  ): TerminalLinkWithRange | null {
    if (!this.snapshot) return null;
    const cell = terminalGridCellAt({
      bounds: this.canvas.getBoundingClientRect(),
      clientX,
      clientY,
      cols: this.cols,
      rows: this.rows,
      metrics: this.metrics,
      padding: SIDE_PADDING,
      originY: this.originY,
    });
    if (!cell) return null;
    // Ghostty gives the blank cell before a wrapped wide character that character's OSC 8 link.
    if (this.snapshot.rowData[cell.y]?.cells[cell.x]?.wide === GHOSTTY_CELL_WIDE.spacerHead)
      return null;
    const explicitHyperlink = this.core.hyperlinkAt(cell.x, cell.y);
    if (explicitHyperlink) {
      // Wheel, resize and output dirty the viewport until its next paint.
      // Clicks and activation checks always read the full range.
      const cacheable = hover && !this.scrollbarDirty;
      const cached = cacheable ? this.explicitHoverRange : null;
      if (cached?.text === explicitHyperlink) {
        const { start, end } = cached.range;
        const index = cell.y * this.cols + cell.x;
        if (start.y * this.cols + start.x <= index && index <= end.y * this.cols + end.x) {
          return cached;
        }
      }
      const start = { ...cell };
      const end = { ...cell };
      while (true) {
        const previous =
          start.x > 0
            ? { x: start.x - 1, y: start.y }
            : start.y > 0 && this.snapshot.rowData[start.y]?.isWrapContinuation
              ? { x: this.cols - 1, y: start.y - 1 }
              : null;
        if (!previous || this.core.hyperlinkAt(previous.x, previous.y) !== explicitHyperlink) break;
        start.x = previous.x;
        start.y = previous.y;
      }
      while (true) {
        const next =
          end.x + 1 < this.cols
            ? { x: end.x + 1, y: end.y }
            : end.y + 1 < this.rows && this.snapshot.rowData[end.y]?.wrapsToNext
              ? { x: 0, y: end.y + 1 }
              : null;
        if (!next || this.core.hyperlinkAt(next.x, next.y) !== explicitHyperlink) break;
        end.x = next.x;
        end.y = next.y;
      }
      const link = { text: explicitHyperlink, range: { start, end } };
      if (cacheable) this.explicitHoverRange = link;
      return link;
    }
    return terminalLinkAtPositionWithRange(
      this.snapshot.rowData,
      cell.y,
      cell.x,
      hover ? this.extractHoverLinks : extractTerminalLinks,
    );
  }

  private sendMouse(
    action: TerminalMouseAction,
    button: number | null,
    event: MouseEvent,
    count = 1,
  ): void {
    const bounds = this.canvas.getBoundingClientRect();
    const report = this.core.encodeMouse({
      action,
      button,
      mods:
        (event.shiftKey ? 1 : 0) |
        (event.ctrlKey ? 1 << 1 : 0) |
        (event.altKey ? 1 << 2 : 0) |
        (event.metaKey ? 1 << 3 : 0),
      x: Math.max(0, event.clientX - bounds.left),
      y: Math.max(0, event.clientY - bounds.top),
      screenWidth: bounds.width,
      screenHeight: bounds.height,
      cellWidth: this.metrics.width,
      cellHeight: this.metrics.height,
      paddingLeft: SIDE_PADDING,
      cols: this.cols,
      rows: this.rows,
      paddingRight: SIDE_PADDING,
      paddingTop: this.originY,
      paddingBottom: Math.max(0, bounds.height - this.originY - this.rows * this.metrics.height),
      anyButtonPressed: event.buttons !== 0,
    });
    const resolution = resolveTerminalMouseData(action, report, this.lastMouseMotionData);
    this.lastMouseMotionData = resolution.nextMotionData;
    if (!resolution.send) return;
    // Wheel rows share one report; the PTY sees the same bytes from one write as from many.
    const data = report.data.repeat(count);
    if (report.binary) this.options.onBinary(data);
    else this.options.onData(data);
  }

  private synchronizeMouseTrackingState(): boolean {
    // Output can toggle DEC 1003; track the prior mode so same-cell motion can start a new session.
    const tracking = this.core.isMouseAnyEventTracking();
    const state = resolveTerminalMouseTrackingState(
      this.mouseAnyEventTracking,
      tracking,
      this.lastMouseMotionData,
    );
    this.mouseAnyEventTracking = state.tracking;
    this.lastMouseMotionData = state.motionData;
    return tracking;
  }

  private buttonFromButtons(buttons: number): number | null {
    if ((buttons & 1) !== 0) return 1;
    if ((buttons & 4) !== 0) return 3;
    if ((buttons & 2) !== 0) return 2;
    if ((buttons & 8) !== 0) return 8;
    if ((buttons & 16) !== 0) return 9;
    return null;
  }
}
