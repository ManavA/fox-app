import { parse, type Command, type Redirection, type Word } from "unbash";

import {
  embeddedScripts,
  MAX_HIGHLIGHTED_COMMAND_LENGTH,
  type EmbeddedScript,
} from "./embeddedScripts.ts";
import type { SyntaxToken } from "./syntaxTokens.ts";

export type CommandSyntaxRole =
  | "heading"
  | "subcommand"
  | "flag"
  | "path"
  | "redirect"
  | "comment"
  | "string"
  | "variable"
  | "property"
  | "keyword"
  | "number";

interface SourceRange {
  readonly start: number;
  readonly end: number;
}

interface CommandSyntaxRange extends SourceRange {
  readonly role: CommandSyntaxRole;
}

export interface SyntaxOverlay extends SourceRange {
  readonly color: string;
}

export { MAX_HIGHLIGHTED_COMMAND_LENGTH };
const MAX_COMMAND_RANGES = 256;
const cache = new Map<string, ReadonlyArray<CommandSyntaxRange>>();
const NO_RANGES: readonly CommandSyntaxRange[] = [];

const SUBCOMMAND_PROGRAMS =
  /^(?:git|gh|npm|npx|pnpm|yarn|bun|cargo|docker|podman|kubectl|go|uv|pip|vp)$/u;
const SUBCOMMAND = /^[a-z][\w-]*$/iu;
const FLAG = /^(?:--?[a-z]|\+[a-z])/iu;
const PATH = /^(?:[.~]?[/\\]|[a-z]:[\\/])|^[\w.@~-]+[/\\]|^[\w.@~-]+\.[a-z\d]{1,10}$/iu;

function plainWord(word: Word): boolean {
  return (
    word.parts?.every(
      (part) =>
        part.type === "Literal" ||
        part.type === "SingleQuoted" ||
        (part.type === "DoubleQuoted" && part.parts.every((child) => child.type === "Literal")),
    ) ?? true
  );
}

