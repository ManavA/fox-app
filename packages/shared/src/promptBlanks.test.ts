import { expect, it } from "vite-plus/test";

import { fillPromptBlanks, promptBlanks, toPromptName } from "./promptBlanks.ts";

it("asks for each blank once and leaves code braces alone", () => {
  const text = "Check {file} and {test name}, then {file} again: ${value} {{x}} {a: 1} f{x}";
  expect(promptBlanks(text)).toEqual(["file", "test name"]);
  expect(fillPromptBlanks(text, { file: "a$&.ts", "test name": "" })).toBe(
    "Check a$&.ts and {test name}, then a$&.ts again: ${value} {{x}} {a: 1} f{x}",
  );
});

it("leaves a blank without an answer even when it is called like a built-in", () => {
  expect(fillPromptBlanks("Fix {constructor} and {toString}", {})).toBe(
    "Fix {constructor} and {toString}",
  );
});

it("makes a name that can follow a slash", () => {
  expect(toPromptName("  Fix the tests! ")).toBe("fix-the-tests");
  expect(toPromptName("Prüfe Öffnen")).toBe("prüfe-öffnen");
  expect(toPromptName("../../etc")).toBe("etc");
  expect(toPromptName("!!!")).toBe("");
  expect(toPromptName(`${"a".repeat(63)} b`)).toBe("a".repeat(63));
});
