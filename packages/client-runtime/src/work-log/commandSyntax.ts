import { msg } from "gt-i18n";
import type { Command, Redirection, Word, WordPart } from "unbash";

import {
  embeddedScripts,
  parseShellCommand,
  MAX_HIGHLIGHTED_COMMAND_LENGTH,
  type EmbeddedScript,
} from "./embeddedScripts.ts";
import {
  SHELL_COMMAND_WRAPPERS,
  SHELL_PROGRAMS,
  shellWrapperTarget,
  shellInvocation,
  wrappedCommand,
  wrapperOption,
} from "./commandArguments.ts";
import { commandHighlightLanguage } from "./commandLabel.ts";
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
  | "number"
  | "value"
  | "operator"
  | "expansion"
  | "substitution";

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
  /^(?:git|gh|npm|npx|pnpm|yarn|bun|cargo|docker|podman|kubectl|go|uv|pip|vp|systemctl|apt|brew|ssh-keygen)$/u;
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

export type CommandCheckKind =
  | "quote"
  | "bracket"
  | "block"
  | "hereDocument"
  | "unquotedVariable"
  | "missingPath"
  | "missingProgram"
  | "administrator"
  | "deletes"
  | "downloadsAndRuns"
  | "outsideProject"
  | "forcePush";

export const COMMAND_CHECK_MESSAGES = {
  quote: msg("Unclosed quote"),
  bracket: msg("Unclosed bracket"),
  block: msg("Unclosed shell block"),
  hereDocument: msg("Unclosed here-document"),
  unquotedVariable: msg("Unquoted variable can split into multiple arguments"),
  missingPath: msg("Path does not exist"),
  missingProgram: msg("Program does not exist"),
  administrator: msg("Runs as administrator"),
  deletes: msg("Deletes files"),
  downloadsAndRuns: msg("Downloads and runs a script"),
  outsideProject: msg("Writes outside the project"),
  forcePush: msg("Force pushes"),
} satisfies Record<CommandCheckKind, string>;

export interface CommandCheck extends SourceRange {
  readonly kind: CommandCheckKind;
}

export interface CommandCheckContext {
  readonly approval?: boolean;
  readonly cwd?: string | undefined;
  readonly projectRoot?: string | undefined;
  /** Exact absences verified in this command's execution environment. */
  readonly missingPaths?: ReadonlySet<string>;
  readonly missingPrograms?: ReadonlySet<string>;
}

const APPROVAL_FACTS = new Set<CommandCheckKind>([
  "administrator",
  "deletes",
  "downloadsAndRuns",
  "outsideProject",
  "forcePush",
]);

export function commandApprovalFacts(code: string, context: CommandCheckContext = {}) {
  return [
    ...new Set(
      commandSyntaxChecks(code, { ...context, approval: true })
        .map(({ kind }) => kind)
        .filter((kind) => APPROVAL_FACTS.has(kind)),
    ),
  ];
}

type ShellLanguage = ReturnType<typeof commandHighlightLanguage>;
const SHELL_MARKS =
  /#[^\n]*|&&|\|\||\|&|;;|;&|[;|&()]|\b(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|in|select|function|coproc)\b/gu;
const ASSIGNMENT = /^[A-Za-z_]\w*=/u;
const WRITE_REDIRECTIONS = new Set([">", ">>", ">|", "<>", "&>", "&>>"]);
const FILE_OPERAND_PROGRAMS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "mv",
  "cp",
  "chmod",
  "chown",
  "truncate",
]);
const PROGRAM = /^(?:[\w.+-]+\/)*[\w.+-]+$/u;
const XARGS_VALUE = new Set([
  "-a",
  "-E",
  "-I",
  "-L",
  "-n",
  "-P",
  "-s",
  "--arg-file",
  "--replace",
  "--max-lines",
  "--max-args",
  "--max-procs",
  "--max-chars",
  "--eof",
  "--process-slot-var",
]);
const XARGS_FLAG =
  /^(?:-[0rtpx]+|-[aEILnPs].+|--(?:null|no-run-if-empty|verbose|interactive|exit)|--[\w-]+=.+)$/u;

function parsedCommand(code: string) {
  return parseShellCommand(code.replace(/\r(?=\n)/gu, " "));
}

function executable(word: string): string {
  return word.split("/").at(-1) ?? "";
}

