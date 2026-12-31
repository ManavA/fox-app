import type { TaughtTask } from "@t3tools/contracts/taughtTasks";
import { expect, it } from "vite-plus/test";

import {
  addField,
  changeStep,
  moveItem,
  proposeTitle,
  removeField,
  removeItem,
  shownText,
  skillName,
  writtenText,
} from "./taskEdits";
import { reportTask } from "./taskSamples.testkit";

const ids = (task: TaughtTask) =>
  task.items.map((item) => (item.do === "each" ? item.steps.map(({ id }) => id) : item.id));

it("moves a step within its own list only", () => {
  expect(ids(reportTask)).toEqual(["s1", "s2", "s3", ["s4", "s5"], "s6"]);
  expect(ids(moveItem(reportTask, "s1", 2))).toEqual(["s2", "s3", "s1", ["s4", "s5"], "s6"]);
  expect(ids(moveItem(reportTask, "s5", -3))).toEqual(["s1", "s2", "s3", ["s5", "s4"], "s6"]);
});

it("drops a loop with its last step and a value with its last use", () => {
  const short = removeItem(removeItem(reportTask, "s4"), "s5");
  expect(ids(short)).toEqual(["s1", "s2", "s3", "s6"]);
  expect(removeItem(reportTask, "s2").fields.map(({ id }) => id)).toEqual(["name"]);
});

it("turns a text into a value and back", () => {
  const plain = changeStep(reportTask, "s2", { text: "Sales" });
  const step = plain.items[1]!;
  if (step.do === "each") throw new Error("not a step");
  const asked = addField(plain, step);
  expect(asked.items[1]).toMatchObject({ text: "{{value2}}" });
  expect(asked.fields.at(-1)).toMatchObject({ id: "value2", name: "From", value: "Sales" });
  expect(removeField(asked, asked.fields.at(-1)!)).toEqual(plain);
});

it("shows values by name and reads them back", () => {
  const text = "{{name}} until {{month}}";
  expect(shownText(reportTask, text)).toBe("[File name] until [Month]");
  expect(writtenText(reportTask, text, "[Month], [File name] [draft]")).toBe(
    "{{month}}, {{name}} [draft]",
  );
  expect(writtenText(reportTask, "{{copy1}} {{copy2}}", "[copied text] and [copied text]")).toBe(
    "{{copy1}} and {{copy2}}",
  );
});

it("makes a skill name of any title", () => {
  expect(skillName("Monatsbericht für Größe 3!")).toBe("monatsbericht-fur-grosse-3");
  expect(skillName("  ")).toBe("");
});

it("proposes a name from the steps", () => {
  const [exportStep, , , orders] = reportTask.items;
  expect(proposeTitle(reportTask)).toBe("Export sales report");
  const without = { ...reportTask, fields: [] };
  expect(proposeTitle(without)).toBe("Export orders");
  expect(proposeTitle({ ...without, items: [exportStep!] })).toBe("Export ledger");
  expect(proposeTitle({ ...without, items: [orders!] })).toBe("Orders");
  expect(proposeTitle({ ...without, items: [] })).toBe("");
});
