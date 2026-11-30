import type {
  CodeGraphEdge,
  CodeGraphMatch,
  CodeGraphRelation,
  CodeGraphResult,
} from "@t3tools/contracts";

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

  if (!title || title.endsWith(": no indexed definition")) {
    return { version: 1, status: "not-found", edges: [], matches: [], stale: false };
  }

  const target = title.replace(/^(?:callers of|impact(?: of)?) /u, "");
  const matches = parseFoxSymbolMatches(target.replace(/:\s*\d+ symbols.*$| {2}~stale$/u, ""));
  const ambiguous = rows.some((row) => /^\d+ matches(?:;| for )/u.test(row));
  if (ambiguous) {
    return { version: 1, status: "ambiguous", edges: [], matches, stale: false };
  }

  const edges: CodeGraphEdge[] = [];
  let stale = rows.some((row) => row.endsWith("~stale") || row.startsWith("~ = stale"));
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
      const parts = /^(.+?)(?: [cs]:[\da-f]+|(?= guess |$))(.*)$/u.exec(caller);
      const name = parts?.[1]?.trim();
      const annotation = parts?.[2] ?? "";
      const guessed =
        rowStale ||
        /^ (?:.* )?guess (?:1 of |by name|\(via (?:a )?guessed caller\))/u.test(annotation) ||
        / \(via [^)]*\)$/u.test(name ?? "");
      for (const line of lines?.split(",") ?? []) {
        const lineNumber = Number(line);
        if (!name || !Number.isSafeInteger(lineNumber) || lineNumber <= 0) continue;
        edges.push({
          name,
          path: file,
          line: lineNumber,
          confidence: guessed ? "likely" : "certain",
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
    ...(rows.some((row) => /^partial at d\d+:/u.test(row)) ? { truncated: true } : {}),
  };
}
