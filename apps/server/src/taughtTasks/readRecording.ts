import type {
  RecordedItem,
  TaskControl,
  TaskField,
  TaskItem,
  TaskLoop,
  TaskStep,
  TaughtTask,
} from "@t3tools/contracts/taughtTasks";

import { titleFits } from "./findControl.ts";
import { type Day, findDate } from "./taskDates.ts";

const LONGEST_ROUND = 30;
const LEAST_ROUNDS = 3;
const CLICKS_TOGETHER = 600;

type Draft = { -readonly [Key in keyof TaskStep]: TaskStep[Key] };

const sameControl = (one: TaskControl | undefined, other: TaskControl | undefined) =>
  JSON.stringify(one) === JSON.stringify(other);

/** A key, a card number or a token that a person pasted where a secret was not expected. */
export const looksSecret = (text: string) => {
  const plain = text.trim();
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/u.test(plain)) return true;
  if (/\b(?:sk|pk|rk|ghp|gho|ghs|xox[abp]|AKIA|AIza|glpat|eyJ)[-_A-Za-z0-9.]{14,}/u.test(plain))
    return true;
  const digits = plain.replaceAll(/[ -]/gu, "");
  if (/^\d{13,19}$/u.test(digits)) {
    const sum = [...digits].toReversed().reduce((all, digit, at) => {
      const value = Number(digit) * (at % 2 === 1 ? 2 : 1);
      return all + (value > 9 ? value - 9 : value);
    }, 0);
    return sum % 10 === 0;
  }
  return (
    /^[A-Za-z0-9+/_=-]{24,}$/u.test(plain) &&
    /\d/u.test(plain) &&
    /[a-z]/u.test(plain) &&
    /[A-Z]/u.test(plain)
  );
};

const HOLDS_TEXT: ReadonlySet<string> = new Set(["field", "choice", "slider"]);

const toSteps = (items: ReadonlyArray<RecordedItem>) => {
  const steps: Array<Draft & { at: number }> = [];
  let before = 0;
  for (const item of items) {
    const { app, control } = item;
    if (app === undefined || item.do === "skipped" || item.do === "full") continue;
    const last = steps.at(-1);
    const waited = Math.max(0, item.at - before);
    before = item.at;
    const base = {
      id: "",
      at: item.at,
      app,
      window: item.window ?? "",
      ...(control === undefined ? {} : { control }),
      ...(waited > 0 ? { waited } : {}),
    };
    const sameAsLast = last !== undefined && sameControl(last.control, control);
    const text = item.text ?? undefined;
    if (
      item.do === "secret" ||
      item.too_long === true ||
      ((item.do === "set" || item.do === "type" || item.do === "copy") &&
        (text === undefined || looksSecret(text)))
    ) {
      if (sameAsLast && last.do === "click") steps.pop();
      if (!(sameAsLast && last.do === "you")) steps.push({ ...base, do: "you" });
      continue;
    }
    if (item.do === "set" || item.do === "type" || item.do === "copy") {
      // The click only led there: to a field, or to a menu that was open for the choice.
      if (sameAsLast && last.do === "click" && HOLDS_TEXT.has(control?.role ?? "")) steps.pop();
      const previous = steps.at(-1);
      if (item.do === "set" && previous?.do === "set" && sameControl(previous.control, control)) {
        previous.text = text ?? "";
        continue;
      }
      const start = item.do === "copy" ? (item.value ?? "").indexOf(text ?? "") : -1;
      steps.push({
        ...base,
        do: item.do,
        text: text ?? "",
        ...(start < 0
          ? {}
          : {
              around: {
                before: (item.value ?? "").slice(0, start),
                after: (item.value ?? "").slice(start + (text ?? "").length),
              },
            }),
      });
      continue;
    }
    if (item.do === "click") {
      const count = item.count ?? 1;
      if (
        count > 1 &&
        sameAsLast &&
        last.do === "click" &&
        item.at - last.at < CLICKS_TOGETHER * count
      )
        steps.pop();
      steps.push({
        ...base,
        do: "click",
        ...(count > 1 ? { count } : {}),
        ...(item.button === undefined ? {} : { button: item.button }),
        ...(typeof item.checked === "boolean" ? { checked: item.checked } : {}),
      });
      continue;
    }
    if (item.do === "key") steps.push({ ...base, do: "key", keys: item.keys ?? "" });
    if (item.do === "menu") steps.push({ ...base, do: "menu", path: item.path ?? [] });
    if (item.do === "drag" && item.to !== undefined)
      steps.push({ ...base, do: "drag", to: item.to });
  }
  // Tab only led to the next field, and Fox goes there by itself.
  return steps
    .filter((step, at) => {
      const next = steps[at + 1];
      const leads = step.do === "key" && /^(?:shift\+)?tab$/u.test(step.keys ?? "");
      return !leads || !(next === undefined || next.do === "set" || next.do === "you");
    })
    .map(({ at: _, ...step }): Draft => step);
};

