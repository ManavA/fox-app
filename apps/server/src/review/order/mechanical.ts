import type { ChangedRun } from "./patch.ts";
import { hasWord, replaceWord, type Side, type Source, tokensInLines } from "./source.ts";
import type { Token } from "./tokens.ts";

export interface Mechanical {
  readonly kind: "moved" | "renamed" | "format" | "generated";
  readonly proof: string;
}

const GENERATED_MARK =
  /@generated\b|\bDO NOT EDIT\b|\bdo not edit\b|\bCode generated\b|\bauto-?generated\b/i;
const LOCK_FILE =
  /(?:^|\/)(?:[^/]*\.lockb?|[^/]*\.lockfile|[^/]*-lock\.(?:json|ya?ml)|go\.(?:work\.)?sum|npm-shrinkwrap\.json|package\.resolved)$/i;
const MANIFEST =
  /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|cargo\.toml|go\.(?:mod|work)|gemfile|pyproject\.toml|pipfile|composer\.json|podfile|pubspec\.yaml|package\.swift|flake\.nix|mix\.exs|deno\.jsonc?)$/i;

export const isLockFile = (path: string) => LOCK_FILE.test(path);

/** A lock file follows its manifest, so one that changed alone is not proven. */
export function generatedProof(
  source: Source,
  changedPaths: ReadonlySet<string>,
): Mechanical | null {
  const { path, status } = source.file;
  if (isLockFile(path)) {
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    const manifest = [...changedPaths].find(
      (other) => other.startsWith(folder) && MANIFEST.test(other),
    );
    return manifest === undefined ? null : { kind: "generated", proof: manifest };
  }
  if (source.kind !== "generated" || status === "deleted") return null;
  const marked = (side: Side) => GENERATED_MARK.test(side.lines.slice(0, 12).join("\n"));
  return marked(source.after) && (status === "added" || marked(source.before))
    ? { kind: "generated", proof: "" }
    : null;
}

