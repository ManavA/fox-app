import type { TestRunner } from "./trialChecks.ts";

/** A test that failed, with what it reported. */
export interface FailedTest {
  readonly name: string;
  readonly message: string;
}

const MAX_EXAMPLE_LINES = 60;
const setup =
  /^\s*(?:(?:beforeEach|beforeAll|afterEach)\(|(?:async )?def (?:setUp|setup_method|setup_module)\b|func TestMain\()/mu;

const clean = (text: string) =>
  text
    .replace(/\S*?[\w-]+(?:\.(?:test|spec)\.\w+|_test\.go|\/?test_\w+\.py|\.rs)(?::\d+)*:?/gu, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6)
    .join("\n")
    .slice(0, 400);

/** The failed tests in the output of one run, each once. */
export function failedTests(runner: TestRunner, output: string): readonly FailedTest[] {
  const text = output.replace(/\u001b\[[\d;]*m/gu, "");
  const found = new Map<string, string>();
  const add = (name: string, message: string) => {
    if (!found.has(name) || !found.get(name)) found.set(name, clean(message));
  };
  const after = (match: RegExpMatchArray, end: RegExp) => {
    const rest = text.slice(match.index! + match[0].length);
    return rest.slice(0, rest.search(end) >>> 0);
  };
  switch (runner) {
    case "vitest":
      for (const match of text.matchAll(/^\s*FAIL\s+(\S.*?)\s*$/gmu)) {
        const path = match[1]!.split(" > ");
        if (path.length < 2) continue;
        const rest = text.slice(match.index + match[0].length);
        add(
          path.at(-1)!,
          /^\s*(\w*Error: [^\n]*(?:\n(?!\s*\n)[^\n❯]*){0,3})/mu.exec(rest)?.[1] ?? "",
        );
      }
      break;
    case "jest":
      for (const match of text.matchAll(/^\s*● (.+)$/gmu)) {
        const name = match[1]!.split(" › ").at(-1)!.trim();
        const rest = after(match, /^\s*at /mu);
        add(
          name,
          rest
            .split("\n")
            .filter((line) => /Expected|Received|Error/u.test(line))
            .join("\n"),
        );
      }
      break;
    case "node":
      for (const match of text.matchAll(/^\s*not ok \d+ - (.+)$/gmu)) {
        const rest = after(match, /^\s*\.\.\.$/mu);
        const lines = rest.split("\n").filter((line) => /^\s*(?:expected|actual):/u.test(line));
        add(match[1]!.trim(), lines.join("\n"));
      }
      break;
    case "pytest":
      for (const match of text.matchAll(
        /^(?:FAILED|ERROR) \S+?::(\S+?)(?:\[.*?\])?(?: - (.*))?$/gmu,
      )) {
        add(match[1]!.split("::").at(-1)!, match[2] ?? "");
      }
      break;
    case "go":
      for (const match of text.matchAll(/^--- FAIL: (\w+).*$/gmu)) {
        add(match[1]!, after(match, /^\S/mu).replace(/^\s*--- .*$/gmu, ""));
      }
      break;
    case "cargo":
      for (const match of text.matchAll(/^test (\S+)(?: - should panic)? \.\.\. FAILED$/gmu)) {
        const at = text.indexOf(`---- ${match[1]} stdout ----`);
        const rest = at < 0 ? "" : text.slice(at).split("\n").slice(1, 12).join("\n");
        add(
          match[1]!.split("::").at(-1)!,
          rest.replace(/^thread .*$/gmu, "").replace(/^note: [\s\S]*/mu, ""),
        );
      }
      break;
    case "swift":
      break;
  }
  return [...found].map(([name, message]) => ({ name, message }));
}

const indentOf = (line: string) => /^\s*/u.exec(line)![0].length;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export interface Block {
  readonly begin: number;
  readonly end: number;
}

/** The end of the block that starts at a line, by its indent. */
function blockEnd(lines: readonly string[], begin: number) {
  const indent = indentOf(lines[begin]!);
  let last = begin;
  for (let index = begin + 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line.trim()) continue;
    if (indentOf(line) > indent) last = index;
    else if (indentOf(line) === indent && /^\s*[)\]}]/u.test(line)) last = index;
    else break;
    if (indentOf(line) === indent && !/^\s*[)\]}].*[{([,:]\s*$/u.test(line)) break;
  }
  return last + 1;
}