function commandTarget(wrapper: string, tokens: readonly string[], start: number): number | null {
  if (wrapper === "env" || wrapper === "sudo" || wrapper === "xargs") {
    for (let i = start; i < tokens.length;) {
      const token = tokens[i]!;
      if (token === "--") return i + 1;
      if ((wrapper === "env" || wrapper === "sudo") && ASSIGNMENT.test(token)) {
        i++;
        continue;
      }
      if (!token.startsWith("-")) return i;
      const width =
        wrapper === "xargs"
          ? XARGS_VALUE.has(token)
            ? 2
            : XARGS_FLAG.test(token)
              ? 1
              : null
          : wrapperOption(wrapper, token, tokens[i + 1]);
      if (typeof width !== "number") return null;
      i += width;
    }
    return null;
  }
  const target = SHELL_COMMAND_WRAPPERS.has(wrapper)
    ? shellWrapperTarget(wrapper, tokens, start)
    : wrappedCommand(wrapper, tokens, start - 1);
  return typeof target === "number" ? target : null;
}

function commandWords(node: Command): Word[] {
  return node.name
    ? [node.name, ...node.args.filter((arg): arg is Word => arg.type === "Word")]
    : [];
}

function invocations(words: readonly Word[]): number[] {
  const tokens = words.map((word) => word.value);
  const indices: number[] = [];
  for (let index = 0; index < words.length && plainWord(words[index]!);) {
    indices.push(index);
    const target = commandTarget(executable(tokens[index]!), tokens, index + 1);
    if (
      target === null ||
      target <= index ||
      words.slice(index + 1, target).some((word) => !plainWord(word))
    )
      break;
    index = target;
  }
  return indices;
}

function walk(node: unknown, visit: (node: { type: string }) => void, depth = 0): void {
  if (depth > 48 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, depth + 1);
    return;
  }
  if (!("type" in node) || typeof node.type !== "string") return;
  if (node.type === "Script" && "source" in node && node.source !== undefined) return;
  visit(node as { type: string });
  const { toJSON } = node as { toJSON?: () => object };
  for (const child of Object.values(toJSON ? toJSON.call(node) : node))
    walk(child, visit, depth + 1);
}

