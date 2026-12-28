import * as NodeUtil from "node:util";
import type { TerminalNotice, TerminalProgramStatus } from "@t3tools/contracts/terminal";

/**
 * Reads what a program says about itself in its output: status (OSC 7501), progress (OSC 9;4),
 * notifications (OSC 9, 777, 99), the bell, its title (OSC 0, 2) and the shell's folder (OSC 7).
 * The server reads them, not a renderer, so a terminal that no client shows still reports.
 */

type ProgramState = TerminalProgramStatus["state"];

interface ProgramRecord extends TerminalProgramStatus {
  readonly title: string | null;
}

export interface ProgramSignals {
  /** A string sequence whose end is in a later chunk. `text` is null once it is of no use. */
  open: { readonly isCommand: boolean; text: string | null } | null;
  /** The last chunk ended in ESC. */
  escape: boolean;
  readonly records: Map<string, ProgramRecord>;
  progress: ProgramRecord | null;
  title: string | null;
  currentDirectory: string | null;
  notice: TerminalNotice | null;
  /** The parts of an OSC 99 notification that is still arriving. */
  partialNotice: { readonly id: string; readonly title: string; readonly body: string } | null;
  /** What clients were last told, to skip reports that change nothing. */
  published: string;
  claudePromptTail: string;
}

const MAX_SEQUENCE_LENGTH = 4_096;
const MAX_TITLE_LENGTH = 120;
const MAX_TEXT_LENGTH = 240;
const MAX_RECORDS = 64;
const NOTICE_SPACING_MS = 3_000;
const STATES: ReadonlyArray<ProgramState> = ["idle", "done", "working", "error", "blocked"];
const KINDS = ["permission", "question", "auth"] as const;
const STATUS_SUPPORT = "?:states=idle,working,done,blocked,error:kinds=permission,question,auth";
const RECORD_ID = /^[\w.+-]{1,32}(?:\/[\w.+-]{1,32}){0,7}$/;

export const makeProgramSignals = (): ProgramSignals => ({
  open: null,
  escape: false,
  records: new Map(),
  progress: null,
  title: null,
  currentDirectory: null,
  notice: null,
  partialNotice: null,
  published: "",
  claudePromptTail: "",
});

/** Whether there is something new to tell clients since this last returned true. */
export function takeSignalChange(signals: ProgramSignals): boolean {
  const { title, currentDirectory, notice } = signals;
  const next = JSON.stringify([programStatus(signals), title, currentDirectory, notice?.at]);
  if (next === signals.published) return false;
  signals.published = next;
  return true;
}

/** One line of visible text. Programs choose it, so nothing in it may hide or reorder the rest. */
function plainText(text: string, maxLength: number): string | null {
  const line = text
    .slice(0, MAX_SEQUENCE_LENGTH)
    .replace(/[\p{Cf}\u2028\u2029\uFFFD]/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  const characters = Array.from(line);
  if (characters.length === 0) return null;
  return characters.length <= maxLength ? line : `${characters.slice(0, maxLength - 1).join("")}…`;
}

function decodeBase64(value: string): string | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const text = Buffer.from(value, "base64").toString("utf8");
  return /[\p{Cc}\uFFFD]/u.test(text) ? null : text;
}

/** The most urgent record, and the newest of those. */
function currentRecord(signals: ProgramSignals): ProgramRecord | null {
  let current: ProgramRecord | null = null;
  for (const record of signals.records.values()) {
    if (current === null || STATES.indexOf(record.state) >= STATES.indexOf(current.state)) {
      current = record;
    }
  }
  return current ?? signals.progress;
}

export function programStatus(signals: ProgramSignals): TerminalProgramStatus | null {
  const record = currentRecord(signals);
  return (
    record && {
      state: record.state,
      kind: record.kind,
      progress: record.progress ?? signals.progress?.progress ?? null,
      message: record.message ?? record.title,
    }
  );
}

export function readClaudeTrustPrompt(signals: ProgramSignals, chunk: string): void {
  if (signals.records.has("claude-trust")) return;
  const text = signals.claudePromptTail + chunk;
  const visible = NodeUtil.stripVTControlCharacters(text);
  signals.claudePromptTail = text.slice(-256);
  const match =
    /(?:Trust this folder\?|Do you trust the files in this folder\?|Is this a project you created or one you trust\?)/iu.exec(
      visible,
    );
  if (!match) return;
  signals.records.set("claude-trust", {
    title: null,
    state: "blocked",
    kind: "permission",
    progress: null,
    message: match[0],
  });
}

export function clearClaudeTrustPrompt(signals: ProgramSignals): boolean {
  if (!signals.records.delete("claude-trust")) return false;
  signals.claudePromptTail = "";
  return true;
}

