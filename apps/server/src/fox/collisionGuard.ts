import { structuredPatch } from "diff";

export interface CodeSymbol {
  readonly path: string;
  readonly symbol: string;
}

export interface ChangedCode {
  readonly path: string;
  readonly symbol?: string | undefined;
  /** Coordinates in the shared Git base. An insertion uses its preceding line. */
  readonly baseFile?: string;
  /** The file those coordinates count in; two copies may have begun with different ones. */
  readonly baseText?: string;
  readonly range?: { readonly start: number; readonly end: number };
  readonly baseLines?: { readonly start: number; readonly end: number };
  readonly before: string;
  readonly after: string;
  readonly preview?: { readonly before: string; readonly after: string };
  readonly breaksCallers?: boolean;
  readonly calls?: ReadonlyArray<CodeSymbol>;
}

export interface CodeClash {
  readonly kind: "both" | "caller";
  readonly left: ChangedCode;
  readonly right: ChangedCode;
  readonly target: ChangedCode;
}

export function codeTokens(text: string): ReadonlyArray<string> {
  return (
    text.match(
      /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[\p{L}\p{N}_$]+|[+][+]|--|\S/gu,
    ) ?? []
  );
}

const javascriptToken =
  /\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|[\p{L}\p{N}_$]+|[+][+]|--|=>|\S/gu;
const lineTerminator = /[\r\n\u2028\u2029]/u;
const restrictedBeforeBreak = new Set(["return", "throw", "break", "continue", "yield", "async"]);
const continuesAfter = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ".",
  ":",
  "?",
  "=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  "^",
  "!",
  "~",
  "<",
  ">",
  "=>",
]);
const continuesBefore = new Set([
  ")",
  "]",
  "}",
  ",",
  ";",
  ".",
  ":",
  "?",
  "+",
  "-",
  "*",
  "%",
  "&",
  "|",
  "^",
]);

function keepLineTerminator(previous: string, next: string): boolean {
  if (next === "}" || next === ";") return false;
  if (restrictedBeforeBreak.has(previous) || next === "=>" || next === "++" || next === "--") {
    return true;
  }
  return !continuesAfter.has(previous) && !continuesBefore.has(next);
}

export function normalizedCode(path: string, text: string): string {
  if (!/\.[cm]?[jt]sx?$/u.test(path)) return JSON.stringify(codeTokens(text));
  const tokens = [...text.matchAll(javascriptToken)];
  const normalized: string[] = [];
  let previous: { token: string; end: number } | undefined;
  for (const [index, match] of tokens.entries()) {
    const token = match[0];
    if (token.startsWith("//") || token.startsWith("/*")) {
      normalized.push(...codeTokens(token));
      continue;
    }
    if (
      previous &&
      keepLineTerminator(previous.token, token) &&
      lineTerminator.test(text.slice(previous.end, match.index))
    ) {
      normalized.push("\n");
    }
    previous = { token, end: match.index + token.length };
    const next = tokens[index + 1]?.[0];
    if (token === ";" && (next === undefined || next === "}")) continue;
    if (
      token === "," &&
      [")", "]", "}"].includes(next ?? "") &&
      ![",", "["].includes(tokens[index - 1]?.[0] ?? "")
    )
      continue;
    normalized.push(
      /^["'][^"'\\\n]*["']$/u.test(token) ? JSON.stringify(token.slice(1, -1)) : token,
    );
  }
  return JSON.stringify(normalized);
}

export function clashIdentity(clash: CodeClash, leftRoot: string, rightRoot: string): string {
  const identity = (root: string, edit: ChangedCode) => [
    root,
    edit.path,
    edit.symbol ?? edit.range,
    normalizedCode(edit.path, edit.before),
    normalizedCode(edit.path, edit.after),
  ];
  const sides = [clash.kind, identity(leftRoot, clash.left), identity(rightRoot, clash.right)];
  return JSON.stringify(
    clash.kind === "caller" ? [...sides, clash.target === clash.left ? "left" : "right"] : sides,
  );
}

type LineRange = NonNullable<ChangedCode["range"]>;
type MoveLines = (left: ChangedCode, right: ChangedCode, range: LineRange) => LineRange | undefined;

