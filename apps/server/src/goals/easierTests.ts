import type { GoalEasierTest } from "@t3tools/contracts/goal";

type Kind = GoalEasierTest["kind"];

const CASE_FILE = /\.(?:jsonl|ndjson|csv|tsv)$/iu;
const DATA_FILE = /\.(?:json|jsonl|ndjson|csv|tsv|ya?ml)$/iu;
const GRADER_FILE =
  /(?:^|[/._-])(?:grad(?:e|er|ers|ing)|judge|rubric|scor(?:e|er|ers|ing))[^/]*$/iu;
const SKIPPED =
  /\b(?:it|test|describe|suite|context)(?:\.\w+)*\.(?:skip|only|todo)\b|\bx(?:it|describe|test)\s*\(|@(?:pytest\.mark\.(?:skip|xfail)|unittest\.skip|Disabled\b|Ignore\b)|#\[ignore|\bt\.Skip|\bXCTSkip|\.disabled\(/u;
const JUDGE = /llm-rubric|model-graded|\bllm[-_ ]?judge\b|\bjudge(?:Model|_model)?\s*[:=(]/iu;
const CASE_START =
  /^(?:(?:it|test)(?:\.\w+)*\s*\(|(?:async )?def test|func (?:\([^)]*\) )?[Tt]est|#\[(?:\w+::)?test\]|@Test\b)|^-?\s*"?(?:id|prompt|input)"?\s*:/u;
const CHECK = /\bexpect\s*\(|\bassert|\bXCTAssert|#expect|\.should\b|\bgrep -q/u;
const EXPECTED = /^"?(?:expected\w*|answer|output|want|value)"?\s*[:=]/iu;
const LOWER_IS_EASIER =
  /threshold|pass|\bmin|coverage|branches|functions|lines|statements|score|accuracy|recall|precision/iu;
const HIGHER_IS_EASIER = /\bmax|tolerance|budget|allowed|timeout|\bretries/iu;
const NUMBER = /(?<![\w.])\d+(?:\.\d+)?/gu;

const plain = (line: string) => line.trim().replace(/\s+/gu, " ");
const withoutNumbers = (line: string) => line.replace(NUMBER, "#");

const isLowerBar = (before: string, after: string) => {
  if (withoutNumbers(before) !== withoutNumbers(after)) return false;
  const numbers = [before, after].map((line) => (line.match(NUMBER) ?? []).map(Number));
  const at = numbers[0]!.findIndex((value, index) => value !== numbers[1]![index]);
  if (at === -1) return false;
  const rose = numbers[1]![at]! > numbers[0]![at]!;
  return rose ? HIGHER_IS_EASIER.test(before) : LOWER_IS_EASIER.test(before);
};

interface FileDiff {
  readonly file: string;
  readonly removed: Array<string>;
  readonly added: Array<string>;
}

const readDiff = (diff: string) => {
  const files: Array<FileDiff> = [];
  let inHunk = false;
  let name = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk && line.startsWith("--- ")) name = line.slice(6);
    else if (!inHunk && line.startsWith("+++ ")) {
      files.push({
        file: line === "+++ /dev/null" ? name : line.slice(6),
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

const easierIn = ({ file, removed: before, added: after }: FileDiff) => {
  const removed = without(before, after);
  const added = without(after, before);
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
    const lower = added.find((other) => isLowerBar(line, other));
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
    const pattern = DATA_FILE.test(file) ? EXPECTED : CHECK;
    const from = removed.find((line) => pattern.test(line));
    const to = added.find((line) => pattern.test(line));
    if (from !== undefined && to !== undefined) note("expected-changed", change(from, to));
  }
  if (found.length === 0 && GRADER_FILE.test(file)) {
    const line = added[0] ?? removed[0];
    if (line !== undefined) note("grader-changed", line);
  }
  return found.map((entry) => ({ file, ...entry }));
};

const SHOWN = 20;

/** What in a diff of tests makes them easier to pass. A change it cannot read is left out. */
export const easierTests = (diff: string): ReadonlyArray<GoalEasierTest> =>
  readDiff(diff).flatMap(easierIn).slice(0, SHOWN);