interface ReadContext {
  readonly now: number;
  /** A shell rings the bell while the person types, so only a program's bell counts. */
  readonly isProgramRunning: boolean;
  /** Reports about another computer, such as the far side of ssh, say nothing about this one. */
  readonly hostname: string;
  readonly reportResume?: (body: string) => void;
}

/** Takes in one chunk of output. Returns what the terminal must answer. */
export function readProgramSignals(
  signals: ProgramSignals,
  chunk: string,
  context: ReadContext,
): ReadonlyArray<string> {
  const data = signals.escape ? `\x1b${chunk}` : chunk;
  signals.escape = data.endsWith("\x1b");
  const answers: string[] = [];
  let at = 0;
  while (at < data.length) {
    if (signals.open === null) {
      const start = /\x07|\x1b[\]PX^_c]/g;
      start.lastIndex = at;
      const match = start.exec(data);
      if (match === null) break;
      at = start.lastIndex;
      if (match[0] === "\x07") {
        if (context.isProgramRunning && signals.records.size === 0) {
          notify(signals, { kind: "bell", title: null, text: null }, context.now);
        }
      } else if (match[0] === "\x1bc") {
        signals.records.clear();
        signals.progress = null;
      } else {
        const isCommand = match[0] === "\x1b]";
        signals.open = { isCommand, text: isCommand ? "" : null };
      }
      continue;
    }
    const { isCommand, text } = signals.open;
    const end = isCommand ? /[\x07\x18\x1a\x1b]/g : /[\x18\x1a\x1b]/g;
    end.lastIndex = at;
    const match = end.exec(data);
    const stop = match === null ? data.length : match.index;
    const whole =
      text === null || text.length + stop - at > MAX_SEQUENCE_LENGTH
        ? null
        : text + data.slice(at, stop);
    if (match === null) {
      signals.open.text = whole;
      break;
    }
    signals.open = null;
    const terminator = match[0];
    at = terminator === "\x1b" ? stop : stop + 1;
    if (whole !== null && (terminator === "\x07" || terminator === "\x1b")) {
      const answer = readCommand(signals, whole, context);
      if (answer !== null) {
        answers.push(`\x1b]${answer}${terminator === "\x07" ? "\x07" : "\x1b\\"}`);
      }
    }
  }
  return answers;
}

function readCommand(
  signals: ProgramSignals,
  command: string,
  context: ReadContext,
): string | null {
  const separator = command.indexOf(";");
  const body = separator === -1 ? "" : command.slice(separator + 1);
  switch (separator === -1 ? command : command.slice(0, separator)) {
    case "0":
    case "2":
      // The spinner or status mark in front changes many times a second and Fox shows its own.
      signals.title = plainText(
        body.replace(/^\s*[\u2800-\u28FF✳✶✻✽✢·●○◐◓◑◒✓✔✗⏳]+\s+/u, ""),
        MAX_TITLE_LENGTH,
      );
      return null;
    case "7":
      signals.currentDirectory = readDirectory(body, context.hostname) ?? signals.currentDirectory;
      return null;
    case "9": {
      if (body.startsWith("4;")) {
        readProgress(signals, body.slice(2), context.now);
        // ConEmu uses the other numbers for its own commands.
      } else if (!/^\d{1,2}(;|$)/.test(body)) {
        notify(signals, { kind: "message", title: null, text: body }, context.now);
      }
      return null;
    }
    case "99":
      readKittyNotification(signals, body, context.now);
      return null;
    case "133":
      if (body.startsWith("C")) {
        startProgram(signals);
      } else if (body.startsWith("A") || body.startsWith("D")) {
        endProgram(signals);
      }
      return null;
    case "777": {
      const [action, title = "", ...text] = body.split(";");
      if (action === "notify") {
        notify(signals, { kind: "message", title, text: text.join(";") }, context.now);
      }
      return null;
    }
    case "7577":
      context.reportResume?.(body);
      return null;
    case "7501":
      if (body === "?") return `7501;${STATUS_SUPPORT}`;
      readStatus(signals, body, context.now);
      return null;
    default:
      return null;
  }
}

function startProgram(signals: ProgramSignals): void {
  signals.records.clear();
  signals.progress = null;
  signals.title = null;
}

/** The program has gone. What it finished or failed stays until the person has seen it. */
export function endProgram(signals: ProgramSignals): void {
  for (const [id, { state }] of signals.records) {
    if (state !== "done" && state !== "error") signals.records.delete(id);
  }
  signals.progress = null;
  signals.title = null;
}

function readDirectory(text: string, hostname: string): string | null {
  const match = /^(file|kitty-shell-cwd):\/\/([^/]*)(\/.*)$/.exec(text);
  if (match === null) return null;
  const host = match[2]!.toLowerCase();
  const local = hostname.toLowerCase();
  if (host !== "" && host !== "localhost" && host.split(".")[0] !== local.split(".")[0]) {
    return null;
  }
  let path = match[3]!;
  if (match[1] === "file") {
    try {
      path = decodeURIComponent(path);
    } catch {
      return null;
    }
  }
  if (/\p{Cc}/u.test(path)) return null;
  return /^\/[A-Za-z]:/.test(path) ? path.slice(1) : path;
}

