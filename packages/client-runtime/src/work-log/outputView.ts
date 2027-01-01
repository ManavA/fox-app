import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";

import { displayedFile, displayedOutputLanguage, simpleCommand } from "./commandOutputHighlight.ts";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

type LineKind =
  | "diagnostics"
  | "logs"
  | "shell"
  | "trace"
  | "tests"
  | "diff"
  | "git-log"
  | "git-status"
  | "listing"
  | "tree"
  | "files"
  | "search"
  | "env";

type OutputBlock =
  | { kind: "plain" | "ansi" | "markdown"; text: string }
  | { kind: "source" | "yaml" | "toml" | "html" | "xml"; text: string; language: string }
  | { kind: "json" | "jsonl"; records: JsonValue[] }
  | { kind: "table"; rows: string[][] }
  | { kind: LineKind; text: string; lines: OutputLine[] };

export type OutputView =
  | OutputBlock
  | { kind: "sections"; sections: { title: string; view: OutputBlock }[] };

export interface OutputLine {
  text: string;
  path?: string | undefined;
  pathLabel?: string | undefined;
  match?: string | undefined;
  shell?: string | undefined;
  diagnostic?: OutputDiagnostic | undefined;
  roleLabel?: string | undefined;
  role?: "heading" | "error" | "success" | "warning" | "info" | undefined;
  fold?: "library" | "passed";
}

const MAX_SIZE = 48 * 1024;
const MAX_LINES = 400;
const pathPattern = String.raw`(?:(?:(?:[A-Za-z]:)?[\\/])?[\w@~+. -]+[\\/](?:[\w@+. -]+[\\/])*[\w@+. -]+|[\w@~+. -]+\.[\w-]+)`;
const searchPrefix = new RegExp(`^(${pathPattern}:\\d+(?::\\d+)?):`, "u");
const groupedSearchPath = new RegExp(`^${pathPattern}$`, "u");
const fileMode =
  /^([bcdlps-][rwxstST-]{9}[+@.]?)\s+\d+\s+\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+(.+)$/u;
const libraryFrame =
  /(?:\bnode:|(?:^|[\\/])(?:node_modules|site-packages|dist-packages|vendor|\.rustup|\.cargo|lib\/python[^/]*)[\\/]|\/usr\/local\/go\/src\/|\bat (?:java|jdk|sun)\.)/u;
const failure =
  /(?:^\s*(?:[×✗✕]|FAIL(?:ED|URE)?\b|--- FAIL:|ERROR\b|not ok\b)|\s(?:FAILED|failed)\s*$|\b[1-9]\d* (?:failures|errors)\b)/u;
