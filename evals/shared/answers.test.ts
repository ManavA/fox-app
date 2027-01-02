// An eval script, not server code: it reads files directly.
// oxlint-disable effecttsgo/node-builtin-import
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { hashFiles, openAnswers } from "./answers.ts";

interface Row {
  readonly id: string;
  readonly pass?: boolean;
  readonly error?: string;
}
const open = (directory: string, model = "small") =>
  openAnswers<Row>({ directory, settings: { model }, keyOf: (row) => row.id });

it("gives back the paid answers of a run that stopped, and asks failed ones again", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "eval-answers-"));
  const first = open(directory);
  expect(first.take("a")).toBeUndefined();
  first.add({ id: "a", pass: true });
  first.add({ id: "a", pass: false });
  first.add({ id: "b", error: "rate limit" });
  NodeFS.appendFileSync(NodePath.join(directory, "answers.jsonl"), '{"id":"c","pa');

  const again = open(directory);
  expect(again.kept).toBe(2);
  expect([again.take("a"), again.take("a"), again.take("a")]).toEqual([
    { id: "a", pass: true },
    { id: "a", pass: false },
    undefined,
  ]);
  expect([again.take("b"), again.take("c")]).toEqual([undefined, undefined]);
  again.add({ id: "c", pass: true });
  expect(open(directory).take("c")).toEqual({ id: "c", pass: true });

  expect(() => open(directory, "large")).toThrow("another run");
  NodeFS.rmSync(directory, { recursive: true });
});

it("tells a corrected grader from the one that gave the kept grades", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "eval-hash-"));
  const grader = NodePath.join(directory, "grade.ts");
  NodeFS.writeFileSync(grader, "strict");
  const before = hashFiles([grader]);
  expect(hashFiles([grader])).toBe(before);
  NodeFS.writeFileSync(grader, "corrected");
  expect(hashFiles([grader])).not.toBe(before);
  NodeFS.rmSync(directory, { recursive: true });
});
