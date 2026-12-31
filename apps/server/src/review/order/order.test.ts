import { describe, expect, it } from "vite-plus/test";

import type { Facts } from "./facts.ts";
import { findRenames } from "./mechanical.ts";
import { buildParts, partPatch } from "./parts.ts";
import { type ChangedRun, parsePatch } from "./patch.ts";
import { rankParts } from "./rank.ts";
import { readSource } from "./source.ts";

/** Line runs between two texts, enough for texts this short. */
function runsBetween(before: string, after: string): ReadonlyArray<ChangedRun> {
  const a = before === "" ? [] : before.replace(/\n$/, "").split("\n");
  const b = after === "" ? [] : after.replace(/\n$/, "").split("\n");
  const lengths = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i]![j] =
        a[i] === b[j]
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const runs: Array<ChangedRun> = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const [fromI, fromJ] = [i, j];
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) break;
      if (j >= b.length || (i < a.length && lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) i++;
      else j++;
    }
    runs.push({
      oldStart: fromI + 1,
      oldLines: a.slice(fromI, i),
      newStart: fromJ + 1,
      newLines: b.slice(fromJ, j),
    });
  }
  return runs;
}

const NO_FACTS: Facts = { graph: { source: "text" }, names: null, related: new Map() };

function review(
  files: Readonly<Record<string, readonly [before: string, after: string]>>,
  facts: Facts = NO_FACTS,
) {
  const sources = Object.entries(files).map(([path, [before, after]]) =>
    readSource(
      {
        path,
        previousPath: null,
        status: before === "" ? "added" : after === "" ? "deleted" : "changed",
        oldBlob: null,
        newBlob: null,
        binary: false,
        submodule: false,
        modeChanged: false,
        symlink: false,
        executable: false,
        runs: runsBetween(before, after),
      },
      before,
      after,
    ),
  );
  return rankParts(buildParts(sources, findRenames(sources)), facts);
}

const groups = (parts: ReturnType<typeof review>) =>
  parts.map(({ part, group }) => `${group} ${part.source.file.path} ${part.kind}`);
const reasons = (parts: ReturnType<typeof review>) =>
  parts.flatMap((entry) => entry.reasons.map(({ kind }) => kind));

const CLAMP = `export function clamp(value: number, limit: number) {
  if (value > limit) return limit;
  return value;
}
`;

describe("mechanical parts", () => {
  it("folds a function that moved to another file with equal text", () => {
    const parts = review({
      "src/a.ts": [`const one = 1;\n\n${CLAMP}`, "const one = 1;\n"],
      "src/b.ts": ["const two = 2;\n", `const two = 2;\n\n${CLAMP}`],
    });
    expect(new Set(groups(parts))).toEqual(
      new Set([
        "mechanical src/a.ts moved",
        "mechanical src/b.ts moved",
        "mechanical src/a.ts format",
        "mechanical src/b.ts format",
      ]),
    );
  });

  it("shows a moved function when one character differs", () => {
    const parts = review({
      "src/a.ts": [CLAMP, ""],
      "src/b.ts": ["", CLAMP.replace(">", ">=")],
    });
    expect(parts.filter(({ group }) => group === "mechanical")).toEqual([]);
  });

  it("shows statements that swapped places", () => {
    const parts = review({
      "src/a.ts": [
        "function go() {\n  save();\n  close();\n}\n",
        "function go() {\n  close();\n  save();\n}\n",
      ],
    });
    expect(parts.filter(({ group }) => group === "mechanical")).toEqual([]);
  });

  it("folds a rename that it can repeat", () => {
    const after = CLAMP.replace("clamp", "clampTo");
    const parts = review({
      "src/a.ts": [CLAMP, after],
      "src/b.ts": [
        'import { clamp } from "./a";\nshow(clamp(3, 2));\n',
        'import { clampTo } from "./a";\nshow(clampTo(3, 2));\n',
      ],
    });
    expect(groups(parts)).toEqual(["mechanical src/a.ts renamed", "mechanical src/b.ts renamed"]);
    expect(parts[0]!.part.mechanical?.proof).toBe("clamp → clampTo");
  });

  it.each([
    ["another call", "show(clamp(3, 2));\n", "show(other(3, 2));\n"],
    ["a property", "show(math.min(1, 2));\n", "show(math.max(1, 2));\n"],
    ["a second difference", "const a = 1;\nshow(a, 1);\n", "const b = 1;\nshow(b, 2);\n"],
    [
      "a key of the result",
      "const total = sum();\nsend({ total });\n",
      "const all = sum();\nsend({ all });\n",
    ],
    ["a name in a string", 'const id = 1;\nlog("id");\n', 'const key = 1;\nlog("key");\n'],
  ])("shows %s", (_name, before, after) => {
    const parts = review({ "src/a.ts": [before, after] });
    expect(parts.some(({ group, part }) => group !== "mechanical" && part.additions > 0)).toBe(
      true,
    );
  });

  it.each([
    ["other line breaks", "call(one, two);\n", "call(\n  one,\n  two,\n);\n", true],
    ["a line break that ends the return", "return value;\n", "return\n  value;\n", false],
    ["spaces in a string", 'say("a b");\n', 'say("a  b");\n', false],
    ["a template that spans lines", "const a = `x\n  y`;\n", "const a = `x\n    y`;\n", false],
    ["a hole in an array", "f([1, ,]);\n", "f([1, ]);\n", false],
  ])("judges %s", (_name, before, after, mechanical) => {
    const parts = review({ "src/a.ts": [before, after] });
    expect(parts.every(({ group }) => group === "mechanical")).toBe(mechanical);
  });

  it("never folds a change of indentation in Python", () => {
    const parts = review({
      "a.py": ["if ready:\n    go()\nstop()\n", "if ready:\n    go()\n    stop()\n"],
    });
    expect(groups(parts)).toEqual(["other a.py behaviour"]);
  });

  it("folds a lock file only beside its manifest", () => {
    expect(groups(review({ "pnpm-lock.yaml": ["a: 1\n", "a: 2\n"] }))).toEqual([
      "other pnpm-lock.yaml generated",
    ]);
    expect(
      groups(
        review({
          "pnpm-lock.yaml": ["a: 1\n", "a: 2\n"],
          "package.json": ['{ "a": "1" }\n', '{ "a": "2" }\n'],
        }),
      ),
    ).toContain("mechanical pnpm-lock.yaml generated");
  });
});

