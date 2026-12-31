import * as Schema from "effect/Schema";

const EditRun = Schema.Struct({
  at: Schema.Number,
  find: Schema.Array(Schema.String),
  put: Schema.Array(Schema.String),
  /** The lines around it; null at the start or the end of the file. */
  above: Schema.NullOr(Schema.String),
  below: Schema.NullOr(Schema.String),
});
type EditRun = typeof EditRun.Type;

/** One reversible change of one file. */
export const PartEdit = Schema.Struct({
  path: Schema.String,
  symbol: Schema.NullOr(Schema.String),
  change: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("lines"), runs: Schema.Array(EditRun) }),
    /** A renamed file: `runs` first, then its old name. */
    Schema.Struct({
      kind: Schema.Literal("move"),
      to: Schema.String,
      runs: Schema.Array(EditRun),
    }),
    Schema.Struct({
      kind: Schema.Literals(["create", "delete"]),
      text: Schema.String,
      executable: Schema.Boolean,
    }),
  ]),
});
export type PartEdit = typeof PartEdit.Type;

const MOST_DRIFT = 400;

/** The text after the edit and the edit that takes it back, or null when the text is not there. */
export function applyRuns(
  text: string,
  runs: ReadonlyArray<EditRun>,
): { readonly text: string; readonly inverse: ReadonlyArray<EditRun> } | null {
  const returns = text.split("\r\n").length * 2 > text.split("\n").length;
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const places: Array<number> = [];
  let after = 0;
  for (const run of runs) {
    const at = locate(lines, run, after);
    if (at === null) return null;
    places.push(at);
    after = at + run.find.length;
  }
  const inverse: Array<EditRun> = [];
  let shift = 0;
  runs.forEach((run, index) => {
    const at = places[index]!;
    inverse.push({
      at: at + shift + 1,
      find: run.put,
      put: run.find,
      above: lines[at - 1] ?? null,
      below: lines[at + run.find.length] ?? null,
    });
    shift += run.put.length - run.find.length;
  });
  const result: Array<string> = [];
  let from = 0;
  runs.forEach((run, index) => {
    for (; from < places[index]!; from++) result.push(lines[from]!);
    for (const line of run.put) result.push(line);
    from += run.find.length;
  });
  for (; from < lines.length; from++) result.push(lines[from]!);
  return { text: result.join(returns ? "\r\n" : "\n"), inverse };
}

function locate(lines: ReadonlyArray<string>, run: EditRun, after: number): number | null {
  const size = run.find.length;
  const holds = (at: number) =>
    at >= after &&
    at + size <= lines.length &&
    run.find.every((line, index) => lines[at + index] === line);
  const beside = (at: number) =>
    (lines[at - 1] ?? null) === run.above && (lines[at + size] ?? null) === run.below;
  const start = run.at - 1;
  if (holds(start) && (size > 0 || beside(start))) return start;
  const found: Array<number> = [];
  for (let at = Math.max(after, start - MOST_DRIFT); at <= start + MOST_DRIFT; at++) {
    if (at + size > lines.length) break;
    if (holds(at) && beside(at)) found.push(at);
  }
  return found.length === 1 ? found[0]! : null;
}
