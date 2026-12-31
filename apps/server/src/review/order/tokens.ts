export interface Token {
  readonly text: string;
  readonly kind: "id" | "number" | "string" | "comment" | "regex" | "punct";
  /** Zero-based line of its first character. */
  readonly line: number;
  readonly endLine: number;
}

export type Language = "js" | "jsx" | "json" | "rust" | "python" | "c-like" | "other";

const LANGUAGES: Readonly<Record<string, Language>> = {
  ts: "js",
  mts: "js",
  cts: "js",
  js: "js",
  mjs: "js",
  cjs: "js",
  tsx: "jsx",
  jsx: "jsx",
  json: "json",
  rs: "rust",
  py: "python",
  go: "c-like",
  java: "c-like",
  kt: "c-like",
  swift: "c-like",
  c: "c-like",
  h: "c-like",
  cc: "c-like",
  cpp: "c-like",
  hpp: "c-like",
  cs: "c-like",
  m: "c-like",
  mm: "c-like",
  php: "c-like",
  scala: "c-like",
  dart: "c-like",
};

export const languageOf = (path: string): Language =>
  LANGUAGES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "other";

const PUNCTUATION = [
  ">>>=",
  "...",
  "===",
  "!==",
  "**=",
  "<<=",
  ">>=",
  "&&=",
  "||=",
  "??=",
  "..=",
  "=>",
  "->",
  "::",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "**",
  "..",
];
const IDENTIFIER = /[\p{L}\p{N}_$]+/uy;
const NUMBER = /(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)\w*/iy;
const BEFORE_REGEX = /^(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield)$/;

/**
 * The tokens of a source file, or null when the text does not read as this language. A null never
 * proves anything, so callers fall back to calling a change a real one.
 */
export const tokenize = (text: string, language: Language) => scan(text, language, false);

/** For a few lines out of a file: what does not close runs to the end of its line. */
export const tokenizeLines = (text: string, language: Language): ReadonlyArray<Token> =>
  scan(text, language, true) ?? [];

function scan(text: string, language: Language, loose: boolean): ReadonlyArray<Token> | null {
  const tokens: Array<Token> = [];
  const js = language === "js" || language === "jsx";
  let at = 0;
  let line = 0;
  const push = (kind: Token["kind"], end: number) => {
    const body = text.slice(at, end);
    const start = line;
    for (let index = body.indexOf("\n"); index >= 0; index = body.indexOf("\n", index + 1)) line++;
    tokens.push({ text: body, kind, line: start, endLine: line });
    at = end;
  };
  const cut = () => {
    if (!loose) return false;
    const end = text.indexOf("\n", at + 1);
    push("string", end < 0 ? text.length : end);
    return true;
  };
  while (at < text.length) {
    const char = text[at]!;
    if (char === "\n") {
      line++;
      at++;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r" || char === "\ufeff") {
      at++;
      continue;
    }
    const pair = text.slice(at, at + 2);
    if (language === "python" ? char === "#" : pair === "//" && language !== "json") {
      const end = text.indexOf("\n", at);
      push("comment", end < 0 ? text.length : end);
      continue;
    }
    if (pair === "/*" && language !== "python") {
      let end = text.indexOf("*/", at + 2);
      if (language === "rust" && end >= 0 && text.slice(at + 2, end).includes("/*")) return null;
      if (end < 0) {
        if (cut()) continue;
        return null;
      }
      end += 2;
      push("comment", end);
      continue;
    }
    if (language === "python" && (text.startsWith('"""', at) || text.startsWith("'''", at))) {
      const end = text.indexOf(text.slice(at, at + 3), at + 3);
      if (end < 0) {
        if (cut()) continue;
        return null;
      }
      push("string", end + 3);
      continue;
    }
    if (language === "rust" && /^b?r#*"/.test(text.slice(at, at + 12))) {
      const opening = /^b?r(#*)"/.exec(text.slice(at, at + 12))!;
      const end = text.indexOf(`"${opening[1]!}`, at + opening[0].length);
      if (end < 0) {
        if (cut()) continue;
        return null;
      }
      push("string", end + 1 + opening[1]!.length);
      continue;
    }
    if (js && char === "`") {
      const end = templateEnd(text, at);
      if (end < 0) {
        if (cut()) continue;
        return null;
      }
      push("string", end);
      continue;
    }
    if (char === '"' || char === "'") {
      if (
        char === "'" &&
        language === "rust" &&
        !/^'(?:\\.[^']*|[^\\])'/u.test(text.slice(at, at + 14))
      ) {
        push("punct", at + 1);
        continue;
      }
      const multiline = language === "rust" && char === '"';
      let end = at + 1;
      while (end < text.length && text[end] !== char && (multiline || text[end] !== "\n")) {
        end += text[end] === "\\" ? 2 : 1;
      }
      if (text[end] !== char) {
        if (cut()) continue;
        return null;
      }
      push("string", end + 1);
      continue;
    }
    if (js && char === "/") {
      const previous = tokens.findLast((token) => token.kind !== "comment");
      const regex =
        previous === undefined ||
        (previous.kind === "punct" && !/^[)\]}]$/.test(previous.text)) ||
        (previous.kind === "id" && BEFORE_REGEX.test(previous.text));
      if (regex && !(language === "jsx" && (previous?.text === "<" || text[at + 1] === ">"))) {
        const end = regexEnd(text, at);
        if (end < 0 && !loose) return null;
        if (end >= 0) {
          push("regex", end);
          continue;
        }
      }
    }
    if (/\d/.test(char)) {
      NUMBER.lastIndex = at;
      push("number", at + (NUMBER.exec(text)?.[0].length ?? 1));
      continue;
    }
    IDENTIFIER.lastIndex = at;
    const word = IDENTIFIER.exec(text);
    if (word) {
      push("id", at + word[0].length);
      continue;
    }
    const sign = PUNCTUATION.find((candidate) => text.startsWith(candidate, at));
    push("punct", at + (sign?.length ?? (text.codePointAt(at)! > 0xffff ? 2 : 1)));
  }
  return tokens;
}

function templateEnd(text: string, start: number): number {
  let at = start + 1;
  while (at < text.length) {
    if (text[at] === "\\") at += 2;
    else if (text[at] === "`") return at + 1;
    else if (text.startsWith("${", at)) {
      let depth = 1;
      at += 2;
      while (at < text.length && depth > 0) {
        const char = text[at]!;
        if (char === "`") {
          const end = templateEnd(text, at);
          if (end < 0) return -1;
          at = end;
          continue;
        }
        if (char === '"' || char === "'") {
          let end = at + 1;
          while (end < text.length && text[end] !== char && text[end] !== "\n") {
            end += text[end] === "\\" ? 2 : 1;
          }
          at = end + 1;
          continue;
        }
        if (char === "{") depth++;
        else if (char === "}") depth--;
        at++;
      }
    } else at++;
  }
  return -1;
}

function regexEnd(text: string, start: number): number {
  let inClass = false;
  for (let at = start + 1; at < text.length && text[at] !== "\n"; at++) {
    const char = text[at];
    if (char === "\\") at++;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      let end = at + 1;
      while (/[a-z]/.test(text[end] ?? "")) end++;
      return end;
    }
  }
  return -1;
}