function readProgress(signals: ProgramSignals, body: string, now: number): void {
  const [mode, value = ""] = body.split(";");
  const progress = /^\d{1,3}$/.test(value) && Number(value) <= 100 ? Number(value) : null;
  const before = currentRecord(signals)?.state;
  signals.progress =
    mode === "1" || mode === "2" || mode === "3" || mode === "4"
      ? {
          state: mode === "2" ? "error" : "working",
          kind: null,
          progress: mode === "3" ? null : progress,
          title: null,
          message: null,
        }
      : null;
  notifyStatus(signals, before, now);
}

function readStatus(signals: ProgramSignals, body: string, now: number): void {
  const values = new Map<string, string>();
  for (const pair of body.split(":")) {
    const equals = pair.indexOf("=");
    if (equals === -1) continue;
    const key = pair.slice(0, equals).trim();
    const value = pair.slice(equals + 1).trim();
    if (key === "id" && !RECORD_ID.test(value)) return;
    if (/^[\w.+\-,/=]*$/.test(value)) values.set(key, value);
  }
  const id = values.get("id") ?? "";
  if (id.length > 128) return;
  const before = currentRecord(signals)?.state;
  if (values.get("state") === "clear") {
    for (const key of signals.records.keys()) {
      if (id === "" || key === id || key.startsWith(`${id}/`)) signals.records.delete(key);
    }
    return;
  }
  const state = STATES.find((candidate) => candidate === values.get("state"));
  const title = decodeBase64(values.get("title") ?? "");
  const message = decodeBase64(values.get("msg") ?? "");
  if (state === undefined || title === null || message === null) return;
  const progress = values.get("progress") ?? "";
  // Set again at the end, so the first one is always the oldest.
  signals.records.delete(id);
  signals.records.set(id, {
    state,
    kind: state === "blocked" ? (KINDS.find((kind) => kind === values.get("kind")) ?? null) : null,
    progress:
      (state === "working" || state === "blocked") &&
      /^\d{1,3}$/.test(progress) &&
      Number(progress) <= 100
        ? Number(progress)
        : null,
    title: plainText(title, MAX_TITLE_LENGTH),
    message: plainText(message, MAX_TEXT_LENGTH),
  });
  if (signals.records.size > MAX_RECORDS) {
    signals.records.delete(signals.records.keys().next().value!);
  }
  notifyStatus(signals, before, now);
}

function notifyStatus(
  signals: ProgramSignals,
  before: ProgramState | undefined,
  now: number,
): void {
  const record = currentRecord(signals);
  if (record === null || record.state === before) return;
  if (record.state === "idle" || record.state === "working") return;
  notify(signals, { kind: record.state, title: record.title, text: record.message }, now);
}

function readKittyNotification(signals: ProgramSignals, body: string, now: number): void {
  const separator = body.indexOf(";");
  if (separator === -1) return;
  const options = new Map(
    body
      .slice(0, separator)
      .split(":")
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
  );
  const part = options.get("p") ?? "title";
  if (part !== "title" && part !== "body") return;
  const raw = body.slice(separator + 1);
  const text = options.get("e") === "1" ? Buffer.from(raw, "base64").toString("utf8") : raw;
  const id = options.get("i") ?? "";
  const partial = signals.partialNotice?.id === id ? signals.partialNotice : null;
  const next = {
    id,
    title: ((partial?.title ?? "") + (part === "title" ? text : "")).slice(0, MAX_SEQUENCE_LENGTH),
    body: ((partial?.body ?? "") + (part === "body" ? text : "")).slice(0, MAX_SEQUENCE_LENGTH),
  };
  if (options.get("d") === "0") {
    signals.partialNotice = next;
    return;
  }
  signals.partialNotice = null;
  notify(signals, { kind: "message", title: next.title, text: next.body }, now);
}

function notify(signals: ProgramSignals, notice: Omit<TerminalNotice, "at">, now: number): void {
  const title = plainText(notice.title ?? "", MAX_TITLE_LENGTH);
  const text = plainText(notice.text ?? "", MAX_TEXT_LENGTH);
  if (notice.kind === "message" && title === null && text === null) return;
  const last = signals.notice;
  // A request for the person may follow anything at once, but not another request.
  const isUrgent = notice.kind === "blocked" && last?.kind !== "blocked";
  if (last !== null && now - last.at < NOTICE_SPACING_MS && !isUrgent) return;
  signals.notice = { kind: notice.kind, title, text, at: now };
}
