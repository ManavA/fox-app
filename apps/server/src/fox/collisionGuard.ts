export interface CodeSymbol {
  readonly path: string;
  readonly symbol: string;
}

export interface ChangedCode {
  readonly path: string;
  readonly symbol?: string | undefined;
  /** Coordinates in the shared Git base. An insertion uses its preceding line. */
  readonly baseFile?: string;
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

export function normalizedCode(path: string, text: string): string {
  const tokens = codeTokens(text);
  if (!/\.[cm]?[jt]sx?$/u.test(path)) return JSON.stringify(tokens);
  return JSON.stringify(
    tokens.flatMap((token, index) => {
      const next = tokens[index + 1];
      if (token === ";" && (next === undefined || next === "}")) return [];
      if (
        token === "," &&
        [")", "]", "}"].includes(next ?? "") &&
        ![",", "["].includes(tokens[index - 1] ?? "")
      )
        return [];
      if (/^["'][^"'\\\n]*["']$/u.test(token)) return [JSON.stringify(token.slice(1, -1))];
      return [token];
    }),
  );
}

function overlaps(left: ChangedCode, right: ChangedCode): boolean {
  if (left.path !== right.path) return false;
  if (left.symbol !== undefined && right.symbol !== undefined) return left.symbol === right.symbol;
  return (
    left.baseFile === right.baseFile &&
    left.range !== undefined &&
    right.range !== undefined &&
    left.range.start <= right.range.end &&
    right.range.start <= left.range.end
  );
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
  const rightChanges = changes(right);
  for (const a of changes(left)) {
    for (const b of rightChanges) {
      if (overlaps(a.entry, b.entry)) {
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
