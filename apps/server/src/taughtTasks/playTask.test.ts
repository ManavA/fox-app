import { expect, it } from "@effect/vitest";
import type { TaughtTask } from "@t3tools/contracts/taughtTasks";
import { loopWords, showMarks, stepWords } from "@t3tools/shared/taughtTaskWords";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { actInput, type Asks, playTask, TaskStopped, valuesOf, withLearned } from "./playTask.ts";
import { looksSecret, readRecording } from "./readRecording.ts";
import { samples } from "./sampleTasks.testkit.ts";
import { dateFor, findDate } from "./taskDates.ts";
import { type Change, handsFor, type Part, person, type TestApp } from "./TestApp.testkit.ts";

const shownOn = { year: 2026, month: 12, day: 30 };
const runOn = { year: 2027, month: 1, day: 28 };

const sample = (name: string) => {
  const found = samples.find((sample) => sample.name.includes(name));
  if (found === undefined) throw new Error(name);
  return found;
};

const teach = ({ make, show }: (typeof samples)[number]) => {
  const teacher = person(make({}));
  show(teacher);
  return { task: readRecording(teacher.items, shownOn), items: teacher.items };
};

const words = (task: TaughtTask) => {
  const show = showMarks(task);
  return task.items.flatMap((item) =>
    item.do === "each"
      ? [loopWords(item, task), ...item.steps.map((step) => `  ${stepWords(step, show)}`)]
      : [stepWords(item, show)],
  );
};

const run = Effect.fn("run")(function* (
  task: TaughtTask,
  app: TestApp,
  change: Change,
  pick?: string,
  onAsk: () => void = () => {},
) {
  const [questions, looked, log]: [Array<string>, Array<string>, Array<string>] = [[], [], []];
  const asks: Asks<Error> = {
    before: () => Effect.void,
    person: ({ words }) =>
      Effect.sync(() => {
        questions.push(words);
        onAsk();
      }),
    control: ({ words }, why, candidates) => {
      looked.push(`${words}: ${why}`);
      const chosen = candidates.find(({ name }) => name === pick);
      return chosen === undefined
        ? Effect.fail(new TaskStopped({ step: "", message: "nothing fits" }))
        : Effect.succeed(chosen.id);
    },
  };
  const values = valuesOf(task.fields, new Map(), (date) => dateFor(date, runOn));
  const playing = yield* Effect.forkChild(
    Effect.exit(playTask(task, values, handsFor(app, change, log), asks)),
  );
  const clock = yield* Effect.forkChild(
    Effect.forever(Effect.andThen(TestClock.adjust("50 millis"), Effect.yieldNow)),
  );
  const exit = yield* Fiber.join(playing);
  yield* Fiber.interrupt(clock);
  return { exit, questions, looked, log, result: app.result() };
});

it("reads the same clicks for three rows as one loop with its values", () => {
  expect(words(teach(sample("fill a form")).task)).toEqual([
    'For each row of "Orders"',
    '  Click the row "[column 1]" in Orders',
    '  Write "[column 1]" in "Customer" in Invoices (0)',
    '  Write "[column 2]" in "Amount" in Invoices (0)',
    '  Click "Add" in Invoices (0)',
  ]);
});

it("keeps a list of new names beside the files that they are for", () => {
  const { task } = teach(sample("rename"));
  expect(task.fields).toMatchObject([
    {
      kind: "list",
      value: "scan-1.pdf\tada.pdf\nscan-2.pdf\tben.pdf\nscan-3.pdf\tcleo.pdf",
      columns: ["Row", "Name"],
    },
  ]);
  expect(words(task)[1]).toBe('  Click the row "[Row]" in Scans');
});

it("finds the month, the folder and the address that change", () => {
  const month = teach(sample("export")).task;
  expect(month.fields).toMatchObject([
    { name: "Month", date: { format: "MMMM yyyy", from: "month-start", shift: 0 } },
  ]);
  expect(words(month)[3]).toBe('Write "Sales [Month].pdf" in "Save as" in Save');
  expect(teach(sample("import")).task).toMatchObject({
    fields: [{ kind: "folder", value: "/data/bank" }],
    items: [{ do: "each", over: { kind: "files", ending: ".csv" } }],
  });
  expect(words(teach(sample("reminder")).task)[2]).toContain('Write "[copied text]" in "To"');
});

