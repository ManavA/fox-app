import type {
  TaskCandidate,
  TaskControl,
  TaskField,
  TaskItem,
  TaskLoop,
  TaskStep,
  TaughtTask,
} from "@t3tools/contracts/taughtTasks";
import { fill, isRisky, isRiskyName, marksIn, stepWords } from "@t3tools/shared/taughtTaskWords";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  cellsOf,
  findControl,
  findRows,
  findTable,
  type Found,
  plain,
  rowsOf,
  titleFits,
  type WindowMap,
  type WindowNode,
} from "./findControl.ts";

/** What a step can do on any system. macOS and Linux use the computer control helper for it. */
export interface Hands<E, R = never> {
  /** Without a window, only the list of them. A window that has closed has no nodes. */
  readonly map: (app: string, window?: string) => Effect.Effect<WindowMap, E, R>;
  /** Fails when the step was not done. */
  readonly act: (
    target: { readonly app: string; readonly window?: string },
    step: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<void, E, R>;
  readonly files: (folder: string, ending: string) => Effect.Effect<ReadonlyArray<string>, E, R>;
}

/** An app without a window is no target, so a step that opens one names only the app. */
export const actInput = (
  { app, window }: { readonly app: string; readonly window?: string },
  step: Readonly<Record<string, unknown>>,
) => ({
  ...(step.do === "open" ? {} : window === undefined ? { app } : { window }),
  steps: [step],
});

/** Whom a run asks. Every method may take as long as a person needs. */
export interface Asks<E, R = never> {
  readonly before: (at: Progress) => Effect.Effect<void, E, R>;
  readonly person: (at: Progress, why: string) => Effect.Effect<void, E, R>;
  readonly control: (
    at: Progress,
    why: string,
    candidates: ReadonlyArray<TaskCandidate>,
  ) => Effect.Effect<string, E, R>;
}

export interface Progress {
  readonly step: TaskStep;
  readonly words: string;
  readonly done: number;
  readonly round?: { readonly at: number; readonly of: number };
}

/** What a run found out about a step, to save with the task. */
export interface Learned {
  readonly step: string;
  readonly quiet?: true;
  readonly window?: string;
  readonly control?: { readonly name: string; readonly also: string };
}

export class TaskStopped extends Schema.TaggedError<TaskStopped>()("TaskStopped", {
  step: Schema.String,
  message: Schema.String,
}) {}

const SHORTEST_WAIT = 5_000;
const WINDOW_WAIT = 15_000;
const LONGEST_WAIT = 60_000;
const EFFECT_WAIT = 3_000;
const LOOK_AGAIN = 150;
const MOST_LOOKS = 20;
const MOST_ROUNDS = 1_000;
const MOST_WINDOWS = 4;

interface Round {
  readonly values: ReadonlyMap<string, string>;
  readonly row?: { readonly id: string; readonly cells: ReadonlyArray<string> };
  readonly at?: { readonly at: number; readonly of: number };
}

interface Place {
  readonly window: string;
  readonly nodes: ReadonlyArray<WindowNode>;
  readonly node: WindowNode;
}

const textOf = ({ name, value }: WindowNode) =>
  value !== undefined && value !== "" ? value : (name ?? "");

/** 1000 and 1,000.00 are the same number, and a phone number may get spaces. */
const sameValue = (shown: string, wanted: string) => {
  if (plain(shown) === plain(wanted)) return true;
  const bare = (text: string) => plain(text).replaceAll(/[^\p{L}\p{N}]/gu, "");
  if (bare(wanted) !== "" && bare(shown) === bare(wanted)) return true;
  const number = (text: string) =>
    /^[\d.,\s]+$/u.test(text) ? Number(text.replaceAll(/[,\s]/gu, "")) : NaN;
  return number(shown) === number(wanted);
};

const print = ({ windows, nodes = [] }: WindowMap) =>
  JSON.stringify([
    windows.map(({ id, title, focused }) => [id, title, focused]),
    nodes.map(({ id, role, name, value, disabled, focused, selected, checked }) => [
      id,
      role,
      name,
      value,
      disabled,
      focused,
      selected,
      checked,
    ]),
  ]);

const filled = (step: TaskStep, values: ReadonlyMap<string, string>): TaskStep => {
  const put = (text: string) => fill(text, values);
  const control = (from: TaskControl): TaskControl => ({
    ...from,
    name: put(from.name),
    path: from.path.map((place) => ({ ...place, name: put(place.name) })),
    ...(from.row === undefined ? {} : { row: { ...from.row, cells: from.row.cells.map(put) } }),
  });
  return {
    ...step,
    window: put(step.window),
    ...(step.control === undefined ? {} : { control: control(step.control) }),
    ...(step.to === undefined ? {} : { to: control(step.to) }),
    ...(step.text === undefined || step.do === "copy" ? {} : { text: put(step.text) }),
    ...(step.path === undefined ? {} : { path: step.path.map(put) }),
  };
};

export const linesOf = (value: string) =>
  value
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => line.split("\t").map((cell) => cell.trim()));

