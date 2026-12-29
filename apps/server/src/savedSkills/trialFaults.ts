/** One small, realistic mistake in one line or one guard. */
export interface Fault {
  readonly kind:
    | "comparison"
    | "off-by-one"
    | "logic"
    | "default"
    | "removed-guard"
    | "swapped-arguments"
    | "missing-await"
    | "removed-branch";
  readonly line: number;
  readonly text: string;
}

/** Kinds that keep the type of the expression, so no type check finds them. */
export const keepsTypes = ({ kind }: Fault) =>
  kind === "comparison" || kind === "off-by-one" || kind === "logic" || kind === "default";

type Language = "js" | "py" | "rs" | "go" | "swift";
const languageOf = (file: string): Language | undefined => {
  const extension = file.slice(file.lastIndexOf(".") + 1);
  if (/^[cm]?[jt]sx?$/u.test(extension)) return "js";
  return extension === "py" || extension === "rs" || extension === "go" || extension === "swift"
    ? extension
    : undefined;
};

const swaps: ReadonlyArray<readonly [Fault["kind"], RegExp, string]> = [
  ["comparison", / === /u, " !== "],
  ["comparison", / !== /u, " === "],
  ["comparison", / == /u, " != "],
  ["comparison", / != /u, " == "],
  ["comparison", / <= /u, " < "],
  ["comparison", / >= /u, " > "],
  ["comparison", / < /u, " <= "],
  ["comparison", / > /u, " >= "],
  ["off-by-one", / \+ 1(?![\w.])/u, ""],
  ["off-by-one", / - 1(?![\w.])/u, ""],
  ["logic", / && /u, " || "],
  ["logic", / \|\| /u, " && "],
  ["default", /(\?\? |\|\| |unwrap_or\(|default=)0(?![\w.])/u, "$11"],
  ["default", /(\?\? |\|\| |unwrap_or\(|default=|return |: | = )true(?!\w)/u, "$1false"],
  ["default", /(\?\? |\|\| |unwrap_or\(|default=|return |: | = )false(?!\w)/u, "$1true"],
];
const pythonSwaps: typeof swaps = [
  ["logic", / and /u, " or "],
  ["logic", / or /u, " and "],
  ["logic", /\bif not /u, "if "],
  ["default", /(default=|return |=\s?)True(?!\w)/u, "$1False"],
  ["default", /(default=|return |=\s?)False(?!\w)/u, "$1True"],
];

/** Blanks out the text in quotes, so that a rule never changes a message. The length stays. */
const withoutText = (line: string) =>
  line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/gu, (text) =>
    "\0".repeat(text.length),
  );

const skipped =
  /^\s*(?:\/\/|\/\*|\*|#|import\b|from\b|use\b|package\b|export (?:\*|\{|type)|type\b|interface\b)|\b(?:console|log|logger|tracing|print|println|eprintln|assert\w*|panic|debug_assert\w*)\b[.!(]/u;
const leaves = /^\s*(?:return\b[^{]*|continue|break);?\s*$/u;

/** The lines of a whole `if` or `elif` branch that can go without breaking the code around it. */
function branchLength(lines: readonly string[], index: number, end: number, language: Language) {
  const line = lines[index]!;
  const indent = /^\s*/u.exec(line)![0];
  const starts = language === "py" ? /^\s*(?:el)?if\b.*:\s*$/u : /^\s*if\b.*\{\s*$/u;
  if (!starts.test(line)) return 0;
  let last = index + 1;
  while (
    last < end &&
    (!lines[last]!.trim() ||
      lines[last]!.startsWith(`${indent} `) ||
      lines[last]!.startsWith(`${indent}\t`))
  ) {
    last++;
  }
  const next = lines[last] ?? "";
  if (language === "py") {
    while (!lines[last - 1]!.trim()) last--;
    if (!/^\s*elif\b/u.test(line) && /^\s*(?:elif|else)\b/u.test(next)) return 0;
  } else {
    if (next !== `${indent}}`) return 0;
    last++;
  }
  const length = last - index;
  return length >= 4 && length <= 40 ? length : 0;
}

/** Every fault this file can take, in reading order. `until` is where its own tests begin. */
export function possibleFaults(file: string, source: string, until?: number): readonly Fault[] {
  const language = languageOf(file);
  if (!language) return [];
  const lines = source.split("\n");
  const end = Math.min(until ?? lines.length, lines.length);
  const found: Fault[] = [];
  const add = (kind: Fault["kind"], line: number, replaced: readonly string[], count = 1) =>
    found.push({
      kind,
      line: line + 1,
      text: [...lines.slice(0, line), ...replaced, ...lines.slice(line + count)].join("\n"),
    });
  for (let index = 0; index < end; index++) {
    const line = lines[index]!;
    const masked = withoutText(line);
    if (!masked.trim() || skipped.test(masked)) continue;
    for (const [kind, pattern, replacement] of language === "py"
      ? [...swaps, ...pythonSwaps]
      : swaps) {
      const match = pattern.exec(masked);
      if (!match) continue;
      const changed = match[0].replace(pattern, replacement);
      add(kind, index, [
        line.slice(0, match.index) + changed + line.slice(match.index + match[0].length),
      ]);
    }
    const call = /(?<![\w.])([a-zA-Z_][\w.]*)\((\w+), (\w+)\)/u.exec(masked);
    if (
      call &&
      call[2] !== call[3] &&
      !/\b(?:function|fn|def|func|class|new)\b|=>|\)\s*:?.*\{\s*$/u.test(masked) &&
      ![call[2], call[3]].some((name) => /^\d/u.test(name!))
    ) {
      add("swapped-arguments", index, [
        line.slice(0, call.index) +
          `${call[1]}(${call[3]}, ${call[2]})` +
          line.slice(call.index + call[0].length),
      ]);
    }
    if ((language === "js" || language === "py") && /^\s*await \w/u.test(masked)) {
      add("missing-await", index, [line.replace("await ", "")]);
    }
    const branch = branchLength(lines, index, end, language);
    if (branch > 0) add("removed-branch", index, [], branch);
    if (language === "py") {
      if (/^\s*if .*:\s*$/u.test(masked) && leaves.test(lines[index + 1] ?? "")) {
        const after = lines[index + 2] ?? "";
        if (!/^\s*(?:elif|else)\b/u.test(after)) add("removed-guard", index, [], 2);
      }
    } else if (/^\s*if\b.*\)?\s*(?:return\b[^{}]*|continue|break);\s*$/u.test(masked)) {
      add("removed-guard", index, []);
    } else if (
      /^\s*(?:if|guard)\b.*\{\s*$/u.test(masked) &&
      leaves.test(lines[index + 1] ?? "") &&
      /^\s*\}\s*$/u.test(lines[index + 2] ?? "")
    ) {
      add("removed-guard", index, [], 3);
    } else if (/^\s*if\b[^{]*\{\s*(?:return\b[^{}]*|continue|break);?\s*\}\s*$/u.test(masked)) {
      add("removed-guard", index, []);
    }
  }
  return found;
}

/** One file with several of its faults, which must not touch the same lines. */
export function withFaults(source: string, faults: readonly Fault[]) {
  const lines = source.split("\n");
  for (const { text, line } of faults.toSorted((a, b) => b.line - a.line)) {
    const changed = text.split("\n");
    const begin = line - 1;
    const original = source.split("\n");
    let same = 0;
    while (
      same < Math.min(changed.length, original.length) - begin &&
      changed.at(-1 - same) === original.at(-1 - same)
    ) {
      same++;
    }
    lines.splice(
      begin,
      original.length - same - begin,
      ...changed.slice(begin, changed.length - same),
    );
  }
  return lines.join("\n");
}