it("opens an app that has no window without naming it as the target", () => {
  const open = { do: "open", app: "com.example.mail" };
  expect(actInput({ app: "com.example.mail" }, open)).toEqual({ steps: [open] });
  const click = { do: "click", on: "e1" };
  expect(actInput({ app: "com.example.mail", window: "w1" }, click)).toEqual({
    window: "w1",
    steps: [click],
  });
});

it("tells a month from the day in it", () => {
  const { items } = teach(sample("export"));
  const field = items.find((item) => item.do === "set")!;
  const { fields, items: steps } = readRecording(
    [
      { ...field, control: { ...field.control!, name: "Period" }, text: "2026-12" },
      { ...field, text: "sales 2026-12-30", at: field.at + 5_000 },
    ],
    shownOn,
  );
  expect(fields.map(({ value }) => value)).toEqual(["2026-12", "2026-12-30"]);
  expect(steps.map((step) => (step.do === "each" ? "" : step.text))).toEqual([
    "{{month}}",
    "sales {{date}}",
  ]);
});

it("keeps no password", () => {
  const { task } = teach(sample("sign in"));
  expect(JSON.stringify(task)).not.toContain("hunter2");
  expect(words(task)[1]).toBe('You fill in "Password" in Welcome');
  const { items } = teach(sample("export"));
  const token = "ghp_a8Kd02mXq71LmPz04Tn6Vb35RcYw";
  const pasted = items.map((item) => (item.do === "set" ? { ...item, text: token } : item));
  expect(JSON.stringify(readRecording(pasted, shownOn))).not.toContain(token);
  expect(["4111 1111 1111 1111", token].every(looksSecret)).toBe(true);
  expect(
    ["Quarterly report for Ada", "+49 170 1234567", "report-2026-12-30.pdf"].some(looksSecret),
  ).toBe(false);
});

it("reads dates as people write them", () => {
  const read = (text: string) => {
    const found = findDate(text, shownOn);
    return found?.date === undefined ? found?.text : dateFor(found.date, runOn);
  };
  expect(read("Report 2026-12-30.pdf")).toBe("2027-01-28");
  expect(read("from 01.12.2026")).toBe("01.01.2027");
  expect(read("to 11/30/2026")).toBe("12/31/2026");
  expect(read("12/29/2026")).toBe("01/27/2027");
  expect(read("November 2026")).toBe("December 2026");
  expect(read("born 1984-02-03")).toBe("1984-02-03");
  expect(read("order 2026-1312")).toBeUndefined();
});

const changes: ReadonlyArray<readonly [string, Change]> = [
  ["the same app", {}],
  ["another window size", { narrow: true }],
  ["another order of rows", { reversed: true }],
  ["a slow window", { slow: 2_000 }],
];

it.effect.each(
  samples.flatMap((sample) =>
    changes.map(([name, change]) => ({ title: `${sample.name}: ${name}`, sample, change })),
  ),
)("$title", ({ sample, change }) =>
  Effect.gen(function* () {
    const { task } = teach(sample);
    const played = yield* run(task, sample.make(change), change);
    expect(Exit.isSuccess(played.exit), JSON.stringify(played)).toBe(true);
    expect(played.result).toEqual(sample.result);
    expect(played.looked).toEqual([]);
    expect(played.questions).toHaveLength(sample.questions);
  }),
);

