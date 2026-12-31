// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A test driver outside the app: it runs in the virtual session of session.sh.
// Teaches eight small tasks to Fox with the real controls of taught_app.py, then repeats each one
// in a changed app. Needs a helper that is built with the features `rehearse` and `any-parent`.
//   native/computer-control/linux/session.sh node apps/server/scripts/rehearse-taught-tasks.ts <helper> [python] [task]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";

import { RecordedItem, type TaughtTask } from "@t3tools/contracts/taughtTasks";
import { showMarks, stepWords } from "@t3tools/shared/taughtTaskWords";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { WindowMap, type WindowNode } from "../src/taughtTasks/findControl.ts";
import {
  actInput,
  type Hands,
  playTask,
  valuesOf,
  withLearned,
} from "../src/taughtTasks/playTask.ts";
import { readRecording } from "../src/taughtTasks/readRecording.ts";
import { dateFor } from "../src/taughtTasks/taskDates.ts";

const decodeMap = Schema.decodeUnknownSync(WindowMap);
const decodeItem = Schema.decodeUnknownSync(RecordedItem);
const say = (line: string) => process.stdout.write(`${line}\n`);

const [helper = "", python = "/usr/bin/python3", only] = process.argv.slice(2);
const APP = "FoxTaught";
const SHOWN_ON = { year: 2026, month: 12, day: 30 };
const RUN_ON = { year: 2027, month: 1, day: 28 };

interface Change {
  readonly narrow?: true;
  readonly reversed?: true;
  readonly renamed?: true;
  readonly slow?: number;
  readonly missing?: true;
}
type Do = readonly [window: string, role: string, name: string, text?: string];
interface Taught {
  readonly show: ReadonlyArray<Do>;
  readonly result: ReadonlyArray<string>;
  /** What the renamed button is called. */
  readonly other: string;
  /** Whether a window opens on the way, which can be slow or missing. */
  readonly opens: boolean;
}