const AFTER_NEWLINE_MATTERS = /^(?:return|throw|break|continue|yield|async)$/;
const STARTS_CONTINUATION = /^(?:\+\+|--|\(|\[|\/|\+|-|`.*)$/s;

/** Whether only the layout differs: the same tokens in the same order, with no line break that counts. */
export function formatProof(source: Source, run: ChangedRun): Mechanical | null {
  const proof: Mechanical = { kind: "format", proof: "" };
  const { language, before, after } = source;
  if (language === "python" || language === "other") return null;
  if (language === "jsx" || language === "c-like") {
    if (language === "jsx") {
      const splitTemplate = (lines: ReadonlyArray<string>) =>
        lines.some((line) => (line.split("`").length - 1) % 2 === 1);
      if (splitTemplate(before.lines) || splitTemplate(after.lines)) return null;
    } else if (/"""|`|@"|R"|\\\n|<<</.test(before.text + after.text)) return null;
    const rows = (lines: ReadonlyArray<string>) =>
      lines
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .join("\n");
    return rows(run.oldLines) === rows(run.newLines) ? proof : null;
  }
  const left = before.tokens();
  const right = after.tokens();
  if (left === null || right === null) return null;
  const old = tokensInLines(left, run.oldStart, run.oldLines.length);
  const now = tokensInLines(right, run.newStart, run.newLines.length);
  if (old === null || now === null) return null;
  const a = significant(left, old.from, old.to, language === "js");
  const b = significant(right, now.from, now.to, language === "js");
  if (a.length !== b.length) return null;
  for (let index = 0; index < a.length; index++) {
    const from = left[a[index]!]!;
    const to = right[b[index]!]!;
    if (from.kind !== to.kind || layoutFree(from) !== layoutFree(to)) return null;
    if (language !== "js") continue;
    if (breaksBefore(left, a[index]!) === breaksBefore(right, b[index]!)) continue;
    const previous = right[b[index]! - 1];
    if (previous === undefined) continue;
    if (AFTER_NEWLINE_MATTERS.test(previous.text) || previous.kind === "comment") return null;
    const endsValue = previous.kind !== "punct" || /^[)\]}]$/.test(previous.text);
    if (endsValue && (STARTS_CONTINUATION.test(to.text) || to.kind === "regex")) return null;
  }
  return proof;
}

const layoutFree = (token: Token) =>
  token.kind === "comment" ? token.text.replaceAll(/\s*\n\s*/g, "\n").trimEnd() : token.text;

const breaksBefore = (tokens: ReadonlyArray<Token>, index: number) =>
  index > 0 && tokens[index]!.line > tokens[index - 1]!.endLine;

/** Without the comma a formatter puts behind the last item. */
function significant(tokens: ReadonlyArray<Token>, from: number, to: number, js: boolean) {
  const kept: Array<number> = [];
  for (let index = from; index < to; index++) {
    if (js && tokens[index]!.text === ",") {
      let next = index + 1;
      while (tokens[next]?.kind === "comment") next++;
      const closes = /^[)\]}]$/.test(tokens[next]?.text ?? "");
      if (closes && !/^[,[({]$/.test(tokens[index - 1]?.text ?? ",")) continue;
    }
    kept.push(index);
  }
  return kept;
}

export interface Rename {
  readonly from: string;
  readonly to: string;
  /** Null for a name used in every file, else the one file that declares it for itself. */
  readonly path: string | null;
}

const DECLARES =
  /\b(?:function\s*\*?|class|interface|type|enum|const|let|var|fn|struct|trait|def|func|fun|typealias|protocol|actor|record)\s+([\p{L}_$][\p{L}\p{N}_$]*)/gu;

const declared = (line: string) => [...line.matchAll(DECLARES)].map((match) => match[1]!);

/** Renames that a declaration shows. Those without a path must also be gone from untouched files. */
export function findRenames(sources: ReadonlyArray<Source>): ReadonlyArray<Rename> {
  const found = new Map<string, Rename | null>();
  for (const source of sources) {
    if (source.language === "other" || source.language === "json") continue;
    for (const run of source.file.runs) {
      if (run.oldLines.length !== run.newLines.length) continue;
      run.oldLines.forEach((line, index) => {
        const [from, ...moreOld] = declared(line);
        const [to, ...moreNew] = declared(run.newLines[index]!);
        if (from === undefined || to === undefined || from === to) return;
        if (moreOld.length > 0 || moreNew.length > 0) return;
        if (replaceWord(line, from, to) !== run.newLines[index]) return;
        const local = /^\s/.test(line) && !/^\s*(?:pub|public|export|open|internal)\b/.test(line);
        const key = local ? `${from}\0${source.file.path}` : from;
        const known = found.get(key);
        found.set(
          key,
          known === undefined || known?.to === to
            ? { from, to, path: local ? source.file.path : null }
            : null,
        );
      });
    }
  }
  return [...found.values()].filter((rename): rename is Rename => {
    if (rename === null) return false;
    const scope =
      rename.path === null ? sources : sources.filter(({ file }) => file.path === rename.path);
    return scope.every(
      ({ before, after }) => !hasWord(before.text, rename.to) && !hasWord(after.text, rename.from),
    );
  });
}

const NEIGHBOUR_WORDS = new Set(
  "const let var function class type interface enum return typeof await new export default async extends implements in of instanceof case throw yield keyof as void delete else do import from satisfies is public private protected static readonly declare abstract override fn struct trait def func fun typealias protocol actor record pub mut ref move match if while for not and or lambda with".split(
    " ",
  ),
);

/** Repeats the rename on the old lines: the result must be the new lines, and the name only a name. */
export function renameProof(
  source: Source,
  run: ChangedRun,
  renames: ReadonlyArray<Rename>,
): Mechanical | null {
  if (source.language === "other") return null;
  if (run.oldLines.length !== run.newLines.length || run.oldLines.length === 0) return null;
  const old = run.oldLines.join("\n");
  const now = run.newLines.join("\n");
  const rename = renames.find(
    ({ from, to, path }) =>
      (path === null || path === source.file.path) &&
      hasWord(old, from) &&
      replaceWord(old, from, to) === now,
  );
  if (rename === undefined) return null;
  for (const [side, start, name] of [
    [source.before, run.oldStart, rename.from],
    [source.after, run.newStart, rename.to],
  ] as const) {
    const tokens = side.tokens();
    if (tokens === null) return null;
    const range = tokensInLines(tokens, start, run.oldLines.length);
    if (range === null || !onlyNames(source, tokens, range, name)) return null;
  }
  return {
    kind: "renamed",
    proof: `${rename.from} → ${rename.to}`,
  };
}

function onlyNames(
  source: Source,
  tokens: ReadonlyArray<Token>,
  range: { readonly from: number; readonly to: number },
  name: string,
): boolean {
  const openers: Array<number> = [];
  for (let index = 0; index < range.to; index++) {
    const token = tokens[index]!;
    if (token.kind === "punct" && /^[([{]$/.test(token.text)) {
      openers.push(index);
      continue;
    }
    if (token.kind === "punct" && /^[)\]}]$/.test(token.text)) {
      openers.pop();
      continue;
    }
    if (index < range.from) continue;
    if (token.kind === "string" || token.kind === "regex") {
      if (hasWord(token.text, name)) return false;
      continue;
    }
    if (token.kind !== "id" || token.text !== name) continue;
    const previous = tokens[index - 1]?.text ?? "";
    const next = tokens[index + 1]?.text ?? "";
    if (previous === "." || previous === "?.") return false;
    const at = openers.at(-1);
    const opener = at === undefined ? "" : tokens[at]!.text;
    if (opener === "{") {
      const listed = /^[{,]$/.test(previous) && /^[,}]$/.test(next);
      const names = /^(?:import|export|type|use|::)$/.test(tokens[at! - 1]?.text ?? "");
      if (listed && !names) return false;
      if (next === ":" && !/^(?:\?|case)$/.test(previous)) return false;
    }
    if (next === "=" && source.language === "python" && opener === "(") return false;
    if (source.language === "jsx") {
      if (next === "=" && !/^(?:const|let|var|type)$/.test(previous)) return false;
      if (previous === ">") return false;
      for (const beside of [tokens[index - 1], tokens[index + 1]]) {
        if (beside?.kind === "id" && !NEIGHBOUR_WORDS.has(beside.text)) return false;
      }
    }
  }
  return true;
}

interface Place {
  readonly name: string;
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

export interface Moved {
  readonly from: Place;
  readonly to: Place;
}

/** Whole top-level functions and types that stand elsewhere with equal text. */
export function findMoves(sources: ReadonlyArray<Source>): ReadonlyArray<Moved> {
  const collect = (pick: (source: Source) => Side) => {
    const byText = new Map<string, Array<Place>>();
    for (const source of sources) {
      const side = pick(source);
      for (const { name, start, end, indent, inert } of side.declarations) {
        if (indent !== 0 || !inert) continue;
        const text = side.lines.slice(start - 1, end).join("\n");
        if (text.length < 30) continue;
        const key = `${source.language}\0${text}`;
        const place = { name, path: source.file.path, start, end };
        const same = byText.get(key);
        if (same) same.push(place);
        else byText.set(key, [place]);
      }
    }
    return byText;
  };
  const before = collect((source) => source.before);
  const after = collect((source) => source.after);
  const runsOf = new Map(sources.map(({ file }) => [file.path, file.runs]));
  // Every line must be a changed one: a swap shows only one of its halves as removed and added.
  const covered = ({ path, start, end }: Place, side: "old" | "new") => {
    let next = start;
    for (const run of runsOf.get(path) ?? []) {
      const from = side === "old" ? run.oldStart : run.newStart;
      const count = (side === "old" ? run.oldLines : run.newLines).length;
      if (from <= next && from + count > next) next = from + count;
    }
    return next > end;
  };
  return [...before].flatMap(([text, origins]) => {
    const targets = after.get(text);
    if (origins.length !== 1 || targets?.length !== 1) return [];
    const from = origins[0]!;
    const to = targets[0]!;
    return covered(from, "old") && covered(to, "new") ? [{ from, to }] : [];
  });
}
