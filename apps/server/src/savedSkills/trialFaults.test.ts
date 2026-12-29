import { expect, it } from "@effect/vitest";

import { possibleFaults, withFaults } from "./trialFaults.ts";

const change = (file: string, source: string) =>
  possibleFaults(file, source).map(({ kind, text }) => [kind, text]);

it("puts one realistic fault into code and leaves messages and imports alone", () => {
  expect(change("a.ts", "if (left <= right) take();")).toEqual([
    ["comparison", "if (left < right) take();"],
  ]);
  expect(change("a.ts", "const next = index + 1;")).toEqual([
    ["off-by-one", "const next = index;"],
  ]);
  expect(change("a.ts", "copy(source, target);")).toEqual([
    ["swapped-arguments", "copy(target, source);"],
  ]);
  expect(change("a.ts", "  await save();")).toEqual([["missing-await", "  save();"]]);
  expect(change("a.ts", "const limit = options.limit ?? 0;")).toEqual([
    ["default", "const limit = options.limit ?? 1;"],
  ]);
  expect(change("a.ts", 'const text = "a && b";\n// a && b\nimport { a } from "b";')).toEqual([]);
  expect(change("a.md", "a && b")).toEqual([]);
});

it("removes a whole guard in each language", () => {
  const guard = (file: string, source: string) =>
    possibleFaults(file, source).find(({ kind }) => kind === "removed-guard")?.text;
  expect(guard("a.ts", "if (!item) return;\nuse(item);")).toBe("use(item);");
  expect(guard("a.go", "if err != nil {\n\treturn err\n}\nrun()")).toBe("run()");
  expect(guard("a.rs", "if done { return; }\nrun();")).toBe("run();");
  expect(guard("a.py", "if not item:\n    return\nuse(item)")).toBe("use(item)");
  expect(guard("a.py", "if item:\n    return\nelse:\n    use(item)")).toBeUndefined();
});

it("stops where the file's own tests begin", () => {
  const source = "fn a() -> bool { x == y }\n#[cfg(test)]\nmod tests { fn b() { x == y } }";
  expect(possibleFaults("a.rs", source, 1)).toHaveLength(1);
});

it("removes a whole branch only where the code around it still reads", () => {
  const branches = (file: string, source: string) =>
    possibleFaults(file, source).filter(({ kind }) => kind === "removed-branch");
  const go = "func a() {\n\tif b {\n\t\tc()\n\t\td()\n\t}\n\te()\n}\n";
  expect(branches("a.go", go).map(({ text }) => text)).toEqual(["func a() {\n\te()\n}\n"]);
  expect(branches("a.go", go.replace("\t}\n\te()", "\t} else {\n\t\te()\n\t}"))).toEqual([]);
  const python = "def a():\n    if b:\n        c()\n        d()\n        e()\n    return 1\n";
  expect(branches("a.py", python).map(({ text }) => text)).toEqual(["def a():\n    return 1\n"]);
});

it("puts two faults into one file", () => {
  const go = "a\nif b {\n\tc()\n\td()\n}\ne\nif (x == 1) {\n\ty()\n}\nz\n";
  const [branch, comparison] = (["removed-branch", "comparison"] as const).map((kind) =>
    possibleFaults("a.go", go).find((fault) => fault.kind === kind)!,
  );
  expect(withFaults(go, [branch!, comparison!])).toBe("a\ne\nif (x != 1) {\n\ty()\n}\nz\n");
});