/** Text that came from a copy is read anew in each run. */
const linkCopies = (steps: ReadonlyArray<Draft>) => {
  const used = new Set<Draft>();
  const names = new Map<Draft, string>();
  steps.forEach((step, at) => {
    if ((step.do !== "set" && step.do !== "type") || step.text === undefined) return;
    const from = steps
      .slice(0, at)
      .findLast(
        ({ do: action, text }) =>
          action === "copy" &&
          text !== undefined &&
          text.trim() !== "" &&
          step.text?.includes(text),
      );
    if (from?.text === undefined) return;
    if (!names.has(from)) names.set(from, `copy${names.size + 1}`);
    used.add(from);
    step.text = step.text.replace(from.text, () => `{{${names.get(from)}}}`);
  });
  for (const [step, name] of names) step.text = name;
  return steps.filter((step) => step.do !== "copy" || used.has(step));
};

const inTable = (control: TaskControl | undefined) => control?.row !== undefined;

const nameIn = (control: TaskControl) => {
  if (!inTable(control)) return control.name;
  return control.role === "row" || control.row?.cells.includes(control.name) ? "*" : control.name;
};

/** What stays the same when a step is done again for another row or value. */
const shape = (step: Draft) => {
  const of = (control: TaskControl | undefined) =>
    control === undefined
      ? null
      : [control.role, nameIn(control), control.row?.table ?? null, inTable(control)];
  return JSON.stringify([
    step.do,
    step.app.id,
    of(step.control),
    of(step.to),
    step.keys,
    step.path,
    step.count,
    step.button,
    step.checked,
  ]);
};

interface Rounds {
  readonly at: number;
  readonly length: number;
  readonly count: number;
}

const varies = (rounds: ReadonlyArray<ReadonlyArray<Draft>>) =>
  new Set(
    rounds.map((round) =>
      JSON.stringify(
        round.map(({ control, to, text }) => [control?.row?.cells, to?.row?.cells, text]),
      ),
    ),
  ).size === rounds.length;

const roundsOf = (steps: ReadonlyArray<Draft>, { at, length, count }: Rounds) =>
  Array.from({ length: count }, (_, round) =>
    steps.slice(at + round * length, at + (round + 1) * length),
  );

const findRounds = (steps: ReadonlyArray<Draft>): Rounds | undefined => {
  const shapes = steps.map(shape);
  let best: Rounds | undefined;
  for (let length = 1; length <= Math.min(LONGEST_ROUND, steps.length / LEAST_ROUNDS); length++) {
    for (let at = 0; at + length * LEAST_ROUNDS <= steps.length; at++) {
      let same = 0;
      while (at + length + same < steps.length && shapes[at + same] === shapes[at + length + same])
        same++;
      const count = Math.floor(same / length) + 1;
      if (count < LEAST_ROUNDS || count * length <= (best?.count ?? 0) * (best?.length ?? 0))
        continue;
      const found = { at, length, count };
      if (varies(roundsOf(steps, found))) best = found;
    }
  }
  return best;
};

/** `before + value + after` for every round, with the same text around each value. */
const madeFrom = (texts: ReadonlyArray<string>, values: ReadonlyArray<string>) => {
  const [text = "", value = ""] = [texts[0], values[0]];
  if (value.trim() === "" || new Set(values).size < 2) return undefined;
  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
    const [before, after] = [text.slice(0, at), text.slice(at + value.length)];
    if (texts.every((each, round) => each === `${before}${values[round]}${after}`))
      return { before, after };
  }
  return undefined;
};

