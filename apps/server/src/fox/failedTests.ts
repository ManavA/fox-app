export interface FailedTest {
  readonly name: string;
  readonly path: string;
  readonly line: number;
}

// Vitest and Jest ("❯ src/a.test.ts:22:5", "at … (src/a.test.ts:22:5)"), Node, Rust, Go and pytest.
const PLACE =
  /(?:^|[\s(❯])((?:\.{0,2}\/)?(?:[\w@.-]+\/)*[\w@.-]*(?:test|spec|_test|tests?)[\w@.-]*\.[a-z]{1,4}|(?:\.\/)?(?:[\w.-]+\/)*tests?\/[\w./-]+\.[a-z]{1,4}):(\d+)/iu;
const NAME = /^\s*(?:FAIL|✗|×|✖|not ok \d+ -|--- FAIL:|FAILED)\s+(.+?)(?:\s+\d+(?:\.\d+)?m?s)?$/u;
const LIMIT = 5;

/** The tests a command printed as failed, each with the line it failed at. */
export function readFailedTests(output: string): FailedTest[] {
  const found = new Map<string, FailedTest>();
  let name = "";
  for (const line of output.replace(/\u001b\[[\d;]*m/gu, "").split("\n")) {
    const named = NAME.exec(line);
    if (named) name = named[1]!;
    const place = PLACE.exec(line);
    if (!place || name === "") continue;
    const path = place[1]!.replace(/^\.\//u, "");
    if (!found.has(path)) {
      const title = name.split(" > ").at(-1)!.trim();
      found.set(path, { name: title, path, line: Number(place[2]) });
    }
    if (found.size === LIMIT) break;
  }
  return [...found.values()];
}