/** Where a test stands in its file. */
export function findTest(file: string, source: string, name: string): Block | undefined {
  const lines = source.split("\n");
  if (/\.[cm]?[jt]sx?$/u.test(file)) {
    const quoted = new RegExp(`["'\`]${escape(name)}["'\`]`, "u");
    const at = lines.findIndex((line) => quoted.test(line));
    if (at < 0) return;
    for (let begin = at; begin >= Math.max(0, at - 3); begin--) {
      if (/^\s*(?:it|test)\b[\w.]*[(<]/u.test(lines[begin]!)) {
        return { begin, end: blockEnd(lines, begin) };
      }
    }
    return;
  }
  const declared = new RegExp(`^\\s*(?:pub )?(?:async )?(?:def|func|fn) ${escape(name)}\\b`, "u");
  const at = lines.findIndex((line) => declared.test(line));
  if (at < 0) return;
  let begin = at;
  while (
    begin > 0 &&
    lines[begin - 1]!.trim() &&
    indentOf(lines[begin - 1]!) >= indentOf(lines[at]!)
  ) {
    // Only what belongs to the test: decorators, attributes and comments.
    if (/^\s*\}\s*$/u.test(lines[begin - 1]!)) break;
    begin--;
  }
  return { begin, end: blockEnd(lines, at) };
}

/** The file without some tests. `null` if no test is left. */
export function withoutTests(file: string, source: string, blocks: readonly Block[]) {
  const lines = source
    .split("\n")
    .filter((_, index) => !blocks.some(({ begin, end }) => index >= begin && index < end));
  const left = lines.join("\n");
  const any = /\.[cm]?[jt]sx?$/u.test(file)
    ? /^\s*(?:it|test)\b[\w.]*[(<]/mu
    : /^\s*(?:async )?def test_|^func Test|^\s*#\[(?:tokio::)?test\b/mu;
  return any.test(left) || file.endsWith(".rs") ? left : null;
}

/**
 * The code of a test with the helpers of its file that it uses. `undefined` if a reader could not
 * run it from this text: hidden set-up, a renamed import, or too much code.
 */
export function exampleOf(source: string, block: Block, name: string): string | undefined {
  if (setup.test(source)) return;
  const lines = source.split("\n");
  const indent = indentOf(lines[block.begin]!);
  const parts = new Map([[block.begin, lines.slice(block.begin, block.end)]]);
  const queue = [parts.get(block.begin)!];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const code = queue
      .shift()!
      .join("\n")
      .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/gu, "");
    for (const [word] of code.matchAll(/(?<![.\w])[A-Za-z_]\w*/gu)) {
      if (seen.has(word)) continue;
      seen.add(word);
      const renamed = `^\\s*(?:(?:from|import|use)\\b(?!.*\\* as ).*\\bas ${word}\\b|\\w+ as ${word},?$)`;
      if (new RegExp(renamed, "mu").test(source)) return;
      const helper = new RegExp(
        `^\\s*(?:export |pub )?(?:async )?(?:(?:function|class|def|func|fn|type|interface|struct|enum)\\s+${word}\\b|(?:const|let|var|static)\\s+[^=]*\\b${word}\\b[^=]*=|${word}(?:: \\w+)? = )`,
        "u",
      );
      const at = lines.findIndex(
        (line, index) =>
          (index < block.begin || index >= block.end) &&
          indentOf(line) <= indent &&
          helper.test(line),
      );
      if (at < 0 || parts.has(at)) continue;
      const part = lines.slice(at, blockEnd(lines, at));
      parts.set(at, part);
      queue.push(part);
    }
  }
  const all = [...parts].toSorted(([a], [b]) => a - b).map(([, part]) => part);
  if (all.reduce((sum, part) => sum + part.length, 0) > MAX_EXAMPLE_LINES) return;
  return all
    .map((part) => {
      const least = Math.min(...part.filter((line) => line.trim()).map(indentOf));
      return part.map((line) => line.slice(least)).join("\n");
    })
    .join("\n\n")
    .replace(/\s/u.test(name) ? /(?!)/u : new RegExp(`\\b${escape(name)}\\b`, "gu"), "example");
}

const inWords = (name: string) =>
  /\s/u.test(name)
    ? name
    : name
        .replace(/^(?:test_?|Test)/u, "")
        .replace(/([a-z\d])([A-Z])/gu, "$1 $2")
        .replaceAll("_", " ")
        .trim()
        .toLowerCase();

/** A report as a user would write it: what should happen, how to see it, and what comes out. */
export function symptomText(
  failures: ReadonlyArray<FailedTest & { readonly example: string }>,
): string {
  return [
    "Something in this project does not work as it should.",
    ...failures.map(({ name, message, example }) =>
      [
        `Expected: ${inWords(name)}`,
        "This code shows it:",
        "```",
        example,
        "```",
        ...(message ? [`It reports: ${message}`] : []),
      ].join("\n"),
    ),
    "There can be more than one cause, in more than one file. Find and fix them all. The examples are right.",
  ].join("\n\n");
}
