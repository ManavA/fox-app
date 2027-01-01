import type { Language } from "./tokens.ts";

/** A named piece of a source file. Lines start at one and include both ends. */
export interface Declaration {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly indent: number;
  readonly exported: boolean;
  /** Text can move without a change in what runs: a function or a type, not a computed value. */
  readonly inert: boolean;
}

const NAME = String.raw`([\p{L}_$][\p{L}\p{N}_$]*)`;
const JS_MODIFIERS = String.raw`(?:(?:export|default|declare|abstract|async|public|private|protected|static|readonly|override|get|set)\s+)*`;
const PATTERNS: Readonly<
  Record<"js" | "rust" | "python" | "c-like", ReadonlyArray<readonly [RegExp, inert: boolean]>>
> = {
  js: [
    [
      new RegExp(
        `^${JS_MODIFIERS}(?:function\\s*\\*?|interface|type|(?:const\\s+)?enum|namespace)\\s+${NAME}`,
        "u",
      ),
      true,
    ],
    [new RegExp(`^${JS_MODIFIERS}class\\s+${NAME}`, "u"), true],
    [
      new RegExp(
        `^${JS_MODIFIERS}(?:const|let|var)\\s+${NAME}(?:\\s*:[^=]+)?\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^()]*\\)\\s*(?::[^=]+)?=>|[\\p{L}_$][\\p{L}\\p{N}_$]*\\s*=>|\\($|<)`,
        "u",
      ),
      true,
    ],
    [new RegExp(`^${JS_MODIFIERS}(?:const|let|var)\\s+${NAME}`, "u"), false],
    [new RegExp(`^${JS_MODIFIERS}#?${NAME}\\s*(?:<[^>]*>)?\\([^;]*(?:\\{|,|\\()$`, "u"), false],
    [
      new RegExp(
        `^${JS_MODIFIERS}#?${NAME}\\s*[:=]\\s*(?:async\\s*)?(?:function\\b|\\(.*=>|Effect\\.fn)`,
        "u",
      ),
      false,
    ],
  ],
  rust: [
    [
      new RegExp(
        String.raw`^(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?(?:fn|struct|enum|trait|type|union|mod)\s+${NAME}`,
        "u",
      ),
      true,
    ],
    [new RegExp(String.raw`^macro_rules!\s+${NAME}`, "u"), false],
    [
      new RegExp(
        String.raw`^(?:unsafe\s+)?impl\b(?:<[^{]*?>)?\s+(?:.*\bfor\s+)?&?(?:mut\s+)?(?:[\w]+::)*${NAME}`,
        "u",
      ),
      true,
    ],
    [
      new RegExp(String.raw`^(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+(?:mut\s+)?${NAME}`, "u"),
      false,
    ],
  ],
  python: [
    [new RegExp(String.raw`^(?:async\s+)?def\s+${NAME}`, "u"), true],
    [new RegExp(String.raw`^class\s+${NAME}`, "u"), false],
    [new RegExp(String.raw`^${NAME}\s*(?::[^=]+)?=(?!=)`, "u"), false],
  ],
  "c-like": [
    [
      new RegExp(
        String.raw`^(?:(?:public|private|protected|internal|open|final|static|override|abstract|sealed|suspend|inline|data|export|fileprivate|mutating|nonisolated|partial|@\w+(?:\([^)]*\))?)\s+)*(?:func|fun|class|struct|enum|interface|protocol|extension|actor|trait|object|record|namespace|type|typealias)\s+(?:\([^)]*\)\s*)?${NAME}`,
        "u",
      ),
      true,
    ],
    [
      new RegExp(String.raw`^(?:[\w:<>,*&\[\]?]+\s+)+[*&]?(?:\w+::)?${NAME}\s*\([^;]*$`, "u"),
      false,
    ],
    [
      new RegExp(
        String.raw`^(?:(?:public|private|protected|internal|static|final|fileprivate|open)\s+)*(?:const|let|var|val)\s+${NAME}`,
        "u",
      ),
      false,
    ],
  ],
};
const NOT_A_NAME = new Set(
  "if else for while switch catch return await yield do try with function new throw typeof case super match loop".split(
    " ",
  ),
);

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Finds declarations by their first line and indentation. A guess for display and matching, not a parse. */
export function declarations(
  lines: ReadonlyArray<string>,
  language: Language,
): ReadonlyArray<Declaration> {
  if (language === "json" || language === "other") return [];
  const patterns = PATTERNS[language === "jsx" ? "js" : language];
  const found: Array<Declaration> = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.length > 400) continue;
    const text = line.trim();
    if (text === "" || /^[/*#})\]]/.test(text)) continue;
    const indent = indentOf(line);
    for (const [pattern, inert] of patterns) {
      const name = pattern.exec(text)?.[1];
      if (name === undefined || NOT_A_NAME.has(name)) continue;
      const valueInBody =
        indent > 0 &&
        !inert &&
        /^(?:(?:export|declare)\s+)*(?:const|let|var|val|static)\s/.test(text);
      if (valueInBody || (language === "python" && indent > 0 && pattern === patterns[2]![0])) {
        // Named services in this position are functions all the same.
        if (!/=\s*(?:async\b|Effect\.fn|function\b)/.test(text)) break;
      }
      const end = declarationEnd(lines, index, indent);
      // `= (` opens the parameters of a function or a computed value; only the first is inert.
      const opensGroup = /=\s*(?:async\s*)?\($/.test(text);
      found.push({
        name,
        start: index + 1,
        end,
        indent,
        exported:
          language === "python"
            ? !name.startsWith("_")
            : /^(?:export|pub|public|open)\b/.test(text) ||
              (language === "c-like" && !/^(?:private|fileprivate|static)\b/.test(text)),
        inert:
          inert &&
          (!opensGroup ||
            lines
              .slice(index + 1, end)
              .some((row) => indentOf(row) === indent && /^\s*\).*=>/.test(row))),
      });
      break;
    }
  }
  return found;
}

function declarationEnd(lines: ReadonlyArray<string>, from: number, indent: number): number {
  if (/;\s*$/.test(lines[from]!)) return from + 1;
  let last = from;
  for (let index = from + 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.trim() === "") continue;
    if (indentOf(line) > indent) {
      last = index;
      continue;
    }
    if (indentOf(line) < indent || !/^\s*(?:[)\]}>]|where\b|\|)/.test(line)) return last + 1;
    last = index;
    if (!/[{([,]\s*$|=>\s*$|=\s*$/.test(line)) return index + 1;
  }
  return last + 1;
}

/** The innermost declaration around a line. */
export function enclosing(
  found: ReadonlyArray<Declaration>,
  line: number,
): Declaration | undefined {
  let best: Declaration | undefined;
  for (const candidate of found) {
    if (candidate.start > line) break;
    if (candidate.end >= line && (best === undefined || candidate.indent >= best.indent)) {
      best = candidate;
    }
  }
  return best;
}
