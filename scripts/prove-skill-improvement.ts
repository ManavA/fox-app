import * as NodeAssert from "node:assert";
import {
  improvementGate,
  type PairedTask,
} from "../apps/server/src/savedSkills/improvementGate.ts";
import { writerResult } from "../apps/server/src/savedSkills/improvementWriter.ts";

const examSize = 12;
const limits = { candidate: 1, examSize };
const compare = (baseline: boolean, candidate: boolean): PairedTask => ({
  baseline: baseline ? "passed" : "failed",
  candidate: candidate ? "passed" : "failed",
});
const tasks = Array.from({ length: examSize }, (_, index) => index);
const run = (skill: number, task: number) => task < skill;
const child = (skill: number, unseen: readonly number[]) =>
  improvementGate(
    unseen.map((task) => compare(run(0, task), run(skill, task))),
    limits,
  ) === "kept";

NodeAssert.strict.equal(child(examSize, tasks), true);
let seed = 41;
const draw = () => {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
  return seed < 0x80000000;
};
const equal = Array.from({ length: 100 }, () =>
  improvementGate(
    tasks.map(() => compare(draw(), draw())),
    limits,
  ),
).filter((verdict) => verdict === "not-proven").length;
NodeAssert.strict.ok(equal >= 95, `Only ${equal} equal candidates were inconclusive`);

const loss = compare(true, false);
NodeAssert.strict.equal(
  improvementGate([compare(false, true), compare(false, true), { ...loss, repeat: loss }], limits),
  "refused",
);

const writer = writerResult(
  tasks.map((_, index) => {
    const unseen = tasks.map((task) => task + (index + 1) * examSize);
    return {
      fresh: true,
      baseline: child(examSize - 1, unseen),
      challenger: child((index + 2) * examSize, unseen),
    };
  }),
  2,
);
NodeAssert.strict.equal(writer.verdict, "kept");
NodeAssert.strict.ok(writer.candidate > writer.baseline);
process.stdout.write(
  `Better kept. Equal not proven ${equal}/100. Regression refused. Writer ${writer.baseline}/${writer.total} → ${writer.candidate}/${writer.total}.\n`,
);