function commandRoles(code: string): ReadonlyArray<CommandSyntaxRange> {
  // Replace CR with a space so the parser treats it as white space without shifting offsets.
  const parsed = parse(code.replace(/\r(?=\n)/gu, " "));
  if (parsed.errors?.length) return NO_RANGES;
  const ranges: CommandSyntaxRange[] = [];
  const add = (role: CommandSyntaxRole, start: number, end: number) => {
    if (start < end) ranges.push({ role, start, end });
  };
  const redirect = (node: Redirection) => {
    const start = node.descriptor?.end ?? node.pos;
    const at = code.indexOf(node.operator, start);
    if (at >= start && at < node.end) add("redirect", node.pos, at + node.operator.length);
    if (
      node.type === "Redirect" &&
      node.target &&
      plainWord(node.target) &&
      node.operator !== ">&" &&
      node.operator !== "<&"
    )
      add("path", node.target.pos, node.target.end);
  };
  const invocation = (node: Command) => {
    const name = node.name;
    if (!name || !plainWord(name)) return;
    add("heading", name.pos, name.end);
    const program =
      name.value
        .split(/[\\/]/u)
        .at(-1)
        ?.replace(/\.exe$/iu, "") ?? "";
    let subcommand = SUBCOMMAND_PROGRAMS.test(program);
    let options = true;
    for (const argument of node.args) {
      if (argument.type !== "Word") continue;
      const value = argument.value;
      if (!plainWord(argument)) {
        for (const part of argument.parts ?? []) {
          for (const item of part.type === "DoubleQuoted" ? part.parts : [part]) {
            if (item.type === "SimpleExpansion") add("variable", item.pos, item.end);
          }
        }
        subcommand = false;
        continue;
      }
      if (value === "--") {
        add("flag", argument.pos, argument.end);
        options = false;
        subcommand = false;
      } else if (options && FLAG.test(value)) {
        const equal = argument.text.indexOf("=");
        add("flag", argument.pos, equal === -1 ? argument.end : argument.pos + equal);
        // Flags before a subcommand can consume an argument with the same spelling.
        subcommand = false;
      } else {
        if (subcommand && SUBCOMMAND.test(value)) add("subcommand", argument.pos, argument.end);
        else if (PATH.test(value)) add("path", argument.pos, argument.end);
        else if (/^["']/u.test(argument.text)) add("string", argument.pos, argument.end);
        else if (/^[+-]?\d+(?:\.\d+)?$/u.test(value)) add("number", argument.pos, argument.end);
        subcommand = false;
      }
    }
    for (const nodeRedirect of node.redirects) redirect(nodeRedirect);
  };

  const visit = (node: unknown, depth: number) => {
    if (
      node === null ||
      typeof node !== "object" ||
      depth > 32 ||
      ranges.length > MAX_COMMAND_RANGES
    )
      return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (!("type" in node)) return;
    if (node.type === "Command") {
      invocation(node as Command);
      return;
    }
    if (node.type === "Word") return;
    const { toJSON } = node as { toJSON?: () => object };
    for (const value of Object.values(toJSON ? toJSON.call(node) : node)) visit(value, depth + 1);
  };
  visit(parsed.commands, 0);
  return ranges.length > MAX_COMMAND_RANGES ? NO_RANGES : ranges.sort((a, b) => a.start - b.start);
}

const JQ_TOKENS =
  /(?<comment>#[^\n]*)|(?<string>"(?:\\.|[^"\\])*")|(?<variable>\$[A-Za-z_]\w*)|(?<property>\.[A-Za-z_]\w*)|(?<keyword>\b(?:as|def|if|then|else|elif|end|and|or|try|catch|reduce|foreach|select|map|empty|true|false|null)\b)|(?<number>\b\d+(?:\.\d+)?\b)/gu;
const SED_COMMAND =
  /^(?:(?<first>\d+)(?:,(?<last>\d+))?)?(?<keyword>[pPdDqQhHgGx=nN]|s(?=\/))(?=$|[\s;/])/dmu;
const SED_SUBSTITUTION = /^\/(?<pattern>(?:\\.|[^/\\])*)\/(?<replacement>(?:\\.|[^/\\])*)\//du;

export function hasCommandSyntaxGrammar(script: EmbeddedScript): boolean {
  return script.language !== "jq" && script.language !== "sed";
}

function lexicalScriptRanges(script: EmbeddedScript): CommandSyntaxRange[] {
  const ranges: CommandSyntaxRange[] = [];
  const add = (role: CommandSyntaxRole, offset: number, length: number) => {
    if (length === 0) return;
    const start = script.starts[offset];
    const end = script.ends[offset + length - 1];
    if (start !== undefined && end !== undefined) ranges.push({ role, start, end });
  };
  if (script.language === "jq") {
    for (const match of script.text.matchAll(JQ_TOKENS)) {
      const entry = Object.entries(match.groups ?? {}).find(([, value]) => value !== undefined);
      if (entry) add(entry[0] as CommandSyntaxRole, match.index, match[0].length);
    }
  } else if (script.language === "sed") {
    const match = SED_COMMAND.exec(script.text);
    const groups = match?.indices?.groups;
    if (!match || !groups || !groups.keyword) return ranges;
    const field = (role: CommandSyntaxRole, indices: [number, number] | undefined, offset = 0) => {
      if (indices) add(role, offset + indices[0], indices[1] - indices[0]);
    };
    field("number", groups.first);
    field("number", groups.last);
    field("keyword", groups.keyword);
    if (match.groups?.keyword === "s") {
      const offset = groups.keyword[1];
      const substitute = SED_SUBSTITUTION.exec(script.text.slice(offset))?.indices?.groups;
      field("string", substitute?.pattern, offset);
      field("string", substitute?.replacement, offset);
    }
  }
  return ranges;
}

export function commandSyntaxRanges(
  code: string,
  embedded?: ReadonlyArray<EmbeddedScript>,
): ReadonlyArray<CommandSyntaxRange> {
  if (!code || code.length > MAX_HIGHLIGHTED_COMMAND_LENGTH) return NO_RANGES;
  const previous = cache.get(code);
  if (previous) return previous;
  const scripts = embedded ?? embeddedScripts(code);
  const base = commandRoles(code).filter(
    ({ start, end }) =>
      !scripts.some((script) => start < script.ends.at(-1)! && script.starts[0]! < end),
  );
  const ranges = [...base, ...scripts.flatMap(lexicalScriptRanges)].sort(
    (a, b) => a.start - b.start,
  );
  if (cache.size === 64) {
    const first = cache.keys().next();
    if (!first.done) cache.delete(first.value);
  }
  const bounded = ranges.length > MAX_COMMAND_RANGES ? NO_RANGES : ranges;
  cache.set(code, bounded);
  return bounded;
}

/** Overlays sorted, non-overlapping source ranges without changing token text. */
export function applySyntaxOverlays(
  lines: ReadonlyArray<ReadonlyArray<SyntaxToken>>,
  overlays: ReadonlyArray<SyntaxOverlay>,
): ReadonlyArray<ReadonlyArray<SyntaxToken>> {
  if (overlays.length === 0) return lines;
  let index = 0;
  return lines.map((line) =>
    line.flatMap((token) => {
      const end = token.offset + token.content.length;
      let start = token.offset;
      const pieces: SyntaxToken[] = [];
      const push = (next: number, overlay?: SyntaxOverlay) => {
        pieces.push({
          ...token,
          offset: start,
          content: token.content.slice(start - token.offset, next - token.offset),
          ...(overlay && { color: overlay.color }),
        });
        start = next;
      };
      while (start < end) {
        const overlay = overlays[index];
        if (!overlay || overlay.start >= end) break;
        if (overlay.end <= start) {
          index++;
        } else if (overlay.start > start) {
          push(overlay.start);
        } else {
          push(Math.min(end, overlay.end), overlay);
        }
      }
      if (start === token.offset) return token;
      if (start < end) push(end);
      return pieces;
    }),
  );
}