const pass = /(?:^\s*(?:[✓✔]|PASS\b|ok\b|--- PASS:)|(?:\.\.\.|\)) (?:ok|passed)\b)/u;
const counts =
  /(?:^\s*(?:Tests?(?: Files| Suites)?\b|Ran \d+ tests?\b|Executed \d+ tests?\b|test result:)|\b\d+ (?:failed|passed|skipped)\b|^FAILED \((?:errors|failures)=)/u;
const traceHeader =
  /^(?:Traceback \(most recent call last\):|Exception in thread "|thread '.+?' panicked at |panic: |fatal error: )/u;
const traceError =
  /(?:^\s*(?:[\w.]*?(?:Error|Exception)(?:\s|:|$)|Exception in thread |thread '.+?' panicked at |panic: |fatal error: )|: Fatal error:)/u;
const mainFields = ["type", "role", "text", "name", "status"];

export interface OutputDiagnostic {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
  readonly severity: "error" | "warning";
}

const compilerLocation =
  /^\s*(.+?)(?::(\d{1,8})(?::(\d{1,8}))?|\((\d{1,8}),(\d{1,8})\)):\s*(?:fatal )?(error|warning)(?=[:\s]|$)/iu;
const goLocation =
  /^\s*([\w@~./\\+-]+\.go):(\d{1,8}):(\d{1,8}): (?:undefined: |cannot |invalid operation: |syntax error: )/u;
const pytestError = /^((?:[\w.-]+[\\/])*[\w.-]+\.py):(\d+): (?:[\w.]*Error|[\w.]*Exception)\b/u;
const jestFile = /^\s*(?:PASS|FAIL)\s+(?:[\w.-]+[\\/])*[\w-]+\.(?:test|spec)\.[\w]+(?:\s|$)/u;
const pytestSummary = /^=+ short test summary info =+$/u;
const rustSeverity = /^(error|warning)(?:\[[A-Z]\d+\])?:\s+\S/iu;
const rustLocation = /^\s*-->\s+(.+?):(\d{1,8})(?::(\d{1,8}))?\s*$/u;
const logLevel =
  /^(?:\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?\s+\[?(TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL)\b|\[(TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL)\])(?=\s|:|\])/iu;
const logStatus = /^(SUCCESS|PENDING)(?=[ \t]+\S)/u;
const shortGitStatus = /^(?!  )[ MADRCUT?!]{2} (\S.*)$/u;
const shellPrompt = /^\$[ \t]+(\S.*)$/u;

function diagnosticLocation(
  path: string,
  line: string,
  column: string | undefined,
  severity: string,
) {
  if (
    Number(line) < 1 ||
    (column !== undefined && Number(column) < 1) ||
    !/^(?:[a-z]:[\\/])?[^:<>|?*"\r\n]+$/iu.test(path) ||
    !/[\\/]|\.[\w-]+$/u.test(path)
  )
    return;
  return {
    path,
    line: Number(line),
    ...(column !== undefined ? { column: Number(column) } : {}),
    severity: severity.toLowerCase() === "warning" ? "warning" : "error",
  } satisfies OutputDiagnostic;
}

function diagnosticRows(lines: readonly string[]) {
  const matches = new Map<number, { diagnostic: OutputDiagnostic; label: string }>();
  for (const [index, line] of lines.entries()) {
    if (line.length > 2000) continue;
    const location = compilerLocation.exec(line);
    if (location) {
      const diagnostic = diagnosticLocation(
        location[1]!.trim(),
        (location[2] ?? location[4])!,
        location[3] ?? location[5],
        location[6]!,
      );
      if (diagnostic) {
        const label = location[4]
          ? `${diagnostic.path}(${location[4]},${location[5]})`
          : `${diagnostic.path}:${location[2]}${location[3] ? `:${location[3]}` : ""}`;
        matches.set(index, { diagnostic, label });
      }
    }
    const go = goLocation.exec(line);
    if (go) {
      const diagnostic = diagnosticLocation(go[1]!, go[2]!, go[3]!, "error");
      if (diagnostic) matches.set(index, { diagnostic, label: `${go[1]}:${go[2]}:${go[3]}` });
    }
    const previous = lines[index - 1];
    if (!previous || previous.length > 2000 || !line.trimStart().startsWith("-->")) continue;
    const header = rustSeverity.exec(previous);
    const continuation = header ? rustLocation.exec(line) : null;
    if (!header || !continuation) continue;
    const diagnostic = diagnosticLocation(
      continuation[1]!,
      continuation[2]!,
      continuation[3],
      header[1]!,
    );
    if (diagnostic) matches.set(index, { diagnostic, label: line.trim().slice(4).trimStart() });
  }
  return matches;
}

export function outputDiagnostics(text: string, command = ""): readonly OutputDiagnostic[] {
  if (command.length > 4096 || !/(?:error|warning|\.go:)/iu.test(text)) return [];
  const [program, ...args] = simpleCommand(command);
  if (program === "grep" || program === "rg" || displayedFile(program, args)) return [];
  const plain = /[\x1b\u009b]/u.test(text)
    ? terminalOutputPlainText(text.slice(-MAX_SIZE).replaceAll("\u009b", "\x1b["))
    : text;
  // Keep the same inference budget as the output view. Diagnostics from a
  // recognized diff or document are examples, not results of the command.
  const view = outputView(plain, command);
  const blocks = view.kind === "sections" ? view.sections.map(({ view }) => view) : [view];
  return blocks.flatMap((block) =>
    "lines" in block
      ? block.lines.flatMap((line) => (line.diagnostic ? [line.diagnostic] : []))
      : [],
  );
}

export function orderedJsonEntries(value: { [key: string]: JsonValue }): [string, JsonValue][] {
  return [
    ...mainFields
      .filter((key) => Object.hasOwn(value, key))
      .map((key): [string, JsonValue] => [key, value[key]!]),
    ...Object.entries(value).filter(([key]) => !mainFields.includes(key)),
  ];
}

function parseJson(text: string): JsonValue | undefined {
  if (!/^[{[]/u.test(text)) return;
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return;
  }
}

function csvRow(line: string): string[] | null {
  const fields: string[] = [];
  const field = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/uy;
  let offset = 0;
  do {
    field.lastIndex = offset;
    const match = field.exec(line);
    if (!match) return null;
    fields.push(match[1]?.replaceAll('""', '"') ?? match[2] ?? "");
    offset = field.lastIndex;
    if (!match[3]) return fields;
  } while (offset <= line.length && fields.length <= 24);
  return null;
}

function tableRows(lines: string[], csv: boolean): string[][] | null {
  const sqlBorder = (line: string) => /^\+(?:-+\+){2,}$|^[-]+(?:\+[-]+)+$/u.test(line.trim());
  if (lines.length >= 3 && (sqlBorder(lines[0]!) || sqlBorder(lines[1]!))) {
    const rows = lines
      .filter((line) => !sqlBorder(line) && !/^\(\d+ rows?\)$/u.test(line))
      .map((line) =>
        line
          .trim()
          .replace(/^\||\|$/gu, "")
          .split("|")
          .map((cell) => cell.trim()),
      );
    const width = rows[0]?.length ?? 0;
    return width >= 2 && width <= 24 && rows.every((row) => row.length === width) ? rows : null;
  }
  if (lines.length < 2) return null;
  const headerFields = lines[0]!.trim().split(/[ \t]{2,}|\t/u);
  if (
    headerFields.length >= 2 &&
    headerFields.length <= 24 &&
    headerFields.every((field) => /^[A-Z][A-Za-z\d _/-]*$/u.test(field))
  ) {
    const rows = lines.map((line) => line.trim().split(/[ \t]{2,}|\t/u));
    if (rows.every((row) => row.length === headerFields.length)) return rows;
  }
  if (!lines[0]?.includes(",")) return null;
  const header = csvRow(lines[0]);
  if (
    !header ||
    header.length < 2 ||
    (!csv && !header.every((field) => /^[a-z_][\w .-]*$/iu.test(field)))
  )
    return null;
  const rows = lines.slice(1).map(csvRow);
  if (!rows.every((row): row is string[] => row !== null && row.length === header.length))
    return null;
  if (
    !csv &&
    !rows.some((row) => row.some((field) => /^-?\d+(?:\.\d+)?$/u.test(field) || /,/u.test(field)))
  )
    return null;
  return [header, ...rows];
}

type CommandContext = {
  program: string | undefined;
  args: readonly string[];
  filename: string | undefined;
};

function lineOutput(
  kind: LineKind,
  text: string,
  lines: string[],
  context: CommandContext,
  diagnostics: ReturnType<typeof diagnosticRows> | undefined,
): OutputBlock {
  const fixed = context.args.findIndex(
    (arg) => /^-[nHhwo]*F[nHhwo]*$/u.test(arg) || arg === "--fixed-strings",
  );
  const [pattern] = context.args.filter((arg) => !arg.startsWith("-"));
  const candidate =
    fixed >= 0
      ? context.args[fixed + 1]
      : (context.program === "rg" || context.program === "grep") &&
          context.args
            .filter((arg) => arg.startsWith("-"))
            .every((arg) => /^-[nHhwoc]+$/u.test(arg)) &&
          pattern &&
          /^[\p{L}\p{N}_ /-]+$/u.test(pattern)
        ? pattern
        : undefined;
  const term =
    candidate &&
    !candidate.startsWith("-") &&
    !context.args.some((arg) => /^-(?:[a-z]*[iv])|^--(?:invert-match|ignore-case)$/iu.test(arg))
      ? candidate
      : undefined;
  let groupPath: string | undefined;
  const directories: string[] = [];
  const treeRoot =
    kind === "tree" && /^[\w.@/~+-]+$/u.test(lines[0] ?? "") && lines[0] !== "."
      ? lines[0]
      : undefined;
  const items = lines.map((line, index): OutputLine => {
    const row: OutputLine = { text: line };
    if (line.length > 2000) return row;
    if (kind === "diagnostics" || kind === "tests" || kind === "trace" || kind === "shell") {
      const match = diagnostics?.get(index);
      if (match) {
        const { diagnostic, label } = match;
        const { path, line, column, severity } = diagnostic;
        return {
          ...row,
          diagnostic,
          path: `${path}:${line}${column ? `:${column}` : ""}`,
          pathLabel: label,
          role: severity,
        };
      }
    }
    if (kind === "diagnostics") {
      const severity = rustSeverity.exec(line)?.[1]?.toLowerCase();
      if (severity === "error" || severity === "warning") row.role = severity;
    } else if (kind === "logs") {
      const prefix = logLevel.exec(line);
      const level = prefix?.[1] ?? prefix?.[2] ?? logStatus.exec(line)?.[1];
      if (level) {
        row.roleLabel = level;
        row.role =
          level === "SUCCESS"
            ? "success"
            : /^warn/iu.test(level)
              ? "warning"
              : /error|fatal/iu.test(level)
                ? "error"
                : "info";
      }
    } else if (kind === "shell") {
      row.shell = shellPrompt.exec(line)?.[1];
      row.path = shortGitStatus.exec(line)?.[1];
      if (row.path) row.roleLabel = line.slice(0, 2);
      if (row.path) row.role = "info";
    }
    if (kind === "search") {
      row.path = searchPrefix.exec(line)?.[1];
      if (!row.path && groupedSearchPath.test(line) && /^\d+:/u.test(lines[index + 1] ?? "")) {
        row.path = line;
        groupPath = line;
      } else if (!row.path && groupPath && /^\d+:/u.test(line)) {
        row.path = `${groupPath}:${line.split(":", 1)[0]}`;
      }
      if (term && row.path) row.match = term;
    } else if (kind === "trace") {
      const python = /File "([^"]+)", line (\d+)/u.exec(line);
      const java = /\(([^()]+\.java):(\d+)\)/u.exec(line);
      row.path = python
        ? `${python[1]}:${python[2]}`
        : java
          ? `${java[1]}:${java[2]}`
          : traceFileLocation(line);
      if (python) row.pathLabel = python[0].slice('File "'.length);
      if (traceError.test(line)) row.role = "error";
      else if (traceHeader.test(line)) row.role = "heading";
      else if (libraryFrame.test(row.path ?? "") || libraryFrame.test(line)) {
        row.fold = "library";
        if (/\bnode:/u.test(line)) row.path = undefined;
      }
    } else if (kind === "tests") {
      const pytest = pytestError.exec(line);
      if (pytest) {
        row.path = `${pytest[1]}:${pytest[2]}`;
        row.role = "error";
      } else if (pytestSummary.test(line)) row.role = "heading";
      else if (/^\s+●\s+\S/u.test(line)) row.role = "error";
      else if (counts.test(line))
        row.role = failure.test(line) || /\b[1-9]\d* failed\b/u.test(line) ? "error" : "heading";
      else if (failure.test(line)) row.role = "error";
      else if (pass.test(line)) {
        row.fold = "passed";
        row.role = "success";
      }
    } else if (kind === "diff") {
      row.role = /^(?:diff |index |[-+]{3} )/u.test(line)
        ? "heading"
        : line.startsWith("@@")
          ? "info"
          : line.startsWith("+")
            ? "success"
            : line.startsWith("-")
              ? "error"
              : undefined;
    } else if (kind === "git-log") {
      if (/^(?:commit |Author:|Date:|[0-9a-f]{7,64} )/u.test(line)) row.role = "heading";
    } else if (kind === "git-status") {
      row.path =
        /^\s+(?:modified:|deleted:|new file:|renamed:)\s+(.+)$/u.exec(line)?.[1] ??
        shortGitStatus.exec(line)?.[1];
      const status = shortGitStatus.test(line)
        ? line.slice(0, 2)
        : /^\s+(modified:|deleted:|new file:|renamed:)/u.exec(line)?.[1];
      if (status) {
        row.roleLabel = status;
        row.role = "info";
      }
      if (row.path?.includes(" -> ")) row.path = row.path.split(" -> ").at(-1);
      if (!row.path) row.role = "heading";
    } else if (kind === "listing") {
      row.path = fileMode.exec(line)?.[2]?.split(" -> ", 1)[0];
    } else if (kind === "files") {
      row.path = line || undefined;
    } else if (kind === "tree") {
      const branch = /^((?:│ {3}| {4})*)[├└]── (.+)$/u.exec(line);
      if (branch) {
        const depth = branch[1]!.length / 4;
        const name = branch[2]!;
        directories.splice(depth, directories.length, name);
        row.path = (treeRoot ? [treeRoot, ...directories] : directories).join("/");
        row.pathLabel = name;
      }
    } else if (kind === "env") {
      row.role = "info";
    }
    return row;
  });
  if (kind === "trace" || kind === "tests") {
    const priority = (line: OutputLine) =>
      line.fold
        ? 3
        : kind === "tests" && counts.test(line.text)
          ? 1
          : line.role === "error"
            ? 0
            : 2;
    items.sort((a, b) => priority(a) - priority(b));
  }
  return { kind, text, lines: items };
}

function classify(text: string, lines: string[], context: CommandContext): OutputBlock {
  const trimmed = text.trim();
  const nonempty = lines.filter((line) => line.trim());
  const { program, args, filename } = context;
  // The first matching kind owns the whole block.
  const json = parseJson(trimmed);
  if (json !== undefined) return { kind: "json", records: [json] };
  if (nonempty.length >= 2 && nonempty.every((line) => line.trimStart().startsWith("{"))) {
    const records = nonempty.map((line) => parseJson(line.trim()));
    if (records.every((record) => record !== undefined)) return { kind: "jsonl", records };
  }
  let diagnostics: ReturnType<typeof diagnosticRows> | undefined;
  const asLines = (kind: LineKind) =>
    lineOutput(
      kind,
      text,
      lines,
      context,
      kind === "trace" || kind === "tests" || kind === "diagnostics" || kind === "shell"
        ? (diagnostics ??= diagnosticRows(lines))
        : undefined,
    );
  if (
    lines.some((line) => /^(?:diff --(?:git|cc|combined) |@@ -\d)/u.test(line)) &&
    (program === "git" || /^diff --/mu.test(text) || /^--- .+\r?\n\+\+\+ /mu.test(text))
  )
    return asLines("diff");
  if (
    nonempty.some((line) => traceHeader.test(line) || /: Fatal error:/u.test(line)) ||
    (traceError.test(trimmed.split("\n", 1)[0] ?? "") &&
      lines.some((line) => /^\s+at /u.test(line))) ||
    (nonempty.length > 0 &&
      nonempty.every((line) => /^\s+at /u.test(line) && traceFileLocation(line) !== undefined))
  )
    return asLines("trace");
  const groupedSearch =
    (program === "rg" || program === "grep") &&
    nonempty.some(
      (line, index) => groupedSearchPath.test(line) && /^\d+:/u.test(nonempty[index + 1] ?? ""),
    );
  const hasSearchLocations = () =>
    nonempty.some((line) => line.length <= 2000 && searchPrefix.test(line));
  if ((program === "rg" || program === "grep") && (groupedSearch || hasSearchLocations()))
    return asLines("search");
  if (
    nonempty.some(
      (line) =>
        pytestSummary.test(line) ||
        pytestError.test(line) ||
        jestFile.test(line) ||
        /test session starts|^test result: (?:ok|FAILED)\. \d+ passed; \d+ failed|^Test Suites:|^Executed \d+ tests?, with|^Ran \d+ tests? in|^=== RUN\s+Test|^\s*Tests\s+\d+ (?:failed|passed)/u.test(
          line,
        ),
    )
  )
    return asLines("tests");
  if (shellPrompt.test(nonempty[0] ?? "")) return asLines("shell");
  if (/^commit [0-9a-f]{7,64}\b/mu.test(text) || (program === "git" && args[0] === "log"))
    return asLines("git-log");
  if (
    /^On branch .+/mu.test(text) ||
    (nonempty.length > 0 && nonempty.every((line) => shortGitStatus.test(line))) ||
    (program === "git" && args.some((argument) => argument === "status"))
  )
    return asLines("git-status");
  if (
    /^# [\w.-]+\/[\w./-]+$/u.test(nonempty[0] ?? "") &&
    nonempty.slice(1).some((line) => goLocation.test(line))
  )
    return asLines("diagnostics");
  if (
    /\.m(?:d|arkdown)$/iu.test(filename ?? "") ||
    /^(?:#{1,6}\s+\S|(?:`{3,}|~{3,})[\w+-]+\s*$|\|.+\|\n\|[ :|-]+\|)/mu.test(text)
  )
    return { kind: "markdown", text };
  if (nonempty.length > 0 && nonempty.every((line) => logLevel.test(line))) return asLines("logs");
  const language = displayedOutputLanguage(filename, text);
  if (!language && (diagnostics ??= diagnosticRows(lines)).size > 0) return asLines("diagnostics");
  if (nonempty.some((line) => logLevel.test(line))) return asLines("logs");
  const rows = tableRows(nonempty, /\.csv$/iu.test(filename ?? ""));
  if (rows) return { kind: "table", rows };
  if (nonempty.some((line) => fileMode.test(line))) return asLines("listing");
  if (
    /[├└]── /u.test(text) &&
    (program === "tree" || nonempty.filter((line) => /[├└]── /u.test(line)).length >= 2)
  )
    return asLines("tree");
  if (hasSearchLocations()) return asLines("search");
  if (
    nonempty.length > 0 &&
    (program === "find" || (program === "rg" && args.includes("--files"))) &&
    nonempty.every((line) => groupedSearchPath.test(line) || /^\.[\\/]/u.test(line))
  )
    return asLines("files");
  if (/^\s*\[[\w.-]+\]\s*$/mu.test(text) && /^\s*[\w.-]+\s*=\s*\S/mu.test(text))
    return { kind: "toml", text, language: "toml" };
  if (nonempty.length >= 2 && nonempty.every((line) => /^(?:export )?[A-Za-z_]\w*=/u.test(line)))
    return asLines("env");
  if (/^\s*(?:<!doctype html\b|<html[\s>])/iu.test(text))
    return { kind: "html", text, language: "html" };
  if (/^\s*<\?xml\s/u.test(text) || /^<([\w.-]+)(?:\s+[^<>]*)?>[\s\S]*<\/\1>$/u.test(trimmed))
    return { kind: "xml", text, language: "xml" };
  if (
    nonempty.length >= 2 &&
    /^[\w.-]+:\s*$/mu.test(text) &&
    /^ +(?:[\w.-]+:|[-+]\s+)/mu.test(text)
  )
    return { kind: "yaml", text, language: "yaml" };
  if (/\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/u.test(text))
    return { kind: "markdown", text };
  return language ? { kind: "source", text, language } : { kind: "plain", text };
}

export function outputView(text: string, command = ""): OutputView {
  if (/[\x1b\u009b]/u.test(text)) return { kind: "ansi", text };
  if (text.length > MAX_SIZE || command.length > 4096) return { kind: "plain", text };
  const lines = text.split(/\r?\n/u);
  if (lines.length > MAX_LINES) return { kind: "plain", text };
  const [program, ...args] = simpleCommand(command);
  const context = { program, args, filename: displayedFile(program, args) };
  const headings: { title: string; line: number }[] = [];
  if (lines[0]?.startsWith("--- ") && !lines[1]?.startsWith("+++ ")) {
    let fence: string | undefined;
    for (const [index, line] of lines.entries()) {
      const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
      const marker = delimiter?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence) && !delimiter?.[2]?.trim()) fence = undefined;
      } else if (!fence) {
        const title = /^--- ([\p{L}\d][^\t]{0,70})$/u.exec(line)?.[1];
        if (title && !title.startsWith("a/")) headings.push({ title, line: index });
      }
    }
  }
  if (headings.length > 0 && headings.length <= 12 && headings[0]?.line === 0) {
    const sections = headings.map((heading, index) => {
      const content = lines
        .slice(heading.line + 1, headings[index + 1]?.line)
        .join("\n")
        .trimEnd();
      return {
        title: heading.title,
        view: classify(content, content.split(/\r?\n/u), {
          ...context,
          filename: undefined,
        }),
      };
    });
    if (sections.every((section) => ("text" in section.view ? section.view.text.length > 0 : true)))
      return { kind: "sections", sections };
  }
  return classify(text, lines, context);
}

