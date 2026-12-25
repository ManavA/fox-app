import { NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import {
  type CodeGraphEdge,
  CodeGraphMatch,
  CodeGraphRelation,
  type CodeGraphResult,
} from "@t3tools/contracts/project";
import * as Option from "effect/Option";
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

const decodeJsonGraph = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      target: Schema.String,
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
      next_cursor: Schema.NullOr(NonNegativeInt),
    }),
  ),
);

export function parseFoxJsonCodeGraph(
  relation: CodeGraphRelation,
  output: string,
): CodeGraphResult | undefined {
  const decoded = decodeJsonGraph(output);
  if (Option.isNone(decoded) || decoded.value.rel !== relation) return undefined;

  const { ambiguous, matches, edges, coverage, stale, next_cursor } = decoded.value;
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
    ...(next_cursor === null ? {} : { nextCursor: next_cursor }),
  };
}

const symbolRow = /^\s*~?[cs]:[\da-f]+ \S+ (.+?) {2}(.+?):(\d+)(?: {2}refs:\d+)?(?: \[[^\]]+\])?$/u;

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

export function parseFoxCodeGraph(
  relation: CodeGraphRelation,
  output: string,
): CodeGraphResult | undefined {
  const rows = output.trimStart().split("\n");
  const titlePattern = relation === "callers" ? /^callers of /u : /^impact (?:of |~)/u;
  const title = rows.find((row) => titlePattern.test(row));
  if (!title && !rows.some((row) => row.startsWith("no symbol matches "))) return undefined;

  const coverage = rows.find((row) => /^\d+ lines? names? `/u.test(row));
  const incomplete =
    /; (?:may be incomplete|partial at d\d+):/u.test(coverage ?? "") ||
    rows.some((row) => row.startsWith("may be incomplete:"));
  let stale =
    (coverage?.includes("; the index is stale for ") ?? false) ||
    rows.some((row) => row.endsWith("~stale") || row.startsWith("~ = stale"));
  const coverageFields = incomplete ? { incomplete: true } : {};

  if (!title || title.endsWith(": no indexed definition")) {
    return { version: 1, status: "not-found", edges: [], matches: [], stale, ...coverageFields };
  }

  const targetRow = title.replace(/^(?:callers of|impact(?: of)?) /u, "");
  const matches = parseFoxSymbolMatches(targetRow.replace(/:\s*\d+ symbols.*$| {2}~stale$/u, ""));
  if (rows.some((row) => /^\d+ matches(?:;| for )/u.test(row))) {
    return { version: 1, status: "ambiguous", edges: [], matches, stale, ...coverageFields };
  }

  const [target] = matches;
  const treeSitter = rows.includes("~ tree-sitter, name-resolved");
  const edges: CodeGraphEdge[] = [];
  let directory = "";
  let file: string | undefined;
  let inDepth = false;
  for (const row of rows.slice(rows.indexOf(title) + 1)) {
    if (/^(?:d\d+|depth \d+: \d+ symbols)$/u.test(row)) {
      inDepth = true;
      file = undefined;
      continue;
    }

    const site = /^  :(\d+(?:,\d+)*) (.*)$/u.exec(row);
    if (site && file) {
      const [, lines, details] = site;
      const label = details?.split(" | ", 1)[0]?.trim() ?? "";
      const rowStale = label.startsWith("~");
      const caller = label.replace(/^~/u, "");
      const parts = /^(.+?)(?: ([cs]):[\da-f]+|(?= guess |$))(.*)$/u.exec(caller);
      const name = parts?.[1]?.trim();
      const annotation = parts?.[3] ?? "";
      const guessed =
        /^ (?:.* )?guess (?:1 of |by name|\(via (?:a )?guessed caller\))/u.test(annotation) ||
        / \(via [^)]*\)$/u.test(name ?? "");
      for (const line of lines?.split(",") ?? []) {
        const lineNumber = Number(line);
        if (!name || !Number.isSafeInteger(lineNumber) || lineNumber <= 0) continue;
        edges.push({
          name,
          path: file,
          line: lineNumber,
          confidence: guessed || rowStale ? "likely" : "certain",
          ...(guessed && (parts?.[2] === "c" || (parts?.[2] === undefined && treeSitter))
            ? { evidence: "tree-sitter-guess" }
            : {}),
        });
        stale ||= rowStale;
      }
      continue;
    }

    if (relation === "callers") {
      if (/^\S.*\/$/u.test(row)) {
        directory = row;
        file = undefined;
        continue;
      }
      const heading = /^( ?)(.+) \(\d+\)$/u.exec(row);
      if (heading?.[2]) {
        file = heading[1] ? directory + heading[2] : heading[2];
        continue;
      }
    } else if (inDepth) {
      const swiftRow = parseFoxSymbolMatches(row)[0];
      if (swiftRow) {
        const rowStale = row.trimStart().startsWith("~");
        const { name, path, line } = swiftRow;
        edges.push({ name, path, line, confidence: rowStale ? "likely" : "certain" });
        stale ||= rowStale;
        continue;
      }
      const heading = /^ ([^ ].*)$/u.exec(row);
      if (heading?.[1]) {
        file = heading[1];
        continue;
      }
    }
    file = undefined;
  }
  return {
    version: 1,
    status: "ok",
    edges,
    matches: [],
    stale,
    ...coverageFields,
    ...(target ? { target } : {}),
    ...(rows.some((row) => /^partial at d\d+:/u.test(row)) ? { truncated: true } : {}),
  };
}
