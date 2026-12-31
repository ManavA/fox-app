import type { TaskField, TaskItem, TaskStep, TaughtTask } from "@t3tools/contracts/taughtTasks";
import { marksIn, showMarks } from "@t3tools/shared/taughtTaskWords";

const eachStep = (task: TaughtTask, change: (step: TaskStep) => TaskStep): TaughtTask => ({
  ...task,
  items: task.items.map((item): TaskItem =>
    item.do === "each" ? { ...item, steps: item.steps.map(change) } : change(item),
  ),
});

const lists = (task: TaughtTask, change: (list: ReadonlyArray<TaskItem>) => Array<TaskItem>) => ({
  ...task,
  items: change(task.items).map((item): TaskItem =>
    item.do === "each" ? { ...item, steps: change(item.steps) as Array<TaskStep> } : item,
  ),
});

/** Moves a step within its own list, so a step of a loop stays in the loop. */
export const moveItem = (task: TaughtTask, id: string, by: number): TaughtTask =>
  lists(task, (list) => {
    const from = list.findIndex((item) => item.id === id);
    const next = [...list];
    const [moved] = from === -1 ? [] : next.splice(from, 1);
    if (moved !== undefined) next.splice(Math.max(0, from + by), 0, moved);
    return next;
  });

const usedMarks = (task: TaughtTask) =>
  new Set(
    task.items.flatMap((item) => [
      ...(item.do === "each" && item.over.kind !== "rows" ? [item.over.field] : []),
      ...marksIn(JSON.stringify(item)),
    ]),
  );

const withoutUnusedFields = (task: TaughtTask): TaughtTask => {
  const used = usedMarks(task);
  return { ...task, fields: task.fields.filter(({ id }) => used.has(id)) };
};

export const removeItem = (task: TaughtTask, id: string): TaughtTask => {
  const next = lists(task, (list) => list.filter((item) => item.id !== id));
  return withoutUnusedFields({
    ...next,
    items: next.items.filter((item) => item.do !== "each" || item.steps.length > 0),
  });
};

export const changeStep = (task: TaughtTask, id: string, change: Partial<TaskStep>): TaughtTask =>
  withoutUnusedFields(eachStep(task, (step) => (step.id === id ? { ...step, ...change } : step)));

const FIELD_WORDS = /\[([^\]]+)\]/gu;

/** The text of a step as a person reads it, with field names instead of marks. */
export const shownText = (task: TaughtTask, text: string) => showMarks(task)(text);

/** Turns names in brackets back to marks. A name that no field has stays as it was written. */
export const writtenText = (task: TaughtTask, before: string, shown: string) => {
  const show = showMarks(task);
  const left = [...marksIn(before), ...task.fields.map(({ id }) => id)];
  return shown.replaceAll(FIELD_WORDS, (whole) => {
    const at = left.findIndex((mark) => show(`{{${mark}}}`) === whole);
    if (at === -1) return whole;
    const [mark] = marksIn(before).length > at ? left.splice(at, 1) : [left[at]];
    return `{{${mark}}}`;
  });
};

/** The whole text of a step becomes a value that can differ in each run. */
export const addField = (task: TaughtTask, step: TaskStep): TaughtTask => {
  const value = step.text ?? "";
  const ids = new Set(task.fields.map(({ id }) => id));
  let number = task.fields.length + 1;
  while (ids.has(`value${number}`)) number += 1;
  const id = `value${number}`;
  const name = step.control?.name || `Value ${number}`;
  const field: TaskField = { id, name, kind: "text", value };
  return {
    ...changeStep({ ...task, fields: [...task.fields, field] }, step.id, { text: `{{${id}}}` }),
  };
};

export const changeField = (task: TaughtTask, id: string, change: Partial<TaskField>) => ({
  ...task,
  fields: task.fields.map((field) => (field.id === id ? { ...field, ...change } : field)),
});

/** The value of the recording goes back into the steps. */
export const removeField = (task: TaughtTask, { id, value }: TaskField): TaughtTask => {
  const back = (text: string) => text.replaceAll(`{{${id}}}`, value);
  const next = eachStep(task, (step) => ({
    ...step,
    window: back(step.window),
    ...(step.text === undefined ? {} : { text: back(step.text) }),
    ...(step.path === undefined ? {} : { path: step.path.map(back) }),
    ...(step.control === undefined
      ? {}
      : { control: { ...step.control, name: back(step.control.name) } }),
  }));
  return { ...next, fields: next.fields.filter((field) => field.id !== id) };
};

export const isLoopField = (task: TaughtTask, id: string) =>
  task.items.some(
    (item) => item.do === "each" && item.over.kind !== "rows" && item.over.field === id,
  );

export const countSteps = (task: TaughtTask) =>
  task.items.reduce((count, item) => count + (item.do === "each" ? item.steps.length : 1), 0);

/** Buttons that say nothing about what a task is for. */
const COMMON = new Set(
  `ok okay yes no done next back continue cancel close open new add edit select choose apply save
  save_as file menu more options settings start begin go`
    .split(/\s+/u)
    .map((word) => word.replace("_", " ")),
);

/** "Export sales report": the first telling button or menu, and the file, table or window for it. */
export const proposeTitle = (task: TaughtTask) => {
  const plain = (text: string) =>
    text
      .replaceAll(/\{\{[^}]*\}\}|\d[\d./:-]*/gu, " ")
      .replaceAll(/\.{3}|…|["[\]{}]/gu, " ")
      .replaceAll(/\s+/gu, " ")
      .trim();
  const steps = task.items.flatMap((item) => (item.do === "each" ? item.steps : [item]));
  const pressed = steps.flatMap((step) => {
    const name =
      step.do === "menu"
        ? step.path?.at(-1)
        : step.do === "click" && /^(?:button|menuitem|link)$/u.test(step.control?.role ?? "")
          ? step.control?.name
          : undefined;
    const said = plain(name ?? "");
    return said === "" || COMMON.has(said.toLowerCase()) ? [] : [{ said, step }];
  });
  const [action] = pressed;
  const [first] = steps;
  const fileName = task.fields.find(
    ({ name, kind }) => kind === "file" || (kind === "text" && /\bfile|save as/iu.test(name)),
  )?.value;
  const file = plain((fileName?.split("/").at(-1) ?? "").replace(/\.[a-z0-9]{1,5}$/iu, ""));
  const loop = task.items.find((item) => item.do === "each");
  const rows = loop?.over.kind === "rows" ? plain(loop.over.table.name) : "";
  const place = action?.step ?? first;
  const thing = [file, rows, plain(place?.window ?? ""), place?.app.name ?? ""].find(
    (text) => text !== "" && text.toLowerCase() !== action?.said.toLowerCase(),
  );
  const words =
    action === undefined
      ? (thing ?? "")
      : action.said.includes(" ") || thing === undefined
        ? action.said
        : `${action.said} ${thing.slice(0, 1).toLowerCase()}${thing.slice(1)}`;
  return words.slice(0, 64).trim();
};

/** Skills have plain names; people write whatever they like. */
export const skillName = (title: string) =>
  title
    .normalize("NFKD")
    .replaceAll("ß", "ss")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .slice(0, 64)
    .replaceAll(/^-+|-+$/gu, "");
