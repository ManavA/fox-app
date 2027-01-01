// oxlint-disable effecttsgo/node-builtin-import -- part ids are synchronous sha256 hashes in a pure function
import * as NodeCrypto from "node:crypto";

import type { ReviewPartKind } from "@t3tools/contracts/reviewOrder";

import { type Declaration, enclosing } from "./declarations.ts";
import {
  findMoves,
  formatProof,
  generatedProof,
  type Mechanical,
  type Moved,
  type Rename,
  renameProof,
} from "./mechanical.ts";
import type { ChangedRun } from "./patch.ts";
import type { Side, Source } from "./source.ts";

export interface Part {
  readonly id: string;
  readonly source: Source;
  readonly runs: ReadonlyArray<ChangedRun>;
  readonly declaration: Declaration | undefined;
  readonly symbol: string | undefined;
  readonly kind: ReviewPartKind;
  readonly mechanical: Mechanical | null;
  readonly additions: number;
  readonly deletions: number;
}

const NEAR_LINES = 12;
const LONGEST_PART = 160;

interface Piece {
  readonly run: ChangedRun;
  readonly mechanical: Mechanical | null;
  readonly declaration: Declaration | undefined;
}

const cutRun = (
  run: ChangedRun,
  oldAt: number,
  newAt: number,
): readonly [ChangedRun, ChangedRun] => [
  {
    oldStart: run.oldStart,
    oldLines: run.oldLines.slice(0, oldAt),
    newStart: run.newStart,
    newLines: run.newLines.slice(0, newAt),
  },
  {
    oldStart: run.oldStart + oldAt,
    oldLines: run.oldLines.slice(oldAt),
    newStart: run.newStart + newAt,
    newLines: run.newLines.slice(newAt),
  },
];

const blankAfter = (side: Side, line: number) => (side.lines[line]?.trim() === "" ? 1 : 0);

/** Cuts whole moved declarations out of a run, first from its old lines, then from its new ones. */
function cutMoves(source: Source, run: ChangedRun, moves: ReadonlyArray<Moved>) {
  const pieces: Array<{ readonly run: ChangedRun; readonly mechanical: Mechanical | null }> = [];
  let rest = run;
  const take = (oldCount: number, newCount: number, mechanical: Mechanical | null) => {
    if (oldCount === 0 && newCount === 0) return;
    const [head, tail] = cutRun(rest, oldCount, newCount);
    pieces.push({ run: head, mechanical });
    rest = tail;
  };
  const { path } = source.file;
  for (const { from, to } of moves) {
    if (from.path !== path) continue;
    const start = Math.max(from.start, rest.oldStart);
    const end = Math.min(
      from.end + 1 + blankAfter(source.before, from.end),
      rest.oldStart + rest.oldLines.length,
    );
    if (start >= end) continue;
    take(start - rest.oldStart, 0, null);
    take(end - start, 0, { kind: "moved", proof: to.path });
  }
  for (const { from, to } of moves) {
    if (to.path !== path) continue;
    const start = Math.max(to.start, rest.newStart);
    const end = Math.min(
      to.end + 1 + blankAfter(source.after, to.end),
      rest.newStart + rest.newLines.length,
    );
    if (start >= end) continue;
    take(rest.oldLines.length, start - rest.newStart, null);
    take(0, end - start, { kind: "moved", proof: from.path });
  }
  take(rest.oldLines.length, rest.newLines.length, null);
  return pieces;
}