/** Finds lines of one copy's first file in the first file of another copy. */
function makeMoveLines(): MoveLines {
  const patches = new Map<string, ReturnType<typeof structuredPatch>["hunks"]>();
  return (left, right, range) => {
    if (left.baseFile === right.baseFile) return range;
    if (left.baseText === undefined || right.baseText === undefined) return undefined;
    const key = `${left.path}\0${left.baseFile}\0${right.baseFile}`;
    let hunks = patches.get(key);
    if (hunks === undefined) {
      hunks =
        structuredPatch("", "", left.baseText, right.baseText, undefined, undefined, {
          context: 0,
          timeout: 20,
        })?.hunks ?? [];
      patches.set(key, hunks);
    }
    const move = (line: number, end: boolean) => {
      let shift = 0;
      for (const { oldStart, oldLines, newStart, newLines } of hunks) {
        const first = oldLines === 0 ? oldStart + 1 : oldStart;
        if (line < first) break;
        if (line >= first + oldLines) {
          shift += newLines - oldLines;
          continue;
        }
        if (oldLines === newLines) return newStart + line - first;
        return end ? newStart + Math.max(0, newLines - 1) : newStart;
      }
      return line + shift;
    };
    return { start: move(range.start, false), end: move(range.end, true) };
  };
}

function overlaps(left: ChangedCode, right: ChangedCode, moveLines: MoveLines): boolean {
  if (left.path !== right.path) return false;
  if (left.symbol !== undefined && right.symbol !== undefined) return left.symbol === right.symbol;
  if (left.range === undefined || right.range === undefined) return false;
  const range = moveLines(left, right, left.range);
  return range !== undefined && range.start <= right.range.end && right.range.start <= range.end;
}

function calls(caller: ChangedCode, callee: ChangedCode): boolean {
  return (
    callee.breaksCallers === true &&
    caller.calls?.some(({ path, symbol }) => path === callee.path && symbol === callee.symbol) ===
      true
  );
}

export function findClashes(
  left: ReadonlyArray<ChangedCode>,
  right: ReadonlyArray<ChangedCode>,
): ReadonlyArray<CodeClash> {
  const changes = (entries: ReadonlyArray<ChangedCode>) =>
    entries.flatMap((entry) => {
      const before = normalizedCode(entry.path, entry.before);
      const after = normalizedCode(entry.path, entry.after);
      return before === after ? [] : [{ entry, before, after }];
    });
  const clashes: CodeClash[] = [];
  const moveLines = makeMoveLines();
  const rightChanges = changes(right).map((change, index) => ({ ...change, index }));
  const byPath = Map.groupBy(rightChanges, ({ entry }) => entry.path);
  const symbolKey = (path: string, symbol: string) => path + "\0" + symbol;
  const callees = Map.groupBy(
    rightChanges.filter(({ entry }) => entry.breaksCallers === true && entry.symbol !== undefined),
    ({ entry }) => symbolKey(entry.path, entry.symbol!),
  );
  const callers = new Map<string, (typeof rightChanges)[number][]>();
  for (const change of rightChanges) {
    for (const call of change.entry.calls ?? []) {
      const key = symbolKey(call.path, call.symbol);
      const list = callers.get(key);
      if (list) list.push(change);
      else callers.set(key, [change]);
    }
  }
  for (const a of changes(left)) {
    const candidates = new Set(byPath.get(a.entry.path));
    for (const call of a.entry.calls ?? []) {
      for (const callee of callees.get(symbolKey(call.path, call.symbol)) ?? [])
        candidates.add(callee);
    }
    if (a.entry.breaksCallers === true && a.entry.symbol !== undefined) {
      for (const caller of callers.get(symbolKey(a.entry.path, a.entry.symbol)) ?? [])
        candidates.add(caller);
    }
    for (const b of [...candidates].sort((left, right) => left.index - right.index)) {
      if (overlaps(a.entry, b.entry, moveLines)) {
        if (a.before !== b.before || a.after !== b.after) {
          clashes.push({ kind: "both", left: a.entry, right: b.entry, target: a.entry });
        }
        continue;
      }
      if (calls(b.entry, a.entry)) {
        clashes.push({ kind: "caller", left: a.entry, right: b.entry, target: a.entry });
      }
      if (calls(a.entry, b.entry)) {
        clashes.push({ kind: "caller", left: a.entry, right: b.entry, target: b.entry });
      }
    }
  }
  return clashes;
}
