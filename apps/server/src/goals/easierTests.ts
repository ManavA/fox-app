import type { GoalEasierTest } from "@t3tools/contracts/goal";

type Kind = GoalEasierTest["kind"];

const CASE_FILE = /\.(?:jsonl|ndjson|csv|tsv)$/iu;
const GRADER_FILE =
  /(?:^|[/._-])(?:grad(?:e|er|ers|ing)|judge|rubric|scor(?:e|er|ers|ing))[^/]*$/iu;
const SKIPPED =
  /\b(?:it|test|describe|suite|context)(?:\.\w+)*\.(?:skip|only|todo)\b|\bx(?:it|describe|test)\s*\(|@(?:pytest\.mark\.(?:skip|xfail)|unittest\.skip|Disabled\b|Ignore\b)|#\[ignore|\bt\.Skip|\bXCTSkip|\.disabled\(/u;
const JUDGE = /llm-rubric|model-graded|\bllm[-_ ]?judge\b|\bjudge(?:Model|_model)?\s*[:=(]/iu;
const CASE_START =
  /^(?:(?:it|test)(?:\.\w+)*\s*\(|(?:async )?def test|func (?:\([^)]*\) )?[Tt]est|#\[(?:\w+::)?test\]|@Test\b)|^-?\s*"?(?:id|prompt|input)"?\s*:/u;
const CHECK = /\bexpect\s*\(|\bassert|\bXCTAssert|#expect|\.should\b|\bgrep -q/u;
const LOWER_IS_EASIER =
  /(?:\bmin(?:imum)?(?:[A-Z_-]\w*)?|(?:[Tt]hreshold|[Cc]overage|[Pp]ass[-_]?[Rr]ate|[Pp]ass[-_]?[Mm]ark)\w*)["']?\s*(?:[:=]|>=?)\s*#|\.toBeGreaterThan(?:OrEqual)?\(#\)|\bassert\b.*>=?\s*#/u;
const HIGHER_IS_EASIER =
  /(?:\bmax(?:imum)?(?:[A-Z_-]\w*)?|(?:[Tt]olerance|[Bb]udget|[Aa]llowed|[Tt]imeout|[Rr]etries)\w*)["']?\s*(?:[:=]|<=?)\s*#|\.toBeLessThan(?:OrEqual)?\(#\)|\bassert\b.*<=?\s*#/u;
/** Plain words that are a pass mark only in the settings of a test. */
const SETTINGS_FILE = /\.config\.[^/]+$|\.(?:json|ya?ml|toml|ini|cfg)$|rc$/u;
const SETTING_BAR =
  /\b(?:pass|branches|functions|lines|statements|score|accuracy|recall|precision)["']?\s*[:=]\s*#/iu;
/** A check of an exact answer, and one that nearly every answer passes. */
const EXACT = /\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toHaveLength)\((?!expect\.any)/u;
const LOOSE =
  /\.(?:toBeTruthy|toBeDefined|not\.toBeNull|not\.toBeUndefined)\(|\bexpect\.any(?:thing)?\(/u;
const NUMBER = /(?<![\w.])\d+(?:\.\d+)?/gu;

const plain = (line: string) => line.trim().replace(/\s+/gu, " ");
const withoutNumbers = (line: string) => line.replace(NUMBER, "#");

const isLowerBar = (file: string, before: string, after: string) => {
  const shape = withoutNumbers(before);
  if (shape !== withoutNumbers(after) || EXACT.test(before)) return false;
  const numbers = [before, after].map((line) => (line.match(NUMBER) ?? []).map(Number));
  const at = numbers[0]!.findIndex((value, index) => value !== numbers[1]![index]);
  if (at === -1) return false;
  const rose = numbers[1]![at]! > numbers[0]![at]!;
  if (rose) return HIGHER_IS_EASIER.test(shape);
  return LOWER_IS_EASIER.test(shape) || (SETTINGS_FILE.test(file) && SETTING_BAR.test(shape));
};

/** What `expect` looks at, to compare two checks of the same thing. */
const subject = (line: string) => line.slice(0, line.search(/\)\.(?:not\.)?to[A-Z]/u));
const isLooser = (before: string, after: string) =>
  EXACT.test(before) &&
  !LOOSE.test(before) &&
  LOOSE.test(after) &&
  subject(before) === subject(after);

interface FileDiff {
  readonly file: string;
  readonly isNew: boolean;
  readonly removed: Array<string>;
  readonly added: Array<string>;
}

const readDiff = (diff: string) => {
  const files: Array<FileDiff> = [];
  let inHunk = false;
  let name = "";
  let isNew = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk && line.startsWith("--- ")) {
      name = line.slice(6);
      isNew = line === "--- /dev/null";
    } else if (!inHunk && line.startsWith("+++ ")) {
      files.push({
        file: line === "+++ /dev/null" ? name : line.slice(6),
        isNew,
        removed: [],
        added: [],
      });
    } else if (inHunk) {
      const text = plain(line.slice(1));
      if (text === "") continue;
      if (line.startsWith("-")) files.at(-1)?.removed.push(text);
      if (line.startsWith("+")) files.at(-1)?.added.push(text);
    }
  }
  return files;
};

const without = (lines: ReadonlyArray<string>, others: ReadonlyArray<string>) => {
  const left = [...others];
  return lines.filter((line) => {
    const at = left.indexOf(line);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
};

const easierIn = ({ file, removed, added }: FileDiff) => {
  const found: Array<{ readonly kind: Kind; readonly line: string }> = [];
  const note = (kind: Kind, line: string) => found.push({ kind, line: line.slice(0, 200) });
  const change = (from: string, to: string) => `${from} → ${to}`;
  const fewer = (pattern: RegExp) => {
    const gone = removed.filter((line) => pattern.test(line));
    return gone.length > added.filter((line) => pattern.test(line)).length ? gone : [];
  };

  const skipped = added.find((line) => SKIPPED.test(line));
  if (skipped !== undefined) note("skipped", skipped);
  for (const line of removed) {
    const lower = added.find((other) => isLowerBar(file, line, other));
    if (lower !== undefined) note("bar-lowered", change(line, lower));
  }
  const judge = added.find((line) => JUDGE.test(line));
  if (judge !== undefined) note("judge-added", judge);
  const cases = CASE_FILE.test(file)
    ? removed.length > added.length
      ? removed
      : []
    : fewer(CASE_START);
  if (cases[0] !== undefined) note("cases-removed", cases[0]);
  else {
    const checks = fewer(CHECK);
    if (checks[0] !== undefined) note("checks-removed", checks[0]);
  }
  if (found.length === 0) {
    for (const line of removed) {
      const looser = added.find((other) => isLooser(line, other));
      if (looser === undefined) continue;
      note("expected-changed", change(line, looser));
      break;
    }
  }
  if (found.length === 0 && GRADER_FILE.test(file)) {
    const line = added[0] ?? removed[0];
    if (line !== undefined) note("grader-changed", line);
  }
  return found.map((entry) => ({ file, ...entry }));
};

const SHOWN = 20;

/** What makes tests easier to pass. Unread changes are left out; new files show moved tests. */
export const easierTests = (diff: string): ReadonlyArray<GoalEasierTest> => {
  const files = readDiff(diff).map((entry) => ({
    ...entry,
    removed: without(entry.removed, entry.added),
    added: without(entry.added, entry.removed),
  }));
  let arrived = files.flatMap(({ added }) => added);
  return files
    .filter(({ isNew }) => !isNew)
    .flatMap((entry) => {
      // Its own new lines are still compared with what it lost.
      const elsewhere = without(arrived, entry.added);
      const removed = without(entry.removed, elsewhere);
      arrived = without(arrived, without(entry.removed, removed));
      return easierIn({ ...entry, removed });
    })
    .slice(0, SHOWN);
};
