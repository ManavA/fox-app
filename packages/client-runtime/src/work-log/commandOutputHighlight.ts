import { parse } from "unbash";

import { sourceHighlightLanguage } from "../highlightingExtensions.ts";
import { commandDisplayText } from "./commandLabel.ts";

export type OutputRole = "heading" | "path" | "info" | "error" | "warning" | "success" | "number";

export interface OutputRange {
  readonly start: number;
  readonly end: number;
  readonly role: OutputRole;
}

type OutputHighlight =
  | { readonly kind: "syntax"; readonly language: string }
  | { readonly kind: "ranges"; readonly ranges: ReadonlyArray<OutputRange> };

const MAX_OUTPUT_LENGTH = 48 * 1024;
const MAX_COMMAND_LENGTH = 4096;
const MAX_RANGES = 1_200;
const MAX_CACHE_ENTRIES = 32;
const cache = new Map<string, OutputHighlight | null>();

export function simpleCommand(command: string): readonly string[] {
  const parsed = parse(commandDisplayText(command).replaceAll("\r\n", "\n"));
  const statement = parsed.commands[0];
  if (parsed.errors?.length || parsed.commands.length !== 1 || !statement || statement.background)
    return [];
  const invocation = statement.command;
  if (invocation.type !== "Command" || !invocation.name || invocation.redirects.length) return [];
  const [program] = invocation.name.value.split(/[\\/]/u).slice(-1);
  if (invocation.args.some((argument) => argument.type !== "Word")) return [];
  return [
    program ?? "",
    ...invocation.args.flatMap((argument) => (argument.type === "Word" ? [argument.value] : [])),
  ];
}

export function displayedFile(
  program: string | undefined,
  operands: readonly string[],
): string | undefined {
  switch (program) {
    case "cat":
      return operands.length === 1 ? operands[0] : undefined;
    case "head":
      return operands.length === 3 &&
        /^(-n|--lines)$/u.test(operands[0]!) &&
        /^\d+$/u.test(operands[1]!)
        ? operands[2]
        : operands.length === 1
          ? operands[0]
          : undefined;
    case "sed":
      return operands.length === 3 && operands[0] === "-n" && /^\d+(?:,\d+)?p$/u.test(operands[1]!)
        ? operands[2]
        : undefined;
  }
  return undefined;
}

export function displayedOutputLanguage(filename: string | undefined, text: string) {
  if (!filename || /^[-~]|[$*?[\]{}]/u.test(filename) || /^[^\r\n]{2001}/mu.test(text)) return;
  const language = sourceHighlightLanguage(filename);
  return language === "text" ? undefined : language;
}