function wordRole(word: Word): CommandSyntaxRole {
  if (PATH.test(word.value)) return "path";
  if (/^["']/u.test(word.text)) return "string";
  if (/^[+-]?\d+(?:\.\d+)?$/u.test(word.value)) return "number";
  return "value";
}

function commandRoles(code: string): ReadonlyArray<CommandSyntaxRange> {
  const ranges: CommandSyntaxRange[] = [];
  const covered = new Uint8Array(code.length);
  const add = (role: CommandSyntaxRole, start: number, end: number) => {
    if (start < end) ranges.push({ role, start, end });
  };
  const cover = ({ pos, end }: { pos: number; end: number }) => covered.fill(1, pos, end);
  const redirect = (node: Redirection) => {
    const start = node.descriptor?.end ?? node.pos;
    const at = code.indexOf(node.operator, start);
    if (at >= start && at < node.end) {
      add("redirect", node.pos, at + node.operator.length);
      covered.fill(1, node.pos, at + node.operator.length);
    }
    if (node.type === "HereDoc") {
      if (node.delimiter) {
        cover(node.delimiter);
        add("string", node.delimiter.pos, node.delimiter.end);
      }
      if (node.closing) {
        cover(node.closing);
        add("string", node.closing.pos, node.closing.end);
      }
      cover(node.body);
    } else if (
      node.type === "Redirect" &&
      node.target &&
      plainWord(node.target) &&
      node.operator !== ">&" &&
      node.operator !== "<&"
    ) {
      add("path", node.target.pos, node.target.end);
    }
  };
  const invocation = (node: Command) => {
    const words = commandWords(node);
    const indices = invocations(words);
    let subcommand = false;
    let options = true;
    for (const [index, word] of words.entries()) {
      if (indices.includes(index)) {
        add("heading", word.pos, word.end);
        subcommand = SUBCOMMAND_PROGRAMS.test(executable(word.value));
        options = true;
      } else if (!plainWord(word)) {
        subcommand = false;
      } else if (options && (word.value === "--" || FLAG.test(word.value))) {
        const equal = word.text.indexOf("=");
        const end = equal === -1 ? word.end : word.pos + equal;
        add("flag", word.pos, end);
        if (equal !== -1) add("value", end, word.end);
        if (word.value === "--") options = false;
        subcommand = false;
      } else {
        if (subcommand && SUBCOMMAND.test(word.value)) add("subcommand", word.pos, word.end);
        else if (word.value !== "[" && word.value !== "]") add(wordRole(word), word.pos, word.end);
        subcommand = false;
      }
    }
  };
  walk(parsedCommand(code), (node) => {
    switch (node.type) {
      case "Command":
        invocation(node as Command);
        break;
      case "HereDoc":
      case "HereString":
      case "Redirect":
        redirect(node as Redirection);
        break;
      case "Word":
        cover(node as Word);
        break;
      case "SingleQuoted":
      case "DoubleQuoted":
      case "AnsiCQuoted":
      case "LocaleString":
      case "SimpleExpansion":
      case "ParameterExpansion":
      case "CommandExpansion":
      case "ProcessSubstitution":
      case "ArithmeticExpansion":
      case "ArithmeticCommandExpansion": {
        const part = node as WordPart;
        if (part.type === "DoubleQuoted" && part.parts.every((item) => item.type === "Literal"))
          break;
        if (part.type === "SingleQuoted") break;
        const role =
          node.type.endsWith("Quoted") || node.type === "LocaleString"
            ? "string"
            : node.type === "SimpleExpansion"
              ? "variable"
              : node.type === "CommandExpansion" || node.type === "ProcessSubstitution"
                ? "substitution"
                : "expansion";
        if (part.type === "CommandExpansion" || part.type === "ProcessSubstitution") {
          const start = part.script?.pos ?? part.end;
          const end = part.script?.end ?? part.end;
          if (part.script?.source !== undefined || start < part.pos || end > part.end) {
            add(role, part.pos, part.end);
          } else {
            covered.fill(0, start, end);
            add(role, part.pos, start);
            add(role, end, part.end);
          }
        } else {
          add(role, part.pos, part.end);
        }
        break;
      }
    }
  });
  const grammarGaps = code
    .split("")
    .map((char, index) => (covered[index] && char !== "\n" ? " " : char))
    .join("");
  for (const match of grammarGaps.matchAll(SHELL_MARKS)) {
    const text = match[0];
    const role = text.startsWith("#") ? "comment" : /^[a-z]/u.test(text) ? "keyword" : "operator";
    add(role, match.index, match.index + text.length);
  }
  // A child expansion takes precedence over its enclosing quote.
  const roles: (CommandSyntaxRole | undefined)[] = [];
  for (const { start, end, role } of ranges) {
    for (let index = start; index < end; index++) roles[index] = role;
  }
  const flat: CommandSyntaxRange[] = [];
  for (let start = 0; start < roles.length;) {
    const role = roles[start];
    let end = start + 1;
    while (roles[end] === role && end < roles.length) end++;
    if (role) flat.push({ role, start, end });
    start = end;
  }
  return flat.length > MAX_COMMAND_RANGES ? NO_RANGES : flat;
}

function outsideProject(path: string, context: CommandCheckContext): boolean {
  if (
    !context.projectRoot?.startsWith("/") ||
    path.startsWith("~/") ||
    (!path.startsWith("/") && !context.cwd?.startsWith("/")) ||
    /[[*?]/u.test(path)
  )
    return false;
  const normalize = (absolute: string) => {
    const segments: string[] = [];
    for (const part of absolute.split("/")) {
      if (part === "..") segments.pop();
      else if (part && part !== ".") segments.push(part);
    }
    return "/" + segments.join("/");
  };
  const root = normalize(context.projectRoot);
  const target = normalize(path.startsWith("/") ? path : context.cwd + "/" + path);
  return root !== "/" && target !== root && !target.startsWith(root + "/");
}

function errorKind(message: string): CommandCheckKind | undefined {
  if (message.includes("quote") || message.includes("backtick")) return "quote";
  if (
    /unterminated (?:command substitution|process substitution|array subscript|parameter expansion|arithmetic)|expected .*\]\]|expected .*\)|expected .*\}/u.test(
      message,
    )
  )
    return "bracket";
  if (/expected .*to close|expected '(?:then|do|done|fi|esac)'/u.test(message)) return "block";
  return undefined;
}

function sudoRunsAsRoot(words: readonly Word[]): boolean {
  let user = "root";
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!.value;
    if (word === "-u" || word === "--user") user = words[++i]?.value ?? "";
    else if (word.startsWith("--user=")) user = word.slice("--user=".length);
    else if (word.startsWith("-u")) user = word.slice(2);
    else if (/^-[a-zA-Z]*u/u.test(word) && !word.startsWith("--")) return false;
  }
  return user === "root" || user === "#0";
}