/** Every round reads its own copy, under the name that the first round gave it. */
const withCopiesOf = (first: ReadonlyArray<Draft>, round: ReadonlyArray<Draft>) => {
  const names = round.flatMap((step, at) =>
    step.do === "copy" ? [[step.text ?? "", first[at]?.text ?? ""] as const] : [],
  );
  return round.map((step): Draft => {
    if (step.text === undefined) return step;
    if (step.do === "copy")
      return { ...step, text: names.find(([own]) => own === step.text)?.[1] ?? step.text };
    return {
      ...step,
      text: names.reduce(
        (text, [own, name]) => text.replaceAll(`{{${own}}}`, `{{${name}}}`),
        step.text,
      ),
    };
  });
};

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

const toLoop = (
  recorded: ReadonlyArray<ReadonlyArray<Draft>>,
  fields: Array<TaskField>,
): TaskLoop | undefined => {
  const rounds = recorded.map((round) => withCopiesOf(recorded[0] ?? [], round));
  const [first = []] = rounds;
  const lead = first.findIndex(({ control }) => inTable(control));
  const rowsOf = (at: number, key: "control" | "to") =>
    rounds.map((round) => round[at]?.[key]?.row?.cells ?? []);
  const cells = lead === -1 ? [] : rowsOf(lead, "control");
  const width = Math.min(...cells.map((row) => row.length));
  const hasRows =
    lead !== -1 &&
    width > 0 &&
    new Set(cells.map((row) => JSON.stringify(row))).size === rounds.length;
  const sources: Array<{ readonly mark: string; readonly values: ReadonlyArray<string> }> = hasRows
    ? Array.from({ length: width }, (_, at) => ({
        mark: `{{row.${at + 1}}}`,
        values: cells.map((row) => row[at] ?? ""),
      }))
    : [];
  const unknown: Array<{ readonly name: string; readonly values: ReadonlyArray<string> }> = [];
  const bind = (texts: ReadonlyArray<string>, name: string) => {
    if (new Set(texts).size === 1) return texts[0] ?? "";
    for (const { mark, values } of sources) {
      const around = madeFrom(texts, values);
      if (around !== undefined) return `${around.before}${mark}${around.after}`;
    }
    const known = unknown.findIndex(({ values }) =>
      values.every((value, at) => value === texts[at]),
    );
    if (known === -1) unknown.push({ name, values: texts });
    return `{{new.${known === -1 ? unknown.length : known + 1}}}`;
  };
  const bindControl = (at: number, key: "control" | "to") => {
    const control = first[at]?.[key];
    if (control === undefined) return undefined;
    const all = rounds.map((round) => round[at]?.[key] ?? control);
    const row = control.row;
    if (row === undefined) return control;
    const each = rowsOf(at, key);
    const least = Math.min(...each.map((row) => row.length));
    return {
      ...control,
      name: bind(
        all.map(({ name }) => name),
        "Name",
      ),
      // The row's own name in the path changes too. The cells say which row it is.
      path: control.path.filter(({ role }) => role !== "row"),
      row: {
        ...row,
        cells: Array.from({ length: least }, (_, cell) => {
          const texts = each.map((row) => row[cell] ?? "");
          return new Set(texts).size === 1
            ? (texts[0] ?? "")
            : (sources.find(({ values }) => values.every((value, at) => value === texts[at]))
                ?.mark ?? "");
        }),
      },
    };
  };
  const steps = first.map((step, at): TaskStep => {
    const control = bindControl(at, "control");
    const to = bindControl(at, "to");
    const texts = rounds.map((round) => round[at]?.text ?? "");
    return {
      ...step,
      window: bindWindow(
        rounds.map((round) => round[at]?.window ?? ""),
        sources,
      ),
      ...(control === undefined ? {} : { control }),
      ...(to === undefined ? {} : { to }),
      ...(step.text === undefined || step.do === "copy"
        ? {}
        : { text: bind(texts, step.control?.name || "Text") }),
    };
  });
  const loop = { id: "", do: "each" as const };
  if (unknown.length === 0) {
    const step = first[lead];
    if (!hasRows || step?.control?.row === undefined) return undefined;
    const { control } = step;
    const at = control.path.findLastIndex(({ role }) => role === "row");
    const holder = control.path.slice(0, at === -1 ? control.path.length : at);
    const table = holder.findLast(({ role }) => ["table", "outline", "list"].includes(role));
    return {
      ...loop,
      over: {
        kind: "rows",
        app: step.app,
        window: step.window,
        table: {
          role: table?.role ?? "table",
          name: control.row?.table ?? "",
          path: table === undefined ? holder : holder.slice(0, holder.indexOf(table)),
          nth: 0,
        },
      },
      steps,
    };
  }
  const id = `list${fields.length + 1}`;
  const [only] = unknown;
  if (
    !hasRows &&
    unknown.length === 1 &&
    only?.values.every((value) => /^[/~].*\/[^/]+$/u.test(value))
  ) {
    const folders = new Set(only.values.map(folderOf));
    if (folders.size === 1) {
      const endings = new Set(only.values.map((value) => /\.[^./]+$/u.exec(value)?.[0] ?? ""));
      fields.push({
        id,
        name: "Folder",
        kind: "folder",
        value: folderOf(only.values[0] ?? ""),
      });
      return {
        ...loop,
        over: { kind: "files", field: id, ending: endings.size === 1 ? [...endings][0]! : "" },
        steps: remark(steps, () => "row.1"),
      };
    }
  }
  // What to do with a row is listed beside the row, so that another order changes nothing.
  const keys = hasRows ? sources.slice(0, 1) : [];
  fields.push({
    id,
    name: "List",
    kind: "list",
    value:
      cells.length === 0 && !hasRows
        ? unknown[0]!.values
            .map((_, at) => unknown.map(({ values }) => values[at]).join("\t"))
            .join("\n")
        : rounds
            .map((_, at) => [...keys, ...unknown].map(({ values }) => values[at] ?? "").join("\t"))
            .join("\n"),
    columns: [...keys.map(() => "Row"), ...unknown.map(({ name }) => name)],
  });
  return {
    ...loop,
    over: { kind: "list", field: id },
    steps: remark(steps, (mark) =>
      mark.startsWith("new.") ? `row.${Number(mark.slice(4)) + keys.length}` : mark,
    ).map((step) => (keys.length === 0 ? step : onlyFirstCell(step))),
  };
};