function inferOutput(text: string, command: string): OutputHighlight | null {
  const [program, ...args] = simpleCommand(command);
  const [subcommand] = args;
  const language = displayedOutputLanguage(displayedFile(program, args), text);
  if (language) return { kind: "syntax", language };

  const hasDiff =
    /^diff --(?:git|cc|combined) /mu.test(text) ||
    /^--- .+\r?\n\+\+\+ .+\r?\n@@ /mu.test(text) ||
    (program === "git" && subcommand === "diff" && /^@@ -\d+.* \+\d+.* @@/mu.test(text));
  const search = program === "grep" || program === "rg";
  const fixed = args.indexOf("-F");
  const searchTerm =
    search &&
    fixed !== -1 &&
    !args.includes("-i") &&
    !args.includes("--ignore-case") &&
    !args.includes("-v") &&
    !args.includes("--invert-match")
      ? args[fixed + 1]
      : undefined;
  const testCommand =
    /^(?:vitest|jest|pytest|cargo|go|npm|npx|pnpm|yarn|bun|vp)$/u.test(program ?? "") &&
    (/^(?:vitest|jest|pytest)$/u.test(program ?? "") ||
      args.some((arg) => /^(?:test|vitest|jest|pytest)$/u.test(arg)));
  const ranges: OutputRange[] = [];
  for (const match of text.matchAll(/[^\r\n]+/gu)) {
    const line = match[0];
    if (line.length > 2000) continue;
    const offset = match.index;
    const add = (role: OutputRole, start = 0, end = line.length) => {
      if (start < end) ranges.push({ role, start: offset + start, end: offset + end });
    };
    const fields = (pattern: RegExp, roles: ReadonlyArray<OutputRole>): boolean => {
      const indices = pattern.exec(line)?.indices;
      if (!indices) return false;
      for (const [index, role] of roles.entries()) {
        const field = indices[index + 1];
        if (field) add(role, field[0], field[1]);
      }
      return true;
    };
    if (hasDiff) {
      if (/^(?:diff --git |index [\da-f]+\.\.[\da-f]+|--- |\+\+\+ )/u.test(line)) add("heading");
      else if (/^@@/u.test(line)) add("info");
      else if (line.startsWith("+")) add("success");
      else if (line.startsWith("-")) add("error");
    } else if (program === "git" && subcommand === "status") {
      if (/^(?:On branch |Changes |Untracked files:|Your branch |nothing to commit)/u.test(line))
        add("heading");
      else if (fields(/^(\?\?) (\S.*)$/du, ["warning", "path"])) {
        /* porcelain untracked path */
      } else if (!fields(/^([ MADRCUT?!]{2}) (\S.*)$/du, ["info", "path"]))
        fields(/^\s+(modified:|new file:|deleted:|renamed:)\s+(\S.*)$/du, ["info", "path"]);
    } else if (program === "git" && subcommand === "log") {
      if (/^(?:Author|Date|Merge):/u.test(line)) add("heading", 0, line.indexOf(":") + 1);
      else fields(/^(?:commit )?([\da-f]{7,64})(?= |$)/du, ["info"]);
    } else if (program === "ls" && args.some((option) => /^-[A-Za-z]*l/u.test(option))) {
      fields(
        /^([bcdlps-][rwxstST-]{9}[+@.]?)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.*)$/du,
        ["info", "number", "path"],
      );
    } else if (search) {
      const prefix = /^(?:([^:\s]+(?:[/.][^:\s]+)):(?:(\d+):)?(?:(\d+):)?|(\d+):)/du.exec(line);
      if (prefix?.indices) {
        for (const [index, role] of (["path", "number", "number", "number"] as const).entries()) {
          const field = prefix.indices[index + 1];
          if (field) add(role, field[0], field[1]);
        }
        if (searchTerm && !searchTerm.startsWith("-")) {
          for (
            let at = line.indexOf(searchTerm, prefix[0].length);
            at !== -1 && ranges.length <= MAX_RANGES;
            at = line.indexOf(searchTerm, at + searchTerm.length)
          )
            add("heading", at, at + searchTerm.length);
        }
      } else if (
        program === "rg" &&
        /^[^:\s]+[/.][^:\s]+$/u.test(line) &&
        /^\d+:/u.test(text.slice(offset + line.length).replace(/^\r?\n/u, ""))
      ) {
        add("path");
      }
    } else if (testCommand && fields(/^\s*(✓|✔|PASS)(?=\s)/du, ["success"])) {
      // A test runner's status prefix is separate from its description.
    } else if (testCommand && fields(/^\s*(×|✗|✕|FAIL)(?=\s)/du, ["error"])) {
      // A test runner's status prefix is separate from its description.
    } else if (
      fields(/^(.+?)(?:(?::(\d+)(?::(\d+))?:)|\((\d+,\d+)\):)\s+(?:fatal\s+)?(error)\b/du, [
        "path",
        "number",
        "number",
        "number",
        "error",
      ])
    ) {
      // The diagnostic matched and populated the ranges.
    } else if (
      fields(/^(.+?)(?:(?::(\d+)(?::(\d+))?:)|\((\d+,\d+)\):)\s+(warning)\b/du, [
        "path",
        "number",
        "number",
        "number",
        "warning",
      ])
    ) {
      // The diagnostic matched and populated the ranges.
    } else if (
      /^\s*(?:Test Files|Tests|Test Suites)\s+(?=\d+ (?:passed|failed|skipped)\b)/u.test(line)
    ) {
      for (const result of line.matchAll(/\d+ (passed|failed|skipped)\b/gu)) {
        add(
          result[1] === "passed" ? "success" : result[1] === "failed" ? "error" : "warning",
          result.index,
          result.index + result[0].length,
        );
      }
    }
    if (ranges.length > MAX_RANGES) return null;
  }
  return ranges.length === 0 ? null : { kind: "ranges", ranges };
}

export function commandOutputHighlight(text: string, command = ""): OutputHighlight | null {
  if (
    !text ||
    text.length > MAX_OUTPUT_LENGTH ||
    command.length > MAX_COMMAND_LENGTH ||
    text.includes("\x1b")
  )
    return null;
  const key = JSON.stringify([command, text]);
  const previous = cache.get(key);
  if (previous !== undefined) return previous;
  const highlight = inferOutput(text, command);
  if (cache.size === MAX_CACHE_ENTRIES) {
    const first = cache.keys().next();
    if (!first.done) cache.delete(first.value);
  }
  cache.set(key, highlight);
  return highlight;
}