/** What stops a run before its first step, in words for the person. */
export const checkTask = (task: TaughtTask, values: ReadonlyMap<string, string>) => {
  const known = new Set(values.keys());
  const missing = (text: string) => marksIn(text).filter((mark) => !known.has(mark));
  for (const item of task.items) {
    if (item.do === "each" && item.over.kind !== "rows" && !known.has(item.over.field))
      return `The list "${item.over.field}" is gone from this task.`;
    const width =
      item.do !== "each" || item.over.kind === "rows"
        ? 0
        : (task.fields.find(({ id }) => id === (item.over as { field: string }).field)?.columns
            ?.length ?? 0);
    if (item.do === "each" && item.over.kind === "list") {
      const line = linesOf(values.get(item.over.field) ?? "").findIndex((l) => l.length < width);
      if (line !== -1) return `Line ${line + 1} of the list needs ${width} values, split by tabs.`;
    }
    for (const step of item.do === "each" ? item.steps : [item]) {
      if (step.do === "copy") known.add(step.text ?? "");
      const texts = [step.text ?? "", step.window, step.control?.name ?? "", ...(step.path ?? [])];
      const [gone] = texts.flatMap(missing).filter((mark) => !mark.startsWith("row."));
      if (gone !== undefined && step.do !== "copy")
        return `Step "${stepWords(step, undefined, task.system)}" uses "${gone}", which this task no longer has.`;
    }
  }
  return undefined;
};

export const valuesOf = (
  fields: ReadonlyArray<TaskField>,
  given: ReadonlyMap<string, string>,
  dateFor: (date: NonNullable<TaskField["date"]>) => string,
) =>
  new Map(
    fields.map(({ id, value, date }) => [
      id,
      given.get(id) ?? (date === undefined ? value : dateFor(date)),
    ]),
  );