const bindWindow = (
  titles: ReadonlyArray<string>,
  sources: ReadonlyArray<{ readonly mark: string; readonly values: ReadonlyArray<string> }>,
) => {
  if (new Set(titles).size === 1) return titles[0] ?? "";
  for (const { mark, values } of sources) {
    const around = madeFrom(titles, values);
    if (around !== undefined) return `${around.before}${mark}${around.after}`;
  }
  const [first = ""] = titles;
  return titles.every((title) => titleFits(title, first) > 0) ? first : "";
};

const eachText = <Step extends TaskStep>(step: Step, change: (text: string) => string): Step => {
  const inControl = (control: TaskControl): TaskControl => ({
    ...control,
    name: change(control.name),
    path: control.path.map((place) => ({ ...place, name: change(place.name) })),
    ...(control.row === undefined
      ? {}
      : { row: { ...control.row, cells: control.row.cells.map(change) } }),
  });
  return {
    ...step,
    window: change(step.window),
    ...(step.control === undefined ? {} : { control: inControl(step.control) }),
    ...(step.to === undefined ? {} : { to: inControl(step.to) }),
    ...(step.text === undefined || step.do === "copy" ? {} : { text: change(step.text) }),
    ...(step.path === undefined ? {} : { path: step.path.map(change) }),
  };
};

const remark = (steps: ReadonlyArray<TaskStep>, name: (mark: string) => string) =>
  steps.map((step) =>
    eachText(step, (text) =>
      text.replaceAll(/\{\{((?:new|row)\.\d+)\}\}/gu, (_, mark: string) => `{{${name(mark)}}}`),
    ),
  );