describe("the order", () => {
  it.each([
    ["comparison", "if (at < end) next();", "if (at <= end) next();"],
    ["check-removed", "if (!ready) return;\n  go();", "go();"],
    ["value-changed", "const wait = retry ?? 3;", "const wait = retry ?? 30;"],
    ["call-changed", "save(draft);", "send(draft);"],
  ])("puts %s first with its reason", (reason, before, after) => {
    const wrap = (body: string) => `export function step(at: number) {\n  ${body}\n}\n`;
    const parts = review({
      "src/a.ts": ["", "export const helper = () => 1;\n"],
      "src/z.ts": [wrap(before), wrap(after)],
    });
    expect(parts[0]!.part.source.file.path).toBe("src/z.ts");
    expect(parts[0]!.group).toBe("first");
    expect(reasons(parts)).toContain(reason);
  });

  it("puts call sites under the changed interface and names the callers left alone", () => {
    const parts = review(
      {
        "src/a.ts": [CLAMP, CLAMP.replace("limit: number", "limit: number, low: number")],
        "src/b.ts": ["show(clamp(3, 2));\n", "show(clamp(3, 2, 0));\n"],
      },
      {
        graph: {
          source: "check",
          callers: { version: 1, untouched: [{ path: "src/c.ts", line: 4, targets: ["clamp"] }] },
        },
        names: null,
        related: new Map(),
      },
    );
    expect(groups(parts)).toEqual(["first src/a.ts signature", "follows src/b.ts behaviour"]);
    expect(parts[1]!.follows).toBe(parts[0]!.part.id);
    expect(parts[0]!.untouchedCallers).toEqual([{ path: "src/c.ts", line: 4, certain: true }]);
  });

  it("keeps the id of a part when only another part changes", () => {
    const gap = "\n".repeat(20);
    const before = `${CLAMP}${gap}function b() {\n  return 1;\n}\n`;
    const once = before.replace("return 1", "return 2");
    const twice = `// note\n${once}`;
    const id = (after: string) =>
      review({ "src/a.ts": [before, after] }).find(({ part }) => part.symbol === "b")!.part.id;
    expect(id(twice)).toBe(id(once));
  });
});

it("writes a part as a patch that reads back the same", () => {
  const [entry] = review({ "src/a b.ts": [CLAMP, CLAMP.replace("> limit", ">= limit")] });
  const { patch } = partPatch(entry!.part);
  const [file] = parsePatch(patch);
  expect(file!.path).toBe("src/a b.ts");
  expect(file!.runs).toEqual(entry!.part.runs);
});