const ORDERS = [
  ["Ada", "Bolts"],
  ["Grace", "Nuts"],
  ["Edsger", "Gears"],
  ["Alan", "Belts"],
  ["Barbara", "Pins"],
];
const TASKS: Readonly<Record<string, Taught>> = {
  note: {
    show: [
      ["Notes", "field", "Title", "Standup"],
      ["Notes", "field", "Text", "Nothing new"],
      ["Notes", "button", "Keep"],
    ],
    result: ["Standup: Nothing new"],
    other: "Store",
    opens: false,
  },
  export: {
    show: [
      ["Ledger", "button", "Export"],
      ["Export", "field", "Month", "2026-12"],
      ["Export", "field", "File name", "sales 2026-12-30"],
      ["Export", "button", "Write file"],
    ],
    result: ["2027-01 -> sales 2027-01-28"],
    other: "Create file",
    opens: true,
  },
  orders: {
    show: [0, 1, 2].map((row): Do => ["Orders", "button", `Mark#${row}`]),
    result: ORDERS.map(([name]) => `marked ${name}`),
    other: "Tick",
    opens: false,
  },
  form: {
    show: [0, 1, 2].flatMap((row): ReadonlyArray<Do> => [
      ["New order", "field", "Customer", `copy:${ORDERS[row]![0]}`],
      ["New order", "field", "Part", `copy:${ORDERS[row]![1]}`],
      ["New order", "button", "Add"],
    ]),
    result: ORDERS.map(([name, part]) => `${name}, ${part}`),
    other: "Create",
    opens: true,
  },
  options: {
    show: [
      ["Reader", "button", "Options"],
      ["Options", "button", "Weekly summary"],
      ["Options", "button", "Sounds"],
      ["Options", "button", "Apply"],
    ],
    result: ["True False False"],
    other: "Use these",
    opens: true,
  },
  steps: {
    show: [
      ["Setup", "button", "Begin"],
      ["Setup 1", "field", "Place", "Kiel"],
      ["Setup 1", "button", "Next"],
      ["Setup 2", "button", "Finish"],
    ],
    result: ["Kiel"],
    other: "Complete",
    opens: true,
  },
  reminder: {
    show: [
      ["Contact", "button", "Write"],
      ["Message", "field", "To", "copy:ada@example.com"],
      ["Message", "field", "Subject", "Invoice"],
      ["Message", "button", "Send"],
    ],
    result: ["ada@example.com: Invoice"],
    other: "Send now",
    opens: true,
  },
  account: {
    show: [
      ["Bank", "field", "User", "ada"],
      ["Bank", "field", "Password", "made-up-secret"],
      ["Bank", "button", "Enter"],
      ["Account", "button", "Download"],
    ],
    result: ["ada statement"],
    other: "Get file",
    opens: true,
  },
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Helper {
  private readonly process = NodeChildProcess.spawn(helper, [], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  private readonly waiting = new Map<number, (answer: Record<string, unknown>) => void>();
  private id = 0;
  readonly items: Array<unknown> = [];
  readonly times = new Map<string, Array<number>>();

  constructor() {
    NodeReadline.createInterface({ input: this.process.stdout }).on("line", (line) => {
      const answer = JSON.parse(line) as Record<string, unknown>;
      if (answer.event === "recorded") this.items.push(answer.item);
      this.waiting.get(answer.id as number)?.(answer);
    });
  }

  async call(method: string, params: object = {}): Promise<Record<string, unknown>> {
    const id = ++this.id;
    const from = performance.now();
    const answer = await new Promise<Record<string, unknown>>((resolve) => {
      this.waiting.set(id, resolve);
      this.process.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
    this.waiting.delete(id);
    this.times.set(method, [...(this.times.get(method) ?? []), performance.now() - from]);
    if (answer.ok === undefined)
      throw new Error(`${method}: ${JSON.stringify(answer.error)} for ${JSON.stringify(params)}`);
    return answer.ok as Record<string, unknown>;
  }

  end() {
    this.process.stdin.end();
  }
}

const fox = new Helper();
const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "taught-"));

async function open(task: string, change: Change) {
  const file = NodePath.join(root, `${task}-${performance.now()}`);
  NodeFS.writeFileSync(file, "");
  const app = NodeChildProcess.spawn(
    python,
    [
      NodePath.join(import.meta.dirname, "../../../native/computer-control/linux/taught_app.py"),
      task,
      file,
      JSON.stringify(change),
    ],
    { stdio: ["ignore", "ignore", "ignore"] },
  );
  for (let tries = 0; tries < 600; tries++) {
    await pause(100);
    const map = await fox.call("map", { app: APP }).catch(() => undefined);
    if (((map?.windows as ReadonlyArray<unknown>) ?? []).length > 0) break;
  }
  await pause(300);
  return {
    result: () => NodeFS.readFileSync(file, "utf8").split("\n").filter(Boolean),
    close: async () => {
      const gone = new Promise((resolve) => app.once("exit", resolve));
      app.kill();
      await gone;
      await pause(200);
    },
  };
}

const seen = async (title: string) => {
  const read = async (params: object) => decodeMap(await fox.call("map", { app: APP, ...params }));
  for (let tries = 0; tries < 50; tries++) {
    const window = (await read({})).windows.find((window) => window.title === title);
    if (window !== undefined)
      return { window: window.id, nodes: (await read({ window: window.id })).nodes ?? [] };
    await pause(100);
  }
  throw new Error(`No window ${title}`);
};

/** What a person does: a click, or a click and a text. Fox hears of it as of a real one. */
async function show(task: Taught) {
  await fox.call("record_start");
  fox.items.length = 0;
  const play = (window: string, on: string, more: object = {}) =>
    fox.call("record_play", { app: APP, window, on, ...more });
  for (const [title, role, label, text] of task.show) {
    const [name = "", row] = label.split("#");
    const copied = text?.startsWith("copy:") ? text.slice(5) : undefined;
    if (copied !== undefined) {
      const { window, nodes } = await seen(task === TASKS.form ? "Orders" : "Contact");
      const source = nodes.find((node) => (node.name ?? node.value ?? "").trim() === copied);
      await play(window, source!.id, { key: "mod+c", copied });
    }
    const fits = (node: WindowNode) => node.role === role && node.name === name;
    // A window that has just opened can take a moment to list its controls.
    let found = await seen(title);
    const at = Number(row ?? 0);
    for (let tries = 0; tries < 30 && found.nodes.filter(fits)[at] === undefined; tries++) {
      await pause(100);
      found = await seen(title);
    }
    const { window, nodes } = found;
    const target = nodes.filter(fits)[at];
    if (target === undefined) throw new Error(`No ${role} ${name}: ${JSON.stringify(nodes)}`);
    await play(window, target.id);
    if (text === undefined) {
      await fox.call("act", { window, steps: [{ do: "click", on: target.id }] });
    } else if (target.secure === true) {
      await play(window, target.id, { text: "x" });
    } else {
      await play(window, target.id, { text: text.at(-1) });
      await fox.call("act", {
        window,
        steps: [{ do: "set", on: target.id, text: copied ?? text }],
      });
      const now = (await seen(title)).nodes.find(fits)!;
      await play(window, now.id, { text: text.at(-1) });
    }
  }
  const { items } = await fox.call("record_stop");
  return [...fox.items, ...(items as ReadonlyArray<unknown>)].map((item) => decodeItem(item));
}

class DriverError extends Schema.TaggedError<DriverError>()("DriverError", {
  message: Schema.String,
}) {}
const attempt = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => new DriverError({ message: String(cause) }),
  });

const hands: Hands<DriverError> = {
  map: (app, window) =>
    attempt(async () =>
      decodeMap(await fox.call("map", { app, ...(window === undefined ? {} : { window }) })),
    ).pipe(
      Effect.catchIf(
        ({ message }) => window !== undefined && message.includes('"not_found"'),
        () => Effect.succeed({ windows: [] }),
      ),
    ),
  act: (target, step) =>
    attempt(() => fox.call("act", actInput(target, step))).pipe(
      Effect.flatMap(({ failed }) =>
        failed === undefined
          ? Effect.void
          : Effect.fail(new DriverError({ message: NodeUtil.inspect(failed) })),
      ),
    ),
  files: () => Effect.succeed([]),
};