export function outputLineLink(line: OutputLine) {
  if (!line.path) return;
  const label = line.pathLabel ?? line.path;
  const index = line.text.indexOf(label);
  const start = Math.max(index, 0);
  const end =
    index >= 0
      ? start + label.length
      : /^\d+:/u.test(line.text)
        ? line.text.indexOf(":")
        : line.text.length;
  return {
    start,
    end,
    path: line.path,
    href: outputFileHref(line.path),
  };
}

export function outputFileHref(path: string): string {
  return /^(?:[./~\\]|[A-Za-z]:|file:\/\/\/)/iu.test(path) ? path : `./${path}`;
}

const knownFileExtension = String.raw`\.(?:[cm]?[jt]sx?|rs|py|go|java|swift|txt|md|jsonl?|ya?ml|toml|html?|css|xml|sql|csv|log)`;
const bareFile = new RegExp(String.raw`^[^:/\\]+${knownFileExtension}(?::\d+(?::\d+)?)?$`, "iu");
const lineLocation = /:\d+(?::\d+)?$/u;

export function outputFilePathKind(path: string): "direct" | "verify" | null {
  if (/^(?:[\\/]|[a-z]:[\\/]|file:\/\/\/)/iu.test(path)) return "direct";
  if (bareFile.test(path)) return lineLocation.test(path) ? "direct" : "verify";
  if (/^[a-z][a-z\d+.-]*:/iu.test(path) || /^\d+(?:\/\d+)+$/u.test(path)) return null;
  return /[\\/]/u.test(path) ? "direct" : null;
}

