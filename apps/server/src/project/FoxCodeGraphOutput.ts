import { NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import {
  CodeGraphMatch,
  CodeGraphRelation,
  type CodeGraphResult,
} from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";

const JsonLocation = Schema.Struct({
  ...CodeGraphMatch.fields,
  path: Schema.NullOr(CodeGraphMatch.fields.path),
  line: Schema.Int,
});

function hasSourceAnchor<T extends typeof JsonLocation.Type>(
  location: T,
): location is T & CodeGraphMatch {
  return location.path !== null && location.line > 0;
}

export const FoxGraphPage = Schema.Struct({
  version: Schema.Literal(1),
  rel: CodeGraphRelation,
  matches: Schema.Array(JsonLocation),
  ambiguous: Schema.Boolean,
  edges: Schema.Array(
    Schema.Struct({
      ...JsonLocation.fields,
      certainty: Schema.Literals(["certain", "guessed"]),
      resolver: Schema.String,
    }),
  ),
  coverage: Schema.Struct({
    complete: Schema.Boolean,
    notes: Schema.Array(Schema.String),
  }),
  stale: Schema.Boolean,
  nextCursor: Schema.NullOr(NonNegativeInt),
});

export function readFoxGraphPage({
  ambiguous,
  matches,
  edges,
  coverage,
  stale,
  nextCursor,
}: typeof FoxGraphPage.Type): CodeGraphResult {
  const target = matches[0];
  return {
    version: 1,
    status: ambiguous ? "ambiguous" : target ? "ok" : "not-found",
    ...(target && !ambiguous && hasSourceAnchor(target) ? { target } : {}),
    matches: ambiguous ? matches.filter(hasSourceAnchor) : [],
    edges:
      target && !ambiguous
        ? edges.filter(hasSourceAnchor).map(({ certainty, resolver, ...location }) => ({
            ...location,
            confidence: certainty === "certain" ? "certain" : "likely",
            ...(certainty === "guessed" && (resolver === "tree-sitter" || resolver === "codanna")
              ? { evidence: "tree-sitter-guess" }
              : {}),
          }))
        : [],
    stale,
    ...(!coverage.complete ? { incomplete: true } : {}),
    ...(nextCursor === null ? {} : { nextCursor }),
  };
}

const symbolRow = /^\s*~?[cs]:[\da-f]+ \S+ (.+?) {2}(.+?):(\d+)(?: {2}refs:\d+)?(?: \[[^\]]+\])?$/u;

/** `fox find` has no JSON form. */
export function parseFoxSymbolMatches(output: string): CodeGraphMatch[] {
  return output.split("\n").flatMap((row) => {
    const match = symbolRow.exec(row);
    if (!match) return [];
    const [, name, path, line] = match;
    const lineNumber = Number(line);
    return name && path && Number.isSafeInteger(lineNumber) && lineNumber > 0
      ? [{ name, path, line: lineNumber }]
      : [];
  });
}