async function run(task: TaughtTask, pick?: string) {
  const questions: Array<string> = [];
  let searches = 0;
  const from = performance.now();
  const exit = await Effect.runPromiseExit(
    playTask(
      task,
      valuesOf(task.fields, new Map(), (date) => dateFor(date, RUN_ON)),
      hands,
      {
        before: () => Effect.void,
        person: ({ words }) => Effect.sync(() => void questions.push(words)),
        control: ({ words }, why, candidates) => {
          searches += 1;
          const chosen = candidates.find(({ name }) => name === pick);
          return chosen === undefined
            ? Effect.fail(
                new DriverError({ message: `${words}: ${why} ${NodeUtil.inspect(candidates)}` }),
              )
            : Effect.succeed(chosen.id);
        },
      },
    ),
  );
  return { exit, questions, searches, took: performance.now() - from };
}

const failures: Array<string> = [];
const report = (name: string, fault: string | undefined, took: number, note = "") => {
  if (fault !== undefined) failures.push(name);
  say(
    `${fault === undefined ? "PASS" : "FAIL"} ${name} ${took.toFixed(0)} ms ${note}${fault ?? ""}`,
  );
};
const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

await fox.call("request_permission", { permission: "accessibility" });
for (const [name, sample] of Object.entries(TASKS)) {
  if (only !== undefined && !only.split(",").includes(name)) continue;
  const teacher = await open(name, {});
  const items = await show(sample);
  await teacher.close();
  const task = readRecording(items, SHOWN_ON, "linux");
  say(`== ${name}: ${items.length} recorded`);
  if (only !== undefined) for (const item of items) say(JSON.stringify(item));
  for (const item of task.items)
    for (const step of item.do === "each" ? item.steps : [item])
      say(
        `   ${item.do === "each" ? "each: " : ""}${stepWords(step, showMarks(task), task.system)}`,
      );
  if (JSON.stringify(items).includes("made-up-secret"))
    failures.push(`${name}: keeps the password`);

  const changes: ReadonlyArray<readonly [string, Change]> = [
    ["same", {}],
    ["narrow window", { narrow: true }],
    ["other row order", { reversed: true }],
    ["slow window", { slow: 2_500 }],
  ];
  for (const [title, change] of changes) {
    if (title.startsWith("slow") && !sample.opens) continue;
    if (title.startsWith("other") && name !== "orders" && name !== "form") continue;
    const app = await open(name, change);
    const { exit, took, questions, searches } = await run(task);
    await pause(200);
    const wanted = change.reversed === true ? sample.result.toReversed() : sample.result;
    const fault = Exit.isFailure(exit)
      ? Cause.pretty(exit.cause)
      : same(app.result(), wanted) && searches === 0
        ? undefined
        : JSON.stringify(app.result());
    report(
      `${name}, ${title}`,
      fault,
      took,
      questions.length > 0 ? `asked ${questions.length} ` : "",
    );
    await app.close();
  }

  const other = await open(name, { renamed: true });
  const first = await run(task, sample.other);
  await pause(200);
  report(
    `${name}, renamed button`,
    Exit.isSuccess(first.exit) && same(other.result(), sample.result) && first.searches === 1
      ? undefined
      : `${first.searches} ${JSON.stringify(other.result())} ${Exit.isFailure(first.exit) ? Cause.pretty(first.exit.cause) : ""}`,
    first.took,
  );
  await other.close();
  if (Exit.isSuccess(first.exit)) {
    const again = await open(name, { renamed: true });
    const second = await run(withLearned(task, first.exit.value.learned));
    await pause(200);
    report(
      `${name}, renamed button again`,
      Exit.isSuccess(second.exit) && same(again.result(), sample.result) && second.searches === 0
        ? undefined
        : JSON.stringify([again.result(), second.exit]),
      second.took,
    );
    await again.close();
  }

  if (sample.opens) {
    const without = await open(name, { missing: true });
    const { exit, took } = await run(task);
    report(
      `${name}, missing window`,
      Exit.isFailure(exit) && without.result().length === 0 ? undefined : JSON.stringify(exit),
      took,
    );
    await without.close();
  }
}
for (const [method, times] of fox.times) {
  const sorted = times.toSorted((one, two) => one - two);
  say(
    `${method}: ${times.length} calls, median ${sorted[times.length >> 1]!.toFixed(1)} ms, slowest ${sorted.at(-1)!.toFixed(0)} ms`,
  );
}
fox.end();
NodeFS.rmSync(root, { recursive: true });
say(failures.length === 0 ? "ALL PASSED" : `${failures.length} FAILED: ${failures.join("; ")}`);
process.exitCode = failures.length === 0 ? 0 : 1;