const plainToken = new RegExp(
  [
    String.raw`node:[^\s<>"'()]+|https?://[^\s<>"'()[\]]+|[a-z][a-z\d+.-]*://[^\s<>"'()]+`,
    String.raw`(?:(?:[a-z]:[\\/]|[\\/])(?:[\w@~.+-]{1,120}[\\/]){0,16}|(?:[\w@~.+-]{1,120}[\\/]){1,16})[\w@.+-]{1,120}(?::\d+(?::\d+)?)?`,
    String.raw`(?<![\w.-])[\w.-]+${knownFileExtension}(?![\w-]|\.[\w-])(?::\d+(?::\d+)?)?`,
    String.raw`#\d+\b|\b\d{4}-\d{2}-\d{2}\b|\b\d+(?:\.\d+)?\s?(?:GiB|MiB|KiB|GB|MB|KB|ms|µs|ns|s|%)\b|\b(?:errors?|failed|fatal|warnings?|passed|success|[a-f0-9]{7,40})\b`,
  ].join("|"),
  "giu",
);

function traceFileLocation(line: string): string | undefined {
  for (const { start, end, role } of outputTextMarks(line)) {
    if (role !== "path") continue;
    const location = line.slice(start, end);
    if (lineLocation.test(location)) return location;
  }
}