const CHANGES_DIRECTORY = new Set(["cd", "pushd", "popd", "source", ".", "eval"]);

function literalWriteTargets(name: string, args: readonly Word[]): readonly Word[] {
  const multiple = name === "touch" || name === "tee" || name === "mkdir";
  if ((!multiple && name !== "cp" && name !== "mv") || args.some((arg) => !plainWord(arg)))
    return [];
  let options = true;
  const operands: Word[] = [];
  for (const arg of args) {
    if (options && arg.value === "--") {
      options = false;
      continue;
    }
    if (options && arg.value.startsWith("-")) {
      if (name === "mkdir" && (arg.value === "-p" || arg.value === "--parents")) continue;
      return [];
    }
    operands.push(arg);
  }
  return multiple ? operands : operands.length > 1 ? operands.slice(-1) : [];
}

export function commandSyntaxChecks(
  code: string,
  context: CommandCheckContext = {},
  language: ShellLanguage = commandHighlightLanguage(code),
  depth = 0,
): readonly CommandCheck[] {
  if (!code || code.length > MAX_HIGHLIGHTED_COMMAND_LENGTH || language !== "shellscript")
    return [];
  const checks: CommandCheck[] = [];
  const add = (kind: CommandCheckKind, pos: number, end: number) => {
    const start = Math.max(0, Math.min(code.length - 1, pos));
    if (!checks.some((check) => check.kind === kind && check.start === start))
      checks.push({ kind, start, end: Math.min(code.length, Math.max(start + 1, end)) });
  };
  const parsed = parsedCommand(code);
  let pathContext = context;
  if (context.approval && context.cwd !== undefined) {
    walk(parsed, (node) => {
      if (node.type !== "Command") return;
      const words = commandWords(node as Command);
      if (
        invocations(words).some((index) => CHANGES_DIRECTORY.has(executable(words[index]!.value)))
      ) {
        pathContext = { ...context, cwd: undefined };
      }
    });
  }
  for (const error of parsed.errors ?? []) {
    const kind = errorKind(error.message);
    if (kind) add(kind, error.pos, error.pos + 1);
  }
  const unquoted = (word: Word) => {
    for (const part of word.parts ?? []) {
      if (part.type === "SimpleExpansion" || part.type === "ParameterExpansion") {
        add("unquotedVariable", part.pos, part.end);
      }
    }
  };
  walk(parsed, (node) => {
    if (node.type === "HereDoc") {
      const doc = node as Extract<Redirection, { type: "HereDoc" }>;
      if (doc.delimiter && !doc.closing) add("hereDocument", doc.delimiter.pos, doc.delimiter.end);
    }
    if (node.type === "Redirect") {
      const { operator, target } = node as Extract<Redirection, { type: "Redirect" }>;
      if (!target || operator === "<&" || operator === ">&") return;
      unquoted(target);
      if (!plainWord(target)) return;
      if (
        context.approval &&
        WRITE_REDIRECTIONS.has(operator) &&
        outsideProject(target.value, pathContext)
      )
        add("outsideProject", target.pos, target.end);
      if (operator === "<" && context.missingPaths?.has(target.value))
        add("missingPath", target.pos, target.end);
    }
    if (node.type === "Command") {
      const words = commandWords(node as Command);
      const indices = invocations(words);
      const terminal = indices.at(-1);
      if (terminal === undefined) return;
      const program = words[terminal]!;
      const name = executable(program.value);
      const args = words.slice(terminal + 1);
      const operands = args.filter((arg) => plainWord(arg)).map((arg) => arg.value);
      const optionEnd = operands.indexOf("--");
      const flags = optionEnd < 0 ? operands : operands.slice(0, optionEnd);
      if (name === "[" && args.at(-1)?.text !== "]") add("bracket", program.pos, program.end);
      if (FILE_OPERAND_PROGRAMS.has(name)) {
        for (const arg of args) unquoted(arg);
      }
      if (context.missingPrograms?.has(program.value) && PROGRAM.test(program.value))
        add("missingProgram", program.pos, program.end);
      if (!context.approval) return;
      for (let i = 0; i + 1 < indices.length; i++) {
        const index = indices[i]!;
        const wrapper = words[index]!;
        const wrapperArgs = words.slice(index + 1, indices[i + 1]!);
        if (executable(wrapper.value) === "sudo" && sudoRunsAsRoot(wrapperArgs))
          add("administrator", wrapper.pos, wrapper.end);
      }
      if (SHELL_PROGRAMS.has(name) && name !== "fish" && depth < 4) {
        const inline = shellInvocation(
          name,
          args.map((word) => word.value),
        );
        const script = inline.index === null ? undefined : args[inline.index];
        if (script && plainWord(script)) {
          for (const { kind } of commandSyntaxChecks(
            script.value.slice(inline.offset),
            pathContext,
            "shellscript",
            depth + 1,
          )) {
            if (APPROVAL_FACTS.has(kind)) add(kind, script.pos, script.end);
          }
        }
      }
      for (const target of literalWriteTargets(name, args)) {
        if (outsideProject(target.value, pathContext))
          add("outsideProject", target.pos, target.end);
      }
      if (
        ((name === "rm" || name === "rmdir" || name === "unlink") &&
          !flags.some((arg) => arg === "--help" || arg === "--version") &&
          args.some(
            (arg, index) =>
              !plainWord(arg) ||
              !arg.value.startsWith("-") ||
              (optionEnd !== -1 && index > optionEnd),
          )) ||
        (name === "find" && flags.includes("-delete"))
      )
        add("deletes", program.pos, program.end);
      if (
        name === "git" &&
        args[0]?.value === "push" &&
        !flags.some((arg) => arg === "--dry-run" || /^-[a-z]*n[a-z]*$/u.test(arg)) &&
        flags
          .slice(1)
          .some(
            (flag) =>
              flag === "--force" ||
              flag === "--force-with-lease" ||
              flag.startsWith("--force-with-lease=") ||
              /^-[a-z]*f[a-z]*$/u.test(flag) ||
              flag.startsWith("+"),
          )
      )
        add("forcePush", program.pos, args[0].end);
    }
    if (
      context.approval &&
      node.type === "Pipeline" &&
      "commands" in node &&
      Array.isArray(node.commands)
    ) {
      for (let index = 1; index < node.commands.length; index++) {
        const from = node.commands[index - 1];
        const to = node.commands[index];
        if (from?.type !== "Command" || to?.type !== "Command") continue;
        const fromWords = commandWords(from);
        const toWords = commandWords(to);
        const fromIndex = invocations(fromWords).at(-1);
        const toIndex = invocations(toWords).at(-1);
        if (fromIndex === undefined || toIndex === undefined) continue;
        const source = fromWords[fromIndex]!;
        const target = toWords[toIndex]!;
        const args = fromWords.slice(fromIndex + 1).map((word) => word.value);
        const downloaded =
          args.some((arg) => /^https?:\/\//iu.test(arg)) &&
          ((executable(source.value) === "curl" &&
            !args.some((arg) =>
              /^(?:-[a-z]*[oOI]|--output|--remote-name|--head|--write-out)/u.test(arg),
            )) ||
            (executable(source.value) === "wget" &&
              args.some(
                (arg, i) =>
                  /^-[a-z]*O-$/u.test(arg) ||
                  arg === "--output-document=-" ||
                  (arg === "-O" && args[i + 1] === "-"),
              )));
        const script = toWords.slice(toIndex + 1);
        if (
          downloaded &&
          !from.redirects.some(
            (redirection: Redirection) =>
              WRITE_REDIRECTIONS.has(redirection.operator) &&
              (redirection.descriptor?.type !== "FileDescriptor" ||
                redirection.descriptor.value === 1),
          ) &&
          SHELL_PROGRAMS.has(executable(target.value)) &&
          script.every((word) => word.value === "-" || /^-[sexu]+$/u.test(word.value)) &&
          !to.redirects.some((redirection: Redirection) => redirection.operator.startsWith("<"))
        ) {
          add("downloadsAndRuns", source.pos, source.end);
        }
      }
    }
  });
  return checks.sort((a, b) => a.start - b.start);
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
  language: ShellLanguage = commandHighlightLanguage(code),
): ReadonlyArray<CommandSyntaxRange> {
  if (!code || code.length > MAX_HIGHLIGHTED_COMMAND_LENGTH) return NO_RANGES;
  const key = language + "\0" + code;
  const previous = cache.get(key);
  if (previous) return previous;
  const scripts = embedded ?? embeddedScripts(code);
  const base = (language === "shellscript" ? commandRoles(code) : NO_RANGES).filter(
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
  cache.set(key, bounded);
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