const onlyFirstCell = (step: TaskStep): TaskStep => {
  const first = (control: TaskControl): TaskControl =>
    control.row === undefined
      ? control
      : {
          ...control,
          row: {
            ...control.row,
            cells: control.row.cells.map((cell) =>
              /\{\{row\.([2-9]|\d\d)/u.test(cell) ? "" : cell,
            ),
          },
        };
  return {
    ...step,
    ...(step.control === undefined ? {} : { control: first(step.control) }),
    ...(step.to === undefined ? {} : { to: first(step.to) }),
  };
};

const NAMELY =
  /name|title|subject|recipient|customer|client|person|email|e-mail|\bto\b|betreff|titel/iu;

const fieldId = (name: string, fields: ReadonlyArray<TaskField>) => {
  const base =
    name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "_")
      .replaceAll(/^[^a-z]+|_+$/gu, "")
      .slice(0, 30) || "value";
  let id = base;
  for (let next = 2; fields.some((field) => field.id === id); next++) id = `${base}_${next}`;
  return id;
};

/** Finds a value, but not as the start of a longer number or date. */
const asWhole = (value: string) => {
  const literal = value.replaceAll(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");
  const before = /^\p{N}/u.test(value) ? "(?<!\\p{N}|\\p{N}[-./:])" : "";
  const after = /\p{N}$/u.test(value) ? "(?!\\p{N}|[-./:]\\p{N})" : "";
  return new RegExp(`${before}${literal}${after}`, "gu");
};

const swap = (items: ReadonlyArray<TaskItem>, value: string, id: string): Array<TaskItem> => {
  // Names of things in the app hold it only when it is long enough not to be there by chance.
  const everywhere = value.length >= 4;
  const whole = asWhole(value);
  const change = (step: TaskStep): TaskStep => {
    if (everywhere) return eachText(step, (text) => text.replaceAll(whole, () => `{{${id}}}`));
    return step.text === value && step.do !== "copy" ? { ...step, text: `{{${id}}}` } : step;
  };
  return items.map((item) =>
    item.do === "each" ? { ...item, steps: item.steps.map(change) } : change(item),
  );
};

const proposeFields = (
  start: ReadonlyArray<TaskItem>,
  fields: Array<TaskField>,
  today: Day,
): ReadonlyArray<TaskItem> => {
  let items = start;
  const propose = (value: string, field: Omit<TaskField, "id" | "value">) => {
    const id = fieldId(field.name, fields);
    fields.push({ ...field, id, value });
    items = swap(items, value, id);
  };
  const steps = () => items.flatMap((item) => (item.do === "each" ? item.steps : [item]));
  for (let at = 0; at < steps().length; at++) {
    const step = steps()[at]!;
    const texts = step.do === "copy" ? [] : [step.text ?? "", step.window, ...(step.path ?? [])];
    texts.push(step.control?.role === "row" ? "" : (step.control?.name ?? ""));
    for (const text of texts) {
      const found = findDate(text, today);
      if (found === undefined || fields.some(({ value }) => value === found.text)) continue;
      // A date that only a title shows changes with the app, not with what the person gives.
      if (text !== step.text && found.date === undefined) continue;
      const { date } = found;
      const month = date !== undefined && !date.format.includes("d");
      propose(found.text, {
        name: month ? "Month" : "Date",
        kind: "date",
        ...(date === undefined ? {} : { date }),
      });
    }
    const now = steps()[at]!;
    const text = now.text ?? "";
    if ((now.do !== "set" && now.do !== "type") || text.trim() === "" || text.includes("{{"))
      continue;
    if (/^[/~].*\/[^/]/u.test(text)) propose(text, { name: "File", kind: "file" });
    else if (now.control?.role === "field" && NAMELY.test(now.control.name))
      propose(text, { name: now.control.name, kind: "text" });
  }
  return items;
};

export const withIds = (items: ReadonlyArray<TaskItem>): ReadonlyArray<TaskItem> => {
  let next = 1;
  return items.map((item) => {
    const id = `s${next++}`;
    return item.do === "each"
      ? { ...item, id, steps: item.steps.map((step) => ({ ...step, id: `s${next++}` })) }
      : { ...item, id };
  });
};

/** Turns what a person did into a task that Fox can repeat. */
export const readRecording = (
  recorded: ReadonlyArray<RecordedItem>,
  today: Day,
  system: NonNullable<TaughtTask["system"]> = "macos",
): TaughtTask => {
  // Braces in what the person typed must not read as marks.
  const safe = JSON.parse(
    JSON.stringify(recorded).replaceAll("{{", "{ {"),
  ) as ReadonlyArray<RecordedItem>;
  const steps = linkCopies(toSteps(safe));
  const fields: Array<TaskField> = [];
  const items: Array<TaskItem> = [];
  let rest = steps;
  for (let rounds = findRounds(rest); rounds !== undefined; rounds = findRounds(rest)) {
    const end = rounds.at + rounds.length * rounds.count;
    const loop = toLoop(roundsOf(rest, rounds), fields);
    items.push(...rest.slice(0, loop === undefined ? end : rounds.at));
    if (loop !== undefined) items.push(loop);
    rest = rest.slice(end);
  }
  items.push(...rest);
  return {
    version: 1,
    system,
    items: withIds(proposeFields(items, fields, today)),
    fields,
    skipped: [
      ...new Set(safe.flatMap((item) => (item.do === "skipped" && item.text ? [item.text] : []))),
    ],
  };
};
