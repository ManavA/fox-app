import type { ReviewPart, ReviewPartGroup, ReviewPartReason } from "@t3tools/contracts/reviewOrder";
import { classifyChangedFile } from "@t3tools/shared/changedFileKind";

import { replacements, type Replacement } from "./changes.ts";
import type { Facts, Related } from "./facts.ts";
import { isLockFile } from "./mechanical.ts";
import type { Part } from "./parts.ts";
import { hasWord } from "./source.ts";
import type { Token } from "./tokens.ts";

export interface RankedPart {
  readonly part: Part;
  readonly group: ReviewPartGroup;
  readonly reasons: ReadonlyArray<ReviewPartReason>;
  readonly follows: string | undefined;
  readonly untouchedCallers: ReviewPart["untouchedCallers"];
  readonly tests: ReviewPart["tests"];
  readonly related: ReadonlyArray<Related>;
}

/** A part with a reason of this weight or more is one to look at first. */
const FIRST = 5;
const WEIGHTS: Readonly<Record<string, number>> = {
  "check-removed": 10,
  "untouched-caller": 9,
  comparison: 9,
  "call-changed": 7,
  "value-changed": 7,
  deletes: 7,
  permission: 6,
  payment: 6,
  "test-off": 6,
  "data-format": 5,
  "no-test": 5,
  removed: 5,
  interface: 4,
  "named-elsewhere": 4,
  "no-test-named": 2,
  "often-fixed": 2,
  "many-callers": 2,
  "text-changed": 1,
  "lock-alone": 1,
};

const COMPARES = /^(?:===?|!==?|<=?|>=?|&&|\|\||!|and|or|not|in|is)$/;
const GUARDS =
  /^(?:if|unless|guard|throw|raise|assert\w*|require[A-Z]\w*|ensure\w*|verify\w*|validate\w*|check[A-Z_]\w*|authorize\w*|can[A-Z]\w*|has(?:Permission|Access|Scope)\w*|catch|except|finally)$/;
const LITERAL_WORDS = /^(?:true|false|null|undefined|None|True|False|nil|Some|NaN|Infinity)$/;
const DELETES =
  /\b(?:rm\s+-\w*[rf]|rmSync|rmdir|unlink(?:Sync)?|remove_dir_all|remove_file|rmtree|DELETE\s+FROM|DROP\s+(?:TABLE|COLUMN|INDEX|DATABASE)|TRUNCATE\s+TABLE|deleteMany|destroyAll|removeItem|git\s+(?:clean|reset\s+--hard)|push\s+--force)\b/i;
const AREAS = [
  [
    "permission",
    new Set(
      "auth authorization authenticate authentication permission permissions scope scopes grant grants token tokens credential credentials secret secrets password passwords login session csrf cors sandbox role roles policy acl privilege encrypt decrypt signature".split(
        " ",
      ),
    ),
  ],
  [
    "payment",
    new Set(
      "payment payments price prices pricing invoice invoices billing charge charges refund refunds currency tax vat checkout stripe paypal money discount subscription subscriptions".split(
        " ",
      ),
    ),
  ],
  [
    "data-format",
    new Set(
      "migration migrations schema schemas serialize serializer deserialize encode decode codec protobuf proto wire contract contracts".split(
        " ",
      ),
    ),
  ],
] as const;

const words = (text: string) =>
  text
    .replaceAll(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z\d]+/);