it.effect.each(samples)("$name: a renamed control is asked for once", (sample) =>
  Effect.gen(function* () {
    const change = { renamed: true };
    const { task } = teach(sample);
    const first = yield* run(task, sample.make(change), change, sample.renamed);
    expect(Exit.isSuccess(first.exit), JSON.stringify(first)).toBe(true);
    expect(first.looked).toHaveLength(1);
    expect(first.result).toEqual(sample.result);
    if (!Exit.isSuccess(first.exit)) return;
    const taught = withLearned(task, first.exit.value.learned);
    const again = yield* run(taught, sample.make(change), change);
    if (sample.name.startsWith("move")) return;
    expect(again.looked).toEqual([]);
    expect(again.result).toEqual(sample.result);
  }),
);

it.effect.each(samples)("$name: a missing window ends it before the next step", (sample) =>
  Effect.gen(function* () {
    const change = { missing: true };
    const app = sample.make(change);
    const before = app.result();
    const played = yield* run(teach(sample).task, app, change);
    expect(Exit.isFailure(played.exit)).toBe(true);
    expect(JSON.stringify(played.exit)).toMatch(/is not open|shows no window/u);
    expect(played.result).toEqual(before);
  }),
);

it.effect("asks before it sends, also when the button has another name in the recording", () =>
  Effect.gen(function* () {
    const reminder = sample("reminder");
    const { questions } = yield* run(teach(reminder).task, reminder.make({}), {});
    expect(questions).toEqual(['Click "Send" in Untitled message']);
  }),
);

it.effect("stops when a step shows nothing and nobody says that it worked", () =>
  Effect.gen(function* () {
    const app = sample("export").make({});
    const dead: TestApp = {
      result: () => 0,
      windows: () => app.windows().map(({ menu: _, ...window }) => window),
    };
    const { questions, exit } = yield* run(teach(sample("export")).task, dead, {});
    expect(questions[0]).toContain("Choose File > Export");
    expect(Exit.isFailure(exit)).toBe(true);
  }),
);

/** An app that draws its controls anew, so each is another element than a moment ago. */
const redrawn = (app: TestApp, drawing: () => number): TestApp => ({
  ...app,
  windows: () => {
    const now = drawing();
    const renew = (part: Part): Part => ({
      ...part,
      key: `${part.key}~${now}`,
      ...(part.parts === undefined ? {} : { parts: part.parts.map(renew) }),
    });
    return app.windows().map((window) => ({ ...window, parts: window.parts.map(renew) }));
  },
});

it.effect("finds a control again when the app draws it anew before the click", () =>
  Effect.gen(function* () {
    const tick = sample("tick");
    let looks = 0;
    const app = redrawn(tick.make({}), () => Math.min(looks++, 12));
    const { exit, result } = yield* run(teach(tick).task, app, {});
    expect(Exit.isSuccess(exit), JSON.stringify(exit)).toBe(true);
    expect(result).toEqual(tick.result);
  }),
);

it.effect("stops when a control is another one after the person said yes to it", () =>
  Effect.gen(function* () {
    const reminder = sample("reminder");
    let drawing = 0;
    const app = redrawn(reminder.make({}), () => drawing);
    const { exit, questions } = yield* run(teach(reminder).task, app, {}, undefined, () => {
      drawing++;
    });
    expect(questions).toHaveLength(1);
    expect(JSON.stringify(exit)).toContain("changed right before the step");
  }),
);

it.effect("does not click a control that has a risky name when it is drawn anew", () =>
  Effect.gen(function* () {
    const tick = sample("tick");
    let looks = 0;
    const app = tick.make({});
    const rename = (part: Part): Part => ({
      ...part,
      ...(part.name === "Paid" ? { key: `${part.key}~`, name: "Paid, delete" } : {}),
      ...(part.parts === undefined ? {} : { parts: part.parts.map(rename) }),
    });
    const before = app.result();
    const shifty: TestApp = {
      ...app,
      windows: () => {
        const windows = app.windows();
        return looks++ < 8
          ? redrawn({ ...app, windows: () => windows }, () => looks).windows()
          : windows.map((window) => ({ ...window, parts: window.parts.map(rename) }));
      },
    };
    const { exit } = yield* run(teach(tick).task, shifty, {}, "Paid, delete");
    expect(Exit.isFailure(exit)).toBe(true);
    expect(app.result()).toEqual(before);
  }),
);
