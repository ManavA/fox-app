import type { RecordedItem, TaskControl } from "@t3tools/contracts/taughtTasks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { cellsOf, type WindowMap, type WindowNode } from "./findControl.ts";
import type { Hands } from "./playTask.ts";

class NoWindow extends Schema.TaggedError<NoWindow>()("NoWindow", {}) {}

/** A control of the test app. `key` is what the system would call the same element. */
export interface Part {
  readonly key: string;
  readonly role: string;
  readonly name?: string;
  readonly value?: string;
  readonly secure?: boolean;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly checked?: boolean;
  readonly parts?: ReadonlyArray<Part>;
  readonly click?: () => void;
  readonly set?: (text: string) => void;
  readonly drop?: (from: string) => void;
}

export interface TestWindow {
  readonly key: string;
  readonly app: string;
  readonly title: string;
  readonly parts: ReadonlyArray<Part>;
  readonly menu?: (path: ReadonlyArray<string>) => void;
  readonly key_?: (keys: string) => void;
}

/** One small app for each task. `windows` is read anew each time, as a system does. */
export interface TestApp {
  readonly windows: () => ReadonlyArray<TestWindow>;
  readonly result: () => unknown;
}

export interface Change {
  /** A narrow window shows more things around the task, and its title says so. */
  readonly narrow?: boolean;
  readonly reversed?: boolean;
  readonly renamed?: boolean;
  /** Windows appear only after this time. */
  readonly slow?: number;
  readonly missing?: boolean;
}

export const button = (
  key: string,
  name: string,
  click: () => void,
  more: Partial<Part> = {},
): Part => ({
  key,
  role: "button",
  name,
  click,
  ...more,
});
export const field = (
  key: string,
  name: string,
  value: string,
  set: (text: string) => void,
): Part => ({
  key,
  role: "field",
  name,
  value,
  set,
});
export const table = (
  name: string,
  rows: ReadonlyArray<
    Partial<Part> & { readonly key: string; readonly cells: ReadonlyArray<string> }
  >,
): Part => ({
  key: `table ${name}`,
  role: "table",
  name,
  parts: rows.map(({ cells, parts = [], ...row }) => ({
    role: "row",
    ...row,
    parts: [
      ...cells.map((cell, at) => ({ key: `${row.key} ${at}`, role: "text", name: cell })),
      ...parts,
    ],
  })),
});

const flatten = (window: TestWindow) => {
  const nodes: Array<WindowNode> = [];
  const parts = new Map<string, Part>();
  const visit = (part: Part, parent: number | undefined, nth: number) => {
    const { key, role, parts: inner = [] } = part;
    const id = `${window.key}/${key}`;
    parts.set(id, part);
    nodes.push({
      id,
      role,
      nth,
      ...(part.name === undefined ? {} : { name: part.name }),
      ...(part.value === undefined ? {} : { value: part.value }),
      ...(parent === undefined ? {} : { in: parent }),
      ...(part.secure === true ? { secure: true } : {}),
      ...(part.disabled === true ? { disabled: true } : {}),
      ...(part.selected === true ? { selected: true } : {}),
      ...(part.checked === undefined ? {} : { checked: part.checked }),
    });
    const at = nodes.length - 1;
    const seen = new Map<string, number>();
    for (const child of inner) {
      const next = seen.get(child.role) ?? 0;
      seen.set(child.role, next + 1);
      visit(child, at, next);
    }
  };
  visit({ key: "", role: "window", name: window.title, parts: window.parts }, undefined, 0);
  return { nodes, parts };
};