const isLiteral = (token: Token) =>
  token.kind === "number" ||
  token.kind === "string" ||
  token.kind === "regex" ||
  LITERAL_WORDS.test(token.text);

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39)}…` : text);

/** What the two texts show by themselves. */
function textReasons(part: Part): ReadonlyArray<ReviewPartReason> {
  const { source, runs, kind } = part;
  const reasons = new Map<string, ReviewPartReason>();
  const add = (name: string, detail?: string) => {
    if (!reasons.has(name)) reasons.set(name, { kind: name, ...(detail ? { detail } : {}) });
  };
  const added = runs.flatMap((run) => run.newLines).join("\n");
  if (kind === "test") {
    if (
      /\.(?:skip|only|todo)\b|\bx(?:it|describe)\(|#\[ignore|@(?:Disabled|Ignore)|mark\.skip/.test(
        added,
      )
    ) {
      add("test-off");
    }
    return [...reasons.values()];
  }
  if (kind === "docs" || kind === "generated") {
    if (isLockFile(source.file.path)) add("lock-alone");
    return [...reasons.values()];
  }
  const changes = replacements(source, runs);
  if (source.language !== "other" && source.language !== "json") {
    for (const change of changes) describeChange(change, add);
    // Counted over the whole part, so a check that only moved down some lines is not a missing one.
    const count = (tokens: ReadonlyArray<Token>) => {
      const counts = new Map<string, number>();
      for (const { kind: type, text } of tokens) {
        if (type === "id" && GUARDS.test(text)) counts.set(text, (counts.get(text) ?? 0) + 1);
      }
      return counts;
    };
    if (kind !== "removed") {
      const lost = count(changes.flatMap(({ removed }) => removed));
      const won = count(changes.flatMap(({ added: more }) => more));
      for (const [word, times] of lost) {
        if (times > (won.get(word) ?? 0)) add("check-removed", word);
      }
    }
  } else if (runs.some((run) => run.oldLines.length > 0) && kind === "config") {
    const value = changes.find(
      ({ removed, added: more }) =>
        removed.length > 0 && more.length > 0 && [...removed, ...more].some(isLiteral),
    );
    if (value) add("text-changed");
  }
  if (DELETES.test(added)) add("deletes", DELETES.exec(added)?.[0]);
  if (kind === "removed") add("removed", part.symbol);
  if (kind === "signature") add("interface", part.symbol);
  const near = new Set([
    ...words(source.file.path),
    ...words(part.symbol ?? ""),
    ...changes.flatMap(({ removed, added: more }) =>
      [...removed, ...more]
        .filter((token) => token.kind === "id")
        .flatMap(({ text }) => words(text)),
    ),
  ]);
  for (const [name, terms] of AREAS) {
    const term = [...terms].find((candidate) => near.has(candidate));
    if (
      term !== undefined ||
      (name === "data-format" && /\.(?:sql|proto|graphql)$/.test(source.file.path))
    ) {
      add(name, term);
    }
  }
  return [...reasons.values()];
}

function describeChange(change: Replacement, add: (name: string, detail?: string) => void): void {
  const { removed, added, previous, next } = change;
  const compares = (tokens: ReadonlyArray<Token>) =>
    tokens.filter(({ kind, text }) => (kind === "punct" || kind === "id") && COMPARES.test(text));
  // A replaced span of a few tokens is an edit of a line that stays; a long one is new code.
  const small = removed.length <= 6 && added.length <= 6;
  if (small && removed.length + added.length > 0) {
    const old = compares(removed);
    const now = compares(added);
    const angle = [...old, ...now].every(({ text }) => text === "<" || text === ">");
    const generic = angle && !(removed.length === 1 && added.length === 1);
    if ((old.length > 0 || now.length > 0) && !generic) {
      add("comparison", short(`${render(removed)} → ${render(added)}`));
      return;
    }
  }
  if (removed.length !== 1 || added.length !== 1) return;
  const [from] = removed as [Token];
  const [to] = added as [Token];
  const detail = `${short(from.text)} → ${short(to.text)}`;
  if (isLiteral(from) || isLiteral(to)) {
    const text = from.kind === "string" && to.kind === "string";
    const isDefault = /^(?:\?\?|\|\|)$/.test(previous?.text ?? "");
    add(text && !isDefault ? "text-changed" : "value-changed", detail);
  } else if (from.kind === "id" && to.kind === "id") {
    add(next?.text === "(" || previous?.text === "." ? "call-changed" : "value-changed", detail);
  } else if (from.kind === "punct" && to.kind === "punct") {
    add("value-changed", detail);
  }
}

const render = (tokens: ReadonlyArray<Token>) =>
  tokens.length === 0 ? "∅" : tokens.map(({ text }) => text).join(" ");

const isTestPath = (path: string) => {
  const kind = classifyChangedFile(path);
  return kind === "tests" || kind === "mocks";
};

const MOST_CALLERS = 20;
const MOST_TESTS = 20;
const COMMON_NAME_FILES = 40;

/** Symbols worth a search in the other files. */
export function namesToFind(parts: ReadonlyArray<Part>): ReadonlySet<string> {
  return new Set(
    parts.flatMap((part) =>
      part.mechanical === null &&
      part.symbol !== undefined &&
      part.symbol.length >= 4 &&
      ["behaviour", "signature", "added", "removed"].includes(part.kind)
        ? [part.symbol]
        : [],
    ),
  );
}

export function rankParts(parts: ReadonlyArray<Part>, facts: Facts): ReadonlyArray<RankedPart> {
  const touched = new Map<string, Array<readonly [number, number]>>();
  for (const { source, runs } of parts) {
    const ranges = touched.get(source.file.path) ?? [];
    for (const run of runs) ranges.push([run.newStart, run.newStart + run.newLines.length]);
    touched.set(source.file.path, ranges);
  }
  const isTouched = (path: string, line: number) =>
    touched.get(path)?.some(([from, to]) => line >= from && line < to) === true;

  const known = parts.map((part) => {
    const reasons = [...textReasons(part)];
    let untouchedCallers: ReviewPart["untouchedCallers"] = [];
    let tests: ReviewPart["tests"] = [];
    let related = facts.related.get(part.source.file.path) ?? [];
    const hasCode = ["behaviour", "signature", "added", "removed"].includes(part.kind);
    if (part.mechanical !== null || !hasCode)
      return { part, reasons, untouchedCallers, tests, related };
    const { symbol } = part;
    const breaks = part.kind === "signature" || part.kind === "removed";
    const [from, to] = lineRange(part);
    const row =
      facts.graph.source === "review"
        ? facts.graph.review.parts.find(
            (candidate) =>
              candidate.path === part.source.file.path &&
              candidate.startLine <= to &&
              candidate.endLine >= from &&
              candidate.symbol?.split(/::|[.#]/).at(-1) === symbol,
          )
        : undefined;
    if (row) {
      untouchedCallers = (row.untouchedCallers ?? []).slice(0, MOST_CALLERS);
      tests = (row.tests ?? [])
        .slice(0, MOST_TESTS)
        .map(({ path, line, name }) => ({ path, line, ...(name ? { name } : {}) }));
      if (row.usuallyChangesWith?.length) {
        related = row.usuallyChangesWith.filter(({ path }) => !touched.has(path));
      }
      if (untouchedCallers.length > 0) {
        reasons.push({ kind: "untouched-caller", count: row.untouchedCallers!.length });
      } else if ((row.callerCount ?? 0) >= 10) {
        reasons.push({ kind: "many-callers", count: row.callerCount! });
      }
      if (row.reasons?.includes("often-fixed")) reasons.push({ kind: "often-fixed" });
      if (row.tests?.length === 0 && part.kind !== "removed") reasons.push({ kind: "no-test" });
      return { part, reasons, untouchedCallers, tests, related };
    }
    if (symbol === undefined) return { part, reasons, untouchedCallers, tests, related };
    if (facts.graph.source === "check") {
      const rows = facts.graph.callers.untouched.filter(({ targets }) =>
        targets.some(
          (target) =>
            target === symbol || target.endsWith(`.${symbol}`) || target.endsWith(`::${symbol}`),
        ),
      );
      if (rows.length > 0) {
        untouchedCallers = rows
          .slice(0, MOST_CALLERS)
          .map(({ path, line }) => ({ path, line, certain: true }));
        reasons.push({ kind: "untouched-caller", count: rows.length });
      }
    }
    const hits = facts.names?.get(symbol);
    if (hits === undefined) return { part, reasons, untouchedCallers, tests, related };
    const files = new Set(hits.map(({ path }) => path));
    if (files.size > COMMON_NAME_FILES) return { part, reasons, untouchedCallers, tests, related };
    const testHits = hits.filter(({ path }) => isTestPath(path));
    tests = [...new Map(testHits.map((hit) => [hit.path, hit])).values()]
      .slice(0, MOST_TESTS)
      .map(({ path, line }) => ({ path, line }));
    if (tests.length === 0 && part.kind !== "removed") reasons.push({ kind: "no-test-named" });
    const inOwnFile = part.source.after.declarations.some(
      ({ name, start }) => name === symbol && start < from,
    );
    const elsewhere = hits.filter(
      ({ path, line, text }) =>
        !isTestPath(path) &&
        classifyChangedFile(path) === "code" &&
        !isTouched(path, line) &&
        !(
          path === part.source.file.path &&
          (inOwnFile || text.includes("function ") || line === from)
        ) &&
        !/^\s*(?:\/\/|\*|#|import\b|export\s*[{*]|use\s)/.test(text),
    );
    if (breaks && elsewhere.length > 0 && untouchedCallers.length === 0) {
      untouchedCallers = elsewhere
        .slice(0, MOST_CALLERS)
        .map(({ path, line }) => ({ path, line, certain: false }));
      reasons.push({ kind: "named-elsewhere", count: elsewhere.length });
    }
    return { part, reasons, untouchedCallers, tests, related };
  });

  const weigh = (reasons: ReadonlyArray<ReviewPartReason>) =>
    reasons.map(({ kind }) => WEIGHTS[kind] ?? 0).toSorted((a, b) => b - a);
  const strong = (reasons: ReadonlyArray<ReviewPartReason>) => {
    const [top = 0, second = 0] = weigh(reasons);
    return top >= FIRST || (top >= 4 && second >= 4);
  };
  // Places and names say where code stands; these say what the edit did.
  const own = (reasons: ReadonlyArray<ReviewPartReason>) =>
    reasons.some(({ kind }) => (WEIGHTS[kind] ?? 0) >= 7 && kind !== "call-changed");

  const scored = known.map((entry) => ({
    ...entry,
    first: entry.part.mechanical === null && strong(entry.reasons),
    score: weigh(entry.reasons).reduce((total, weight, index) => total + weight / (index + 1), 0),
    size: entry.part.additions + entry.part.deletions,
  }));
  const byScore = scored.toSorted(
    (a, b) => b.score - a.score || a.size - b.size || order(a.part, b.part),
  );
  const causes = byScore.filter(
    ({ first, part }) =>
      first &&
      part.symbol !== undefined &&
      ["signature", "removed", "added", "behaviour"].includes(part.kind),
  );
  const follows = new Map<Part, string>();
  for (const { part, reasons } of byScore) {
    if (part.mechanical !== null || own(reasons)) continue;
    const text = part.runs.flatMap((run) => [...run.oldLines, ...run.newLines]).join("\n");
    const cause = causes.find(
      (candidate) =>
        candidate.part !== part &&
        !follows.has(candidate.part) &&
        (candidate.part.symbol !== part.symbol || candidate.part.source !== part.source) &&
        (candidate.part.kind !== "behaviour" || part.kind === "test") &&
        candidate.part.symbol!.length >= 4 &&
        hasWord(text, candidate.part.symbol!),
    );
    if (cause && ![...follows.values()].includes(part.id)) follows.set(part, cause.part.id);
  }
  const ranked = byScore.map(
    ({ part, reasons, untouchedCallers, tests, related, first }): RankedPart => {
      const cause = follows.get(part);
      return {
        part,
        group:
          part.mechanical !== null
            ? "mechanical"
            : cause !== undefined
              ? "follows"
              : first
                ? "first"
                : "other",
        reasons: reasons.toSorted((a, b) => (WEIGHTS[b.kind] ?? 0) - (WEIGHTS[a.kind] ?? 0)),
        follows: cause,
        untouchedCallers,
        tests,
        related,
      };
    },
  );
  const members = (group: ReviewPartGroup) => ranked.filter((entry) => entry.group === group);
  const placed = (entries: ReadonlyArray<RankedPart>) =>
    entries.toSorted((a, b) => order(a.part, b.part));
  const kindRank = (entry: RankedPart) => ["test", "docs", "generated"].indexOf(entry.part.kind);
  return [
    ...members("first").flatMap((entry) => [
      entry,
      ...placed(ranked.filter((candidate) => candidate.follows === entry.part.id)),
    ]),
    ...placed(members("other")).toSorted((a, b) => kindRank(a) - kindRank(b)),
    ...placed(members("mechanical")),
  ];
}

const order = (a: Part, b: Part) => {
  const left = a.source.file.path;
  const right = b.source.file.path;
  return left < right ? -1 : left > right ? 1 : lineRange(a)[0] - lineRange(b)[0];
};

/** Lines of the newer file, or of the older one when the file is gone. */
export function lineRange(part: Part): readonly [number, number] {
  const gone = part.source.file.status === "deleted";
  const first = part.runs[0];
  const last = part.runs.at(-1);
  if (!first || !last) return [1, 1];
  const start = gone ? first.oldStart : first.newStart;
  const end = gone
    ? last.oldStart + last.oldLines.length - 1
    : last.newStart + last.newLines.length - 1;
  return [Math.max(1, start), Math.max(1, start, end)];
}
