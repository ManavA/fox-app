import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ProcessRunner } from "../processRunner.ts";
import { trialCommand } from "./improvementSandbox.ts";

const ExamCandidate = Schema.Struct({
  id: Schema.String,
  root: Schema.String,
  baseline: Schema.String,
  solution: Schema.String,
  test: Schema.String,
  prompt: Schema.String,
  editable: Schema.Array(Schema.String),
  protectedTests: Schema.optionalKey(Schema.Array(Schema.String)),
  finishedAt: Schema.Number,
});
export type ExamCandidate = typeof ExamCandidate.Type;
export const ExamTask = Schema.Struct({ ...ExamCandidate.fields, hidden: Schema.Boolean });
export type ExamTask = typeof ExamTask.Type;

export const examTestPath = /(?:^|\/)[\w.-]+\.(?:test|spec)\.(?:js|cjs|mjs)$/u;
export const safePath = /^[\w-][\w./-]*$/u;
const sourcePath = /\.(?:js|mjs|cjs|ts|mts|cts|jsx|tsx)$/u;
export const protectedPath =
  /(?:^|\/)(?:tests?|specs?|fixtures|__tests__|__fixtures__)(?:\/|$)|\.(?:test|spec|config)\.[^/]+$/u;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export const examGit = Effect.fn("SkillImprovement.examGit")(function* (
  runner: ProcessRunner["Service"],
  platform: "linux" | "darwin",
  cwd: string,
  args: readonly string[],
) {
  const result = yield* runner
    .run({
      ...trialCommand(platform, { kind: "git", cwd }, [
        "git",
        "-c",
        "core.fsmonitor=false",
        "--no-optional-locks",
        ...args,
      ]),
      cwd,
      timeout: "5 seconds",
      maxOutputBytes: 65_536,
      outputMode: "truncate",
    })
    .pipe(Effect.option);
  if (Option.isSome(result) && result.value.code === 0 && !result.value.stdoutTruncated) {
    return result.value.stdout;
  }
});

export const discoverExamCandidates = Effect.fn("SkillImprovement.discoverExam")(function* (
  runner: ProcessRunner["Service"],
  platform: "linux" | "darwin",
  root: string,
  head: string,
) {
  if (!oid.test(head)) return [];
  const git = (args: readonly string[]) => examGit(runner, platform, root, args);
  const history = yield* git([
    "log",
    "--first-parent",
    "--max-count=48",
    "--format=%H%x00%P%x00%ct%x00%s",
    head,
    "--",
  ]);
  const candidates: ExamCandidate[] = [];
  for (const line of history?.trimEnd().split("\n") ?? []) {
    if (candidates.length === 24) break;
    const [solution = "", parents = "", date = "", subject = ""] = line.split("\0");
    const baseline = parents.split(" ")[0] ?? "";
    const finishedAt = Number(date) * 1000;
    const prompt = scrubPersonalText(subject).trim();
    if (!oid.test(solution) || !oid.test(baseline) || !finishedAt || !prompt) continue;
    const diff = yield* git([
      "diff",
      "--name-status",
      "--no-renames",
      "-z",
      baseline,
      solution,
      "--",
    ]);
    if (!diff) continue;
    const fields = diff.trimEnd().split("\0").slice(0, -1);
    const tests: string[] = [];
    const editable: string[] = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const status = fields[index];
      const file = fields[index + 1]!;
      if (!safePath.test(file) || file.split("/").some((part) => part.startsWith("."))) break;
      if (status === "A" && examTestPath.test(file)) tests.push(file);
      else if (
        (status === "M" || status === "A") &&
        sourcePath.test(file) &&
        !protectedPath.test(file)
      ) {
        editable.push(file);
      } else break;
    }
    if (
      tests.length !== 1 ||
      editable.length === 0 ||
      fields.length !== (editable.length + 1) * 2
    ) {
      continue;
    }
    const tree = yield* git(["ls-tree", "-r", "--name-only", "-z", baseline, "--"]);
    if (tree === undefined) continue;
    const protectedTests = tree
      .split("\0")
      .filter((file) => safePath.test(file) && examTestPath.test(file));
    if (protectedTests.length > 8) continue;
    candidates.push({
      id: solution,
      root,
      baseline,
      solution,
      test: tests[0]!,
      prompt,
      editable,
      protectedTests,
      finishedAt,
    });
  }
  return candidates;
});

export const buildImprovementExam = Effect.fn("SkillImprovement.buildExam")(function* <E, R>(
  candidates: readonly ExamCandidate[],
  verify: (
    task: ExamCandidate,
    revision: "before" | "after",
    repetition: number,
  ) => Effect.Effect<"failed" | "passed" | "unavailable", E, R>,
) {
  const usable: ExamCandidate[] = [];
  candidate: for (const task of candidates) {
    for (let repetition = 1; repetition <= 3; repetition++) {
      if ((yield* verify(task, "before", repetition)) !== "failed") continue candidate;
      if ((yield* verify(task, "after", repetition)) !== "passed") continue candidate;
    }
    usable.push(task);
  }
  const ordered = usable.toSorted(
    (a, b) => a.finishedAt - b.finishedAt || a.id.localeCompare(b.id),
  );
  const split = ordered.length - Math.ceil(ordered.length / 3);
  return ordered.map((task, index) => ({ ...task, hidden: index >= split }));
});