/** Cuts lines that were only added, or only removed, where the next top-level declaration begins. */
function cutDeclarations(source: Source, run: ChangedRun): ReadonlyArray<ChangedRun> {
  if (run.oldLines.length > 0 && run.newLines.length > 0) return [run];
  const added = run.newLines.length > 0;
  const start = added ? run.newStart : run.oldStart;
  const count = added ? run.newLines.length : run.oldLines.length;
  const side = added ? source.after : source.before;
  const cuts = side.declarations
    .filter((declaration) => declaration.indent === 0)
    .map((declaration) => {
      let first = declaration.start;
      while (
        first > start &&
        /^\s*(?:\/\/|\/?\*|#|@|"""|\/\/\/)/.test(side.lines[first - 2] ?? "")
      ) {
        first--;
      }
      return first - start;
    })
    .filter((at) => at > 0 && at < count);
  const pieces: Array<ChangedRun> = [];
  let rest = run;
  let done = 0;
  for (const cut of new Set(cuts)) {
    if (cut <= done) continue;
    const [head, tail] = added ? cutRun(rest, 0, cut - done) : cutRun(rest, cut - done, 0);
    pieces.push(head);
    rest = tail;
    done = cut;
  }
  pieces.push(rest);
  return pieces;
}

function declarationOf(source: Source, run: ChangedRun): Declaration | undefined {
  const added = run.newLines.length > 0;
  const lines = added ? run.newLines : run.oldLines;
  const start = added ? run.newStart : run.oldStart;
  const side = added ? source.after : source.before;
  const first = lines.findIndex(
    (line) => line.trim() !== "" && !/^\s*(?:\/\/|\*|\/\*|#|@)/.test(line),
  );
  const line = start + Math.max(0, first);
  return (
    enclosing(side.declarations, line) ??
    side.declarations.find(({ start: at }) => at >= line && at < start + lines.length)
  );
}

export function buildParts(
  sources: ReadonlyArray<Source>,
  renames: ReadonlyArray<Rename>,
): ReadonlyArray<Part> {
  const moves = findMoves(sources);
  const changedPaths = new Set(sources.map(({ file }) => file.path));
  const seen = new Map<string, number>();
  const parts: Array<Part> = [];
  const add = (
    source: Source,
    runs: ReadonlyArray<ChangedRun>,
    declaration: Declaration | undefined,
    mechanical: Mechanical | null,
  ) => {
    const text = JSON.stringify([
      source.file.path,
      declaration?.name ?? null,
      mechanical?.kind ?? null,
      source.file.status,
      runs.map((run) => [run.oldLines, run.newLines]),
      runs.length === 0
        ? [source.file.oldBlob, source.file.newBlob, source.file.previousPath]
        : null,
    ]);
    const hash = NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 20);
    const count = seen.get(hash) ?? 0;
    seen.set(hash, count + 1);
    const additions = runs.reduce((total, run) => total + run.newLines.length, 0);
    const deletions = runs.reduce((total, run) => total + run.oldLines.length, 0);
    parts.push({
      id: count === 0 ? hash : `${hash}-${count}`,
      source,
      runs,
      declaration,
      symbol: declaration?.name,
      kind: mechanical?.kind ?? kindOf(source, runs, declaration, additions, deletions),
      mechanical,
      additions,
      deletions,
    });
  };
  for (const source of sources) {
    const { file } = source;
    const generated = generatedProof(source, changedPaths);
    if (generated) {
      add(source, file.runs, undefined, generated);
      continue;
    }
    if (file.runs.length === 0) {
      const onlyMoved = file.previousPath !== null && !file.modeChanged && !file.binary;
      add(
        source,
        [],
        undefined,
        onlyMoved && source.before.text === source.after.text
          ? { kind: "moved", proof: file.previousPath }
          : null,
      );
      continue;
    }
    const pieces = file.runs.flatMap((run): ReadonlyArray<Piece> =>
      cutMoves(source, run, moves).flatMap(({ run: cut, mechanical }) =>
        (mechanical ? [cut] : cutDeclarations(source, cut)).map((piece) => ({
          run: piece,
          mechanical:
            mechanical ?? formatProof(source, piece) ?? renameProof(source, piece, renames),
          declaration: declarationOf(source, piece),
        })),
      ),
    );
    let open: Array<Piece> = [];
    const close = () => {
      const [first] = open;
      if (first)
        add(
          source,
          open.map(({ run }) => run),
          first.declaration,
          first.mechanical,
        );
      open = [];
    };
    for (const piece of pieces) {
      const last = open.at(-1);
      if (last) {
        const gap = piece.run.newStart - (last.run.newStart + last.run.newLines.length);
        const size = open.reduce(
          (total, { run }) => total + run.oldLines.length + run.newLines.length,
          0,
        );
        const joins =
          last.mechanical?.proof === piece.mechanical?.proof &&
          last.declaration?.name === piece.declaration?.name &&
          (piece.mechanical !== null || (gap <= NEAR_LINES && size < LONGEST_PART));
        if (!joins) close();
      }
      open.push(piece);
    }
    close();
  }
  return parts;
}

function kindOf(
  source: Source,
  runs: ReadonlyArray<ChangedRun>,
  declaration: Declaration | undefined,
  additions: number,
  deletions: number,
): ReviewPartKind {
  if (source.kind === "tests" || source.kind === "mocks") return "test";
  if (source.kind === "docs") return "docs";
  if (source.kind === "generated") return "generated";
  if (source.language === "json" || source.language === "other") return "config";
  if (source.file.status === "deleted") return "removed";
  if (declaration !== undefined && additions > 0 && deletions === 0) {
    const [run] = runs;
    if (runs.length === 1 && run && run.newStart <= declaration.start) return "added";
  }
  if (additions === 0) {
    const [run] = runs;
    const whole =
      declaration !== undefined &&
      runs.length === 1 &&
      run !== undefined &&
      run.oldStart <= declaration.start &&
      run.oldStart + run.oldLines.length > declaration.end;
    if (whole) return "removed";
  }
  return changedSignature(source, runs, declaration) ? "signature" : "behaviour";
}

/** The text from a declaration's name to its body. */
export function signature(
  source: Source,
  side: "before" | "after",
  declaration: Declaration,
): string {
  const lines = source[side].lines.slice(
    declaration.start - 1,
    Math.min(declaration.end, declaration.start + 30),
  );
  let depth = 0;
  let text = "";
  for (const char of lines.join("\n")) {
    if (char === "(" || char === "<" || char === "[") depth++;
    else if (char === ")" || char === ">" || char === "]") depth--;
    if (char === "{" && depth <= 0) break;
    if (char === ";" && depth <= 0) break;
    text += char;
    if (text.endsWith("=>") && depth <= 0) break;
  }
  return text.replaceAll(/\s+/g, " ").trim();
}

function changedSignature(
  source: Source,
  runs: ReadonlyArray<ChangedRun>,
  declaration: Declaration | undefined,
): boolean {
  if (declaration === undefined) return false;
  const old = source.before.declarations.filter(({ name }) => name === declaration.name);
  const [match] = old;
  if (old.length !== 1 || match === undefined) return false;
  const touchesHead = runs.some(
    (run) => run.newStart <= declaration.start + 30 && run.oldStart <= match.end,
  );
  const isValue = !match.inert && match.indent === 0;
  return (
    touchesHead &&
    !isValue &&
    signature(source, "before", match) !== signature(source, "after", declaration)
  );
}

const CONTEXT = 3;
const PATCH_LINES = 600;

/** The part alone as a patch. Lines around it come from the newer side. */
export function partPatch(part: Part): { readonly patch: string; readonly truncated: boolean } {
  const { file, before, after } = part.source;
  const { path, status } = file;
  const old = status === "added" ? "/dev/null" : `a/${file.previousPath ?? path}`;
  const now = status === "deleted" ? "/dev/null" : `b/${path}`;
  const head = [
    `diff --git a/${file.previousPath ?? path} b/${path}`,
    ...(status === "added" ? ["new file mode 100644"] : []),
    ...(status === "deleted" ? ["deleted file mode 100644"] : []),
    ...(file.previousPath ? [`rename from ${file.previousPath}`, `rename to ${path}`] : []),
  ];
  if (part.runs.length === 0) return { patch: `${head.join("\n")}\n`, truncated: false };
  head.push(`--- ${old}`, `+++ ${now}`);
  const context = status === "deleted" ? before.lines : after.lines;
  const last = context.at(-1) === "" ? context.length - 1 : context.length;
  const rows: Array<string> = [];
  let written = 0;
  let truncated = false;
  let group: Array<ChangedRun> = [];
  const lineOf = (run: ChangedRun) => (status === "deleted" ? run.oldStart : run.newStart);
  const sizeOf = (run: ChangedRun) => (status === "deleted" ? run.oldLines : run.newLines).length;
  const flush = () => {
    const [first] = group;
    const end = group.at(-1);
    if (!first || !end) return;
    const whole = status !== "changed";
    const around = part.source.partial ? 0 : CONTEXT;
    const from = whole ? lineOf(first) : Math.max(1, lineOf(first) - around);
    const to = whole
      ? lineOf(end) + sizeOf(end) - 1
      : Math.min(part.source.partial ? Infinity : last, lineOf(end) + sizeOf(end) - 1 + around);
    const body: Array<string> = [];
    let at = from;
    for (const run of group) {
      for (; at < lineOf(run); at++) body.push(` ${context[at - 1] ?? ""}`);
      for (const line of run.oldLines) body.push(`-${line}`);
      for (const line of run.newLines) body.push(`+${line}`);
      at = lineOf(run) + sizeOf(run);
    }
    for (; at <= to; at++) body.push(` ${context[at - 1] ?? ""}`);
    const shown = body.slice(0, Math.max(0, PATCH_LINES - written));
    truncated ||= shown.length < body.length;
    written += shown.length;
    if (shown.length === 0) return;
    const oldCount = shown.filter((row) => row[0] !== "+").length;
    const newCount = shown.filter((row) => row[0] !== "-").length;
    const oldFrom = Math.max(oldCount === 0 ? 0 : 1, first.oldStart - (lineOf(first) - from));
    const newFrom = Math.max(newCount === 0 ? 0 : 1, first.newStart - (lineOf(first) - from));
    rows.push(`@@ -${oldFrom},${oldCount} +${newFrom},${newCount} @@`, ...shown);
  };
  for (const run of part.runs) {
    const previous = group.at(-1);
    if (
      previous &&
      lineOf(run) - (lineOf(previous) + sizeOf(previous)) > (part.source.partial ? 0 : CONTEXT * 2)
    ) {
      flush();
      group = [];
    }
    group.push(run);
  }
  flush();
  return { patch: `${[...head, ...rows].join("\n")}\n`, truncated };
}