/** Does a task by hand in the test app, and writes down what the Mac helper would. */
export const person = (app: TestApp) => {
  const items: Array<RecordedItem> = [];
  let at = 0;
  const see = (title: string) => {
    const window = app.windows().find((window) => window.title.startsWith(title));
    if (window === undefined) throw new Error(`No window ${title}`);
    return window;
  };
  const controlOf = (window: TestWindow, key: string) => {
    const { nodes, parts } = flatten(window);
    const id = `${window.key}/${key}`;
    const node = nodes.find((node) => node.id === id);
    const part = parts.get(id);
    if (node === undefined || part === undefined) throw new Error(`No control ${key}`);
    const around: Array<WindowNode> = [];
    for (let up = node.in; up !== undefined; up = nodes[up]?.in) around.unshift(nodes[up]!);
    const row = [...around, node].findLast(({ role }) => role === "row");
    const holder = around.findLast(({ role }) => role === "table");
    const control: TaskControl = {
      role: node.role,
      name: node.name ?? "",
      path: around.map(({ role, name = "" }) => ({ role, name })),
      nth: node.nth,
      ...(row === undefined
        ? {}
        : { row: { table: holder?.name ?? "", index: row.nth, cells: cellsOf(nodes, row) } }),
    };
    return { control, part };
  };
  const write = (window: TestWindow, item: Omit<RecordedItem, "at" | "app" | "window">) => {
    at += 700;
    items.push({
      at,
      app: { id: `com.example.${window.app}`, name: window.app },
      window: window.title,
      ...item,
    });
  };
  return {
    items,
    click: (title: string, key: string) => {
      const window = see(title);
      const { control, part } = controlOf(window, key);
      write(window, {
        do: "click",
        control,
        count: 1,
        ...(part.checked === undefined ? {} : { checked: !part.checked }),
      });
      part.click?.();
    },
    set: (title: string, key: string, text: string) => {
      const window = see(title);
      const { control, part } = controlOf(window, key);
      write(window, { do: "click", control, count: 1 });
      write(
        window,
        part.secure === true ? { do: "secret", control } : { do: "set", control, text },
      );
      part.set?.(text);
    },
    copy: (title: string, key: string) => {
      const window = see(title);
      const { control, part } = controlOf(window, key);
      const text = part.value ?? part.name ?? "";
      write(window, { do: "copy", control, text, value: text });
      return text;
    },
    drag: (title: string, key: string, to: string) => {
      const window = see(title);
      const target = controlOf(window, to);
      write(window, {
        do: "drag",
        control: controlOf(window, key).control,
        to: target.control,
      });
      target.part.drop?.(key);
    },
    menu: (title: string, ...path: ReadonlyArray<string>) => {
      const window = see(title);
      write(window, { do: "menu", path, control: controlOf(window, "").control });
      window.menu?.(path);
    },
    press: (title: string, keys: string) => {
      const window = see(title);
      write(window, { do: "key", keys, control: controlOf(window, "").control });
      window.key_?.(keys);
    },
  };
};

/** The same app as computer control sees it. `log` holds what was done in it. */
export const handsFor = (app: TestApp, change: Change = {}, log: Array<string> = []) => {
  const born = new Map<string, number>();
  const visible = Effect.map(Clock.currentTimeMillis, (now) =>
    app.windows().filter(({ key }) => {
      if (!born.has(key)) born.set(key, now);
      return now - (born.get(key) ?? now) >= (change.slow ?? 0);
    }),
  );
  const nameOf = (id: string) => id.replace("com.example.", "");
  const hands: Hands<NoWindow> = {
    map: (id, wanted) =>
      Effect.map(visible, (all): WindowMap => {
        const windows = all.filter((window) => window.app === nameOf(id));
        const window = windows.find(({ key }) => key === wanted);
        return {
          windows: windows.map(({ key, title }, at) => ({ id: key, title, focused: at === 0 })),
          ...(window === undefined ? {} : { nodes: flatten(window).nodes }),
        };
      }),
    act: ({ window: id }, step) =>
      Effect.flatMap(visible, (all) =>
        Effect.suspend(() => {
          if (step.do === "open") return Effect.void;
          const window = all.find(({ key }) => key === id);
          if (window === undefined) return Effect.fail(new NoWindow());
          const { parts } = flatten(window);
          const part = parts.get(String(step.on));
          log.push(
            [step.do, part?.name ?? step.keys ?? String(step.path ?? ""), step.text]
              .filter((word) => word !== undefined)
              .join(" "),
          );
          if (step.do === "click") part?.click?.();
          if (step.do === "set") part?.set?.(String(step.text));
          if (step.do === "menu") window.menu?.(step.path as ReadonlyArray<string>);
          if (step.do === "key") window.key_?.(String(step.keys));
          if (step.do === "drag")
            parts
              .get((step.to as { on: string }).on)
              ?.drop?.(String(step.on).slice(window.key.length + 1));
          return Effect.void;
        }),
      ),
    files: () => Effect.succeed(["april.csv", "march.csv", "may.csv"]),
  };
  return hands;
};