export const playTask = Effect.fn("playTask")(function* <E, R>(
  task: TaughtTask,
  given: ReadonlyMap<string, string>,
  hands: Hands<E, R>,
  asks: Asks<E, R>,
) {
  const values = new Map(given);
  const learned: Array<Learned> = [];
  const opened = new Set<string>();
  let done = 0;

  const quiet = new Set<string>();
  const renamed = new Map<string, string>();
  const accepted = new Map<string, ReadonlyArray<string>>();

  const stop = (step: { readonly id: string }, message: string) =>
    Effect.fail(new TaskStopped({ step: step.id, message }));

  const limitFor = ({ waited = 0 }: TaskStep, least: number) =>
    Math.min(LONGEST_WAIT, Math.max(least, waited * 3));

  /**
   * The windows of the app that the step can mean, the likeliest first. `guessed`: the app has only
   * one window and it is called something else, so a person decides.
   */
  const windowsFor = ({ windows }: WindowMap, step: TaskStep) => {
    if (step.window === "") return { guessed: false, windows: windows.slice(0, MOST_WINDOWS) };
    const titles = [step.window, ...(step.windows ?? []), ...(accepted.get(step.window) ?? [])];
    const scored = windows
      .map((window) => ({
        window,
        fits: Math.max(...titles.map((title) => titleFits(window.title, title))),
      }))
      .filter(({ fits }) => fits > 0)
      .toSorted(
        (one, other) =>
          other.fits - one.fits || Number(other.window.focused) - Number(one.window.focused),
      );
    const guessed = scored.length === 0 && windows.length === 1;
    return {
      guessed,
      windows: guessed ? windows : scored.map(({ window }) => window).slice(0, MOST_WINDOWS),
    };
  };

  const accept = (step: TaskStep, title: string) => {
    accepted.set(step.window, [...(accepted.get(step.window) ?? []), title]);
    learned.push({ step: step.id, window: title });
  };

  const rowIn = (nodes: ReadonlyArray<WindowNode>, control: TaskControl, round: Round) => {
    if (control.row === undefined || round.row === undefined) return undefined;
    const { id, cells } = round.row;
    const own = nodes.find((node) => node.id === id);
    if (own !== undefined) return own;
    const [row, second] = findRows(nodes, { table: control.row.table, cells });
    return second === undefined ? row : undefined;
  };

  const isOfRound = (raw: TaskControl | undefined) =>
    raw?.row?.cells.some((cell) => cell.includes("{{row.")) === true;

  const locate = Effect.fnUntraced(function* (
    raw: TaskStep,
    step: TaskStep,
    key: "control" | "to",
    round: Round,
    at: Progress,
  ) {
    const wanted = step[key];
    if (wanted === undefined) return yield* stop(step, "This step has no control.");
    const name = renamed.get(`${step.id} ${key}`);
    const control =
      name === undefined ? wanted : { ...wanted, also: [...(wanted.also ?? []), name] };
    const started = yield* Clock.currentTimeMillis;
    let found: Found | undefined;
    let shown: { readonly window: string; readonly nodes: ReadonlyArray<WindowNode> } | undefined;
    let isDisabled = false;
    while (true) {
      const list = yield* hands.map(step.app.id);
      if (list.windows.length === 0 && !opened.has(step.app.id)) {
        opened.add(step.app.id);
        yield* hands.act({ app: step.app.id }, { do: "open", app: step.app.id });
        continue;
      }
      found = undefined;
      isDisabled = false;
      const { guessed, windows } = windowsFor(list, step);
      for (const window of windows) {
        const { nodes = [] } = yield* hands.map(step.app.id, window.id);
        const known = isOfRound(raw[key]) ? rowIn(nodes, control, round) : undefined;
        const here = findControl(nodes, control, known);
        if (guessed) {
          if (here.kind !== "one") continue;
          yield* asks.person(
            at,
            `The window "${step.window}" is called "${window.title}" now. Use it?`,
          );
          accept(step, window.title);
          continue;
        }
        if (here.kind === "one" && here.node.disabled !== true)
          return { window: window.id, nodes, node: here.node } satisfies Place;
        isDisabled ||= here.kind === "one";
        if (found === undefined) {
          found = here;
          shown = { window: window.id, nodes };
        }
      }
      const limit = limitFor(step, found === undefined ? WINDOW_WAIT : SHORTEST_WAIT);
      if ((yield* Clock.currentTimeMillis) - started >= limit) break;
      yield* Effect.sleep(LOOK_AGAIN);
    }
    if (isDisabled) return yield* stop(step, `"${control.name}" is there but cannot be used now.`);
    if (found === undefined || found.kind === "one" || shown === undefined)
      return yield* stop(
        step,
        step.window === ""
          ? `${step.app.name} shows no window.`
          : `The window "${step.window}" of ${step.app.name} is not open.`,
      );
    const what = control.role === "row" ? "row" : `${control.role} "${control.name}"`;
    if (found.candidates.length === 0)
      return yield* stop(step, `There is no ${what} in "${step.window || step.app.name}".`);
    const id = yield* asks.control(
      at,
      found.kind === "many"
        ? `Several things fit the ${what}.`
        : `There is no ${what} in "${step.window || step.app.name}" any more.`,
      found.candidates,
    );
    // Time has passed, so the window is read again.
    const { nodes = [] } = yield* hands.map(step.app.id, shown.window);
    const node = nodes.find((node) => node.id === id);
    if (node === undefined) return yield* stop(step, `The chosen control is gone.`);
    const also = node.name ?? "";
    if (control.role !== "row" && also !== "" && plain(also) !== plain(control.name)) {
      renamed.set(`${step.id} ${key}`, also);
      if (key === "control") learned.push({ step: step.id, control: { name: control.name, also } });
    }
    return { window: shown.window, nodes, node } satisfies Place;
  });

  /** Whether the app shows something else than before, soon enough. */
  const changed = Effect.fnUntraced(function* (step: TaskStep, before: string, window: string) {
    if (step.quiet === true || quiet.has(step.id)) return true;
    const started = yield* Clock.currentTimeMillis;
    while (true) {
      const list = yield* hands.map(step.app.id);
      const still = list.windows.some(({ id }) => id === window);
      if (!still) return true;
      if (print(yield* hands.map(step.app.id, window)) !== before) return true;
      if ((yield* Clock.currentTimeMillis) - started >= limitFor(step, EFFECT_WAIT)) return false;
      yield* Effect.sleep(LOOK_AGAIN);
    }
  });

  const confirm = Effect.fnUntraced(function* (step: TaskStep, at: Progress) {
    yield* asks.person(at, "Nothing changed on the screen after this step. Did it work?");
    quiet.add(step.id);
    learned.push({ step: step.id, quiet: true });
  });

  const windowOf = Effect.fnUntraced(function* (
    step: TaskStep,
    at: Progress,
    fits: (nodes: ReadonlyArray<WindowNode>) => boolean = () => true,
  ) {
    const started = yield* Clock.currentTimeMillis;
    while (true) {
      const list = yield* hands.map(step.app.id);
      if (list.windows.length === 0 && !opened.has(step.app.id)) {
        opened.add(step.app.id);
        yield* hands.act({ app: step.app.id }, { do: "open", app: step.app.id });
        continue;
      }
      const { guessed, windows } = windowsFor(list, step);
      const [window] = windows;
      if (window !== undefined && !guessed) return window.id;
      if (window !== undefined && fits((yield* hands.map(step.app.id, window.id)).nodes ?? [])) {
        yield* asks.person(
          at,
          `The window "${step.window}" is called "${window.title}" now. Use it?`,
        );
        accept(step, window.title);
        continue;
      }
      if ((yield* Clock.currentTimeMillis) - started >= limitFor(step, WINDOW_WAIT))
        return yield* stop(step, `The window "${step.window}" of ${step.app.name} is not open.`);
      yield* Effect.sleep(LOOK_AGAIN);
    }
  });

  const play = Effect.fnUntraced(function* (raw: TaskStep, round: Round) {
    const step = filled(raw, new Map([...values, ...round.values]));
    const left = [step.text ?? "", step.window, step.control?.name ?? ""].flatMap(marksIn);
    if (left.length > 0 && step.do !== "copy")
      return yield* stop(step, `There is no value for "${left[0]}".`);
    const at: Progress = {
      step,
      words: stepWords(step, undefined, task.system),
      done,
      ...(round.at === undefined ? {} : { round: round.at }),
    };
    yield* asks.before(at);
    const app = step.app.id;
    if (step.do === "you") {
      yield* asks.person(at, "Fox does not record secrets. Fill this in yourself, then continue.");
      done++;
      return;
    }
    if (step.do === "key" || step.do === "menu" || step.do === "type") {
      const window = yield* windowOf(step, at);
      const map = yield* hands.map(app, window);
      const { nodes = [] } = map;
      // Enter presses the button that a dialog has marked, and that is not always named.
      const sends =
        step.do === "key" &&
        /(?:^|\+)enter$/u.test(step.keys ?? "") &&
        nodes.some(({ role, name = "" }) => role === "button" && isRiskyName(name));
      if (step.ask === true || isRisky(step) || sends)
        yield* asks.person(at, "This step may send, buy, delete or approve something.");
      const before = print(map);
      yield* hands.act(
        { app, window },
        step.do === "key"
          ? { do: "key", keys: step.keys }
          : step.do === "menu"
            ? { do: "menu", path: step.path }
            : { do: "type", text: step.text },
      );
      if (!(yield* changed(step, before, window))) yield* confirm(step, at);
      done++;
      return;
    }
    let place = yield* locate(raw, step, "control", round, at);
    const { node: first, nodes } = place;
    const found = { ...step, control: { ...step.control!, name: first.name ?? "" } };
    let to = step.do === "drag" ? yield* locate(raw, step, "to", round, at) : undefined;
    if (step.do === "copy") {
      const shown = first.role === "row" ? (cellsOf(nodes, first)[0] ?? "") : textOf(first);
      const { before = "", after = "" } = step.around ?? {};
      const end = after === "" ? shown.length : shown.lastIndexOf(after);
      if (!shown.startsWith(before) || end < before.length)
        return yield* stop(step, `The text of "${first.name ?? first.role}" looks different now.`);
      values.set(step.text ?? "", shown.slice(before.length, end));
      done++;
      return;
    }
    if (step.do === "set") {
      const text = step.text ?? "";
      if (first.secure === true)
        return yield* stop(step, "This is a password field now, so Fox writes nothing in it.");
      if (step.ask === true) yield* asks.person(at, "You asked to be asked before this step.");
      if (!sameValue(textOf({ ...first, name: "" }), text) || text === "")
        yield* hands.act({ app, window: place.window }, { do: "set", on: first.id, text });
      const started = yield* Clock.currentTimeMillis;
      while (true) {
        const { nodes: now = [] } = yield* hands.map(app, place.window);
        const field = now.find(({ id }) => id === first.id);
        // A window that closed with its field took the text with it.
        if (now.length === 0) break;
        const shown = field?.value ?? "";
        if (field !== undefined && (sameValue(shown, text) || (text === "" && shown === ""))) break;
        if ((yield* Clock.currentTimeMillis) - started >= EFFECT_WAIT)
          return yield* stop(
            step,
            field === undefined
              ? `"${first.name ?? first.role}" went away while Fox wrote in it.`
              : `"${first.name ?? first.role}" shows "${shown}", not "${text}".`,
          );
        yield* Effect.sleep(LOOK_AGAIN);
      }
      done++;
      return;
    }
    if (step.checked !== undefined && first.checked === step.checked) {
      done++;
      return;
    }
    const asksFirst =
      step.ask === true || isRisky(step) || isRisky(found) || isRiskyName(to?.node.name ?? "");
    if (asksFirst) yield* asks.person(at, "This step may send, buy, delete or approve something.");
    let list = yield* hands.map(app, place.window);
    const same = () => {
      const { node } = place;
      const own = (list.nodes ?? place.nodes).find(({ id }) => id === node.id);
      return own !== undefined && plain(own.name ?? "") === plain(node.name ?? "")
        ? own
        : undefined;
    };
    let own = same();
    // Until the person has said yes to a control, one that was drawn anew can be found again.
    for (let looks = 1; own === undefined && !asksFirst && looks < MOST_LOOKS; looks++) {
      yield* Effect.sleep(LOOK_AGAIN);
      place = yield* locate(raw, step, "control", round, at);
      const target = to?.node.name;
      if (step.do === "drag") to = yield* locate(raw, step, "to", round, at);
      // Whether to ask was decided by the names, so another name ends it.
      if (place.node.name !== first.name || to?.node.name !== target) break;
      list = yield* hands.map(app, place.window);
      own = same();
    }
    const { node, window } = place;
    if (own === undefined)
      return yield* stop(step, `"${node.name ?? node.role}" changed right before the step.`);
    if (step.checked !== undefined && own.checked === step.checked) {
      done++;
      return;
    }
    const before = print(list);
    yield* hands.act(
      { app, window },
      to === undefined
        ? {
            do: "click",
            on: node.id,
            ...(step.count === undefined ? {} : { count: step.count }),
            ...(step.button === undefined ? {} : { button: step.button }),
          }
        : { do: "drag", on: node.id, to: { on: to.node.id } },
    );
    const isThere = own.selected === true || own.focused === true;
    if (!(yield* changed(step, before, window)) && !isThere) yield* confirm(step, at);
    if (step.checked !== undefined) {
      const { nodes: now = [] } = yield* hands.map(app, window);
      const checked = now.find(({ id }) => id === node.id)?.checked;
      if (checked !== undefined && checked !== step.checked)
        return yield* stop(
          step,
          `"${node.name ?? node.role}" did not turn ${step.checked ? "on" : "off"}.`,
        );
    }
    done++;
  });

  const roundsFor = Effect.fnUntraced(function* (loop: TaskLoop) {
    const { over } = loop;
    if (over.kind === "list")
      return linesOf(values.get(over.field) ?? "").map((cells) => ({ cells }));
    if (over.kind === "files") {
      const folder = values.get(over.field) ?? "";
      const files = yield* hands.files(folder, over.ending);
      return files.map((file) => ({
        cells: [`${folder.replace(/\/$/u, "")}/${file}`, file],
      }));
    }
    const [first] = loop.steps;
    if (first === undefined) return [];
    const step = filled({ ...first, window: over.window, app: over.app }, values);
    const words = `Read the rows of "${over.table.name || step.window}"`;
    const at: Progress = { step, words, done };
    const window = yield* windowOf(step, at, (nodes) => findTable(nodes, over.table) !== undefined);
    const started = yield* Clock.currentTimeMillis;
    while (true) {
      const { nodes = [], truncated } = yield* hands.map(over.app.id, window);
      const table = findTable(nodes, over.table);
      if (table !== undefined) {
        const rows = rowsOf(nodes, table);
        const all = Math.max(table.rows ?? 0, rows.length);
        if (all > rows.length || truncated === true)
          yield* asks.person(
            at,
            `Fox can read ${rows.length} rows of this table${all > rows.length ? `, but it has ${all}` : ", and there may be more"}. Continue with these?`,
          );
        return rows.map((row) => ({ id: row.id, cells: cellsOf(nodes, row) }));
      }
      if ((yield* Clock.currentTimeMillis) - started >= limitFor(step, SHORTEST_WAIT))
        return yield* stop(loop, `The table is not in "${step.window || step.app.name}" any more.`);
      yield* Effect.sleep(LOOK_AGAIN);
    }
  });

  const playItem = Effect.fnUntraced(function* (item: TaskItem) {
    if (item.do !== "each") return yield* play(item, { values: new Map() });
    const rounds = yield* roundsFor(item);
    if (rounds.length > MOST_ROUNDS)
      return yield* stop(
        item,
        `This would repeat ${rounds.length} times. The most is ${MOST_ROUNDS}.`,
      );
    for (const [index, { cells, ...round }] of rounds.entries()) {
      for (const step of item.steps) {
        yield* play(step, {
          values: new Map(cells.map((cell, at) => [`row.${at + 1}`, cell])),
          at: { at: index + 1, of: rounds.length },
          ...("id" in round && typeof round.id === "string"
            ? { row: { id: round.id, cells } }
            : {}),
        });
      }
    }
  });

  yield* Effect.forEach(task.items, playItem, { discard: true });
  return { done, learned };
});

/** Saves what a run learned, so that the same question is not asked again. */
export const withLearned = (task: TaughtTask, learned: ReadonlyArray<Learned>): TaughtTask => {
  const all = (old: ReadonlyArray<string> | undefined, added: ReadonlyArray<string>) => [
    ...new Set([...(old ?? []), ...added]),
  ];
  const change = (step: TaskStep): TaskStep => {
    const own = learned.filter(({ step: id }) => id === step.id);
    const windows = own.flatMap(({ window }) => (window === undefined ? [] : [window]));
    const names = own.flatMap(({ control }) => (control === undefined ? [] : [control.also]));
    const { control } = step;
    return {
      ...step,
      ...(windows.length === 0 ? {} : { windows: all(step.windows, windows) }),
      ...(own.some(({ quiet }) => quiet === true) ? { quiet: true } : {}),
      ...(control === undefined || names.length === 0
        ? {}
        : { control: { ...control, also: all(control.also, names) } }),
    };
  };
  return {
    ...task,
    items: task.items.map((item) =>
      item.do === "each" ? { ...item, steps: item.steps.map(change) } : change(item),
    ),
  };
};