export function outputTextMarks(text: string) {
  const matches = [];
  for (const match of text.matchAll(plainToken)) {
    if (/^node:|^(?!https?:|file:\/\/\/)[a-z][a-z\d+.-]*:\/\//iu.test(match[0])) continue;
    matches.push(match);
    if (matches.length === 120) break;
  }
  return matches.map((match) => {
    const token = match[0].replace(/[,.;]+$/u, "");
    const role = /^https?:\/\//iu.test(token)
      ? "url"
      : outputFilePathKind(token) !== null
        ? "path"
        : /^(?:errors?|failed|fatal)$/iu.test(token)
          ? "error"
          : /^warnings?$/iu.test(token)
            ? "warning"
            : /^(?:passed|success)$/iu.test(token)
              ? "success"
              : "info";
    return { start: match.index, end: match.index + token.length, role };
  });
}

export function jsonRecordPreview(value: JsonValue): string {
  if (value === null || typeof value !== "object") return String(value);
  if (Array.isArray(value)) return `[ ${value.length} ]`;
  return orderedJsonEntries(value)
    .slice(0, 5)
    .map(
      ([key, field]) =>
        `${key}: ${field !== null && typeof field === "object" ? "…" : String(field).replace(/\s+/gu, " ").slice(0, 90)}`,
    )
    .join("  ");
}

interface OutputTextSection {
  readonly title?: string;
  readonly markdown?: string;
  readonly lines: OutputLine[];
  readonly folds: { label: string; lines: OutputLine[] }[];
}

function jsonTextLines(value: JsonValue, record: boolean): OutputLine[] {
  const lines: OutputLine[] = [];
  const visit = (field: JsonValue, depth: number, key: string) => {
    if (lines.length >= MAX_LINES) return;
    const prefix = "  ".repeat(depth) + key;
    if (field === null || typeof field !== "object") {
      lines.push({
        text:
          prefix +
          (record && depth === 0
            ? String(field)
            : typeof field === "string"
              ? `"${field}"`
              : String(field)),
      });
      return;
    }
    const array = Array.isArray(field);
    const entries = array
      ? field.slice(0, 100).map((child) => ["", child] as const)
      : orderedJsonEntries(field);
    if (depth >= 4 || lines.length > MAX_LINES - 4) {
      lines.push({ text: prefix + jsonRecordPreview(field), role: "info" });
      return;
    }
    const unwrap = record && depth === 0 && !array;
    if (!unwrap) lines.push({ text: prefix + (array ? "[" : "{"), role: "info" });
    for (const [name, child] of entries.slice(0, 100))
      visit(child, unwrap ? depth : depth + 1, name ? `${name}: ` : "");
    if (!unwrap) lines.push({ text: "  ".repeat(depth) + (array ? "]" : "}"), role: "info" });
  };
  visit(value, 0, "");
  return lines;
}

export function outputTextSections(view: OutputView): OutputTextSection[] {
  const asSection = (block: OutputBlock): OutputTextSection => {
    if (block.kind === "markdown") return { markdown: block.text, lines: [], folds: [] };
    if (block.kind === "jsonl")
      return {
        lines: [],
        folds: block.records.map((record) => ({
          label: jsonRecordPreview(record),
          lines: jsonTextLines(record, true),
        })),
      };
    if (block.kind === "json")
      return { lines: jsonTextLines(block.records[0] ?? null, false), folds: [] };
    if (block.kind === "table")
      return {
        lines: block.rows.map((row, index) => ({
          text: row.join("  │  "),
          ...(index === 0 ? { role: "heading" } : {}),
        })),
        folds: [],
      };
    if ("lines" in block)
      return {
        lines: block.lines.filter((line) => !line.fold),
        folds: (["passed", "library"] as const).flatMap((label) => {
          const lines = block.lines.filter((line) => line.fold === label);
          return lines.length ? [{ label, lines }] : [];
        }),
      };
    return { lines: "text" in block ? [{ text: block.text }] : [], folds: [] };
  };
  return view.kind === "sections"
    ? view.sections.map(({ title, view }) => ({ title, ...asSection(view) }))
    : [asSection(view)];
}
