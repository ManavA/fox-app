import type { TaskCandidate, TaskControl } from "@t3tools/contracts/taughtTasks";
import * as Schema from "effect/Schema";

export const WindowNode = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  nth: Schema.Int,
  name: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
  /** Where the node that holds it is in the list. */
  in: Schema.optionalKey(Schema.Int),
  secure: Schema.optionalKey(Schema.Boolean),
  disabled: Schema.optionalKey(Schema.Boolean),
  focused: Schema.optionalKey(Schema.Boolean),
  selected: Schema.optionalKey(Schema.Boolean),
  checked: Schema.optionalKey(Schema.Boolean),
  /** How many rows a table has, also those that are not listed. */
  rows: Schema.optionalKey(Schema.Int),
});
export type WindowNode = typeof WindowNode.Type;

export const WindowMap = Schema.Struct({
  windows: Schema.Array(
    Schema.Struct({ id: Schema.String, title: Schema.String, focused: Schema.Boolean }),
  ),
  nodes: Schema.optionalKey(Schema.Array(WindowNode)),
  truncated: Schema.optionalKey(Schema.Boolean),
});
export type WindowMap = typeof WindowMap.Type;

export type Found =
  | { readonly kind: "one"; readonly node: WindowNode }
  | { readonly kind: "none" | "many"; readonly candidates: ReadonlyArray<TaskCandidate> };

const PLACES: ReadonlySet<string> = new Set(
  "window dialog table outline list row tabs toolbar page".split(" "),
);
const CELLS: ReadonlySet<string> = new Set(["text", "field", "cell", "link"]);
const MOST_CANDIDATES = 12;

export const plain = (text: string) =>
  text
    .trim()
    .replaceAll(/\s+/gu, " ")
    .replace(/(?:\.\.\.|…)$/u, "")
    .trimEnd()
    .toLowerCase();

const holders = (nodes: ReadonlyArray<WindowNode>, node: WindowNode) => {
  const all: Array<WindowNode> = [];
  for (let at = node.in; at !== undefined; at = nodes[at]?.in) {
    const holder = nodes[at];
    if (holder === undefined) break;
    all.push(holder);
  }
  return all;
};

const inside = (nodes: ReadonlyArray<WindowNode>, outer: WindowNode) =>
  nodes.filter((node) => holders(nodes, node).includes(outer));

/** The texts of a row, as the helper lists them while it records. */
export const cellsOf = (nodes: ReadonlyArray<WindowNode>, row: WindowNode): Array<string> => {
  const read = (holder: WindowNode): Array<string> => {
    const at = nodes.indexOf(holder);
    return nodes
      .filter((node) => node.in === at && node.secure !== true)
      .flatMap((node) => {
        const text = [node.name, node.value].find(
          (text) => text !== undefined && text.trim() !== "",
        );
        return text !== undefined && CELLS.has(node.role) ? [text.trim()] : read(node);
      });
  };
  const cells = read(row);
  return cells.length === 0 && row.name !== undefined ? [row.name] : cells;
};

const TABLES: ReadonlySet<string> = new Set(["table", "outline", "list"]);

export const findTable = (nodes: ReadonlyArray<WindowNode>, wanted: TaskControl) => {
  const tables = nodes.filter(({ role }) => TABLES.has(role));
  const named = tables.filter((table) => plain(table.name ?? "") === plain(wanted.name));
  if (named.length === 1) return named[0];
  if (named.length > 1) return byPlace(nodes, named, wanted)[0];
  return tables.length === 1 && wanted.name === "" ? tables[0] : undefined;
};

export const rowsOf = (nodes: ReadonlyArray<WindowNode>, table: WindowNode) =>
  inside(nodes, table).filter((node) => node.role === "row");

const matchesRow = (cells: ReadonlyArray<string>, wanted: ReadonlyArray<string>) => {
  const said = wanted.filter((cell) => cell !== "");
  const [first] = said;
  if (first === undefined || !cells.some((cell) => plain(cell) === plain(first))) return 0;
  return said.filter((cell) => cells.some((other) => plain(other) === plain(cell))).length;
};

/** The rows that fit best. More than one means that nothing tells them apart. */
export const findRows = (
  nodes: ReadonlyArray<WindowNode>,
  { table, cells }: { readonly table: string; readonly cells: ReadonlyArray<string> },
) => {
  const holder = nodes.filter(
    (node) => TABLES.has(node.role) && (table === "" || plain(node.name ?? "") === plain(table)),
  );
  const rows = nodes.filter(
    (node) => node.role === "row" && holders(nodes, node).some((outer) => holder.includes(outer)),
  );
  const scored = rows.map((row) => ({ row, fits: matchesRow(cellsOf(nodes, row), cells) }));
  const best = Math.max(1, ...scored.map(({ fits }) => fits));
  return scored.filter(({ fits }) => fits === best).map(({ row }) => row);
};

const placeOf = (nodes: ReadonlyArray<WindowNode>, node: WindowNode) =>
  holders(nodes, node)
    .filter(({ role, name }) => PLACES.has(role) || (name ?? "") !== "")
    .map(({ role, name }) => `${role} ${role === "window" ? "" : plain(name ?? "")}`)
    .toReversed();

const byPlace = (
  nodes: ReadonlyArray<WindowNode>,
  found: ReadonlyArray<WindowNode>,
  wanted: TaskControl,
) => {
  const path = wanted.path.map(
    ({ role, name }) => `${role} ${role === "window" ? "" : plain(name)}`,
  );
  const scored = found.map((node) => {
    const own = placeOf(nodes, node);
    const same = own.filter((place) => path.includes(place)).length;
    return { node, fits: same * 2 - Math.abs(own.length - path.length) };
  });
  const best = Math.max(...scored.map(({ fits }) => fits));
  const near = scored.filter(({ fits }) => fits === best).map(({ node }) => node);
  if (near.length < 2) return near;
  const same = near.filter(({ nth }) => nth === wanted.nth);
  return same.length === 1 ? same : near;
};

const toCandidate = (nodes: ReadonlyArray<WindowNode>, node: WindowNode): TaskCandidate => ({
  id: node.id,
  role: node.role,
  name: node.name ?? "",
  near: placeOf(nodes, node)
    .filter((place) => !place.startsWith("window"))
    .join(", "),
});

const ALIKE: ReadonlyArray<ReadonlySet<string>> = [
  new Set(["button", "link", "tab", "menuitem"]),
  new Set(["checkbox", "switch"]),
  new Set(["text", "cell", "field"]),
];
const isAlike = (one: string, other: string) =>
  one === other || ALIKE.some((roles) => roles.has(one) && roles.has(other));

/**
 * Finds a control by role, name and place. It answers `one` only when nothing else fits as well:
 * a wrong click costs more than a question.
 */
export const findControl = (
  nodes: ReadonlyArray<WindowNode>,
  wanted: TaskControl,
  /** The row of this round, when the task knows it. */
  known?: WindowNode,
): Found => {
  let within = nodes;
  if (wanted.row !== undefined && (known !== undefined || wanted.row.cells.some((c) => c !== ""))) {
    const rows = known === undefined ? findRows(nodes, wanted.row) : [known];
    const [row] = rows;
    if (rows.length !== 1 || row === undefined) {
      return {
        kind: rows.length === 0 ? "none" : "many",
        candidates: rows.slice(0, MOST_CANDIDATES).map((row) => ({
          ...toCandidate(nodes, row),
          name: cellsOf(nodes, row).join(", "),
        })),
      };
    }
    if (wanted.role === "row") return { kind: "one", node: row };
    within = inside(nodes, row);
  }
  const names = [wanted.name, ...(wanted.also ?? [])].map(plain);
  const alike = within.filter(({ role }) => isAlike(role, wanted.role));
  const exact = alike.filter(({ name }) => names.includes(plain(name ?? "")));
  const same = exact.some(({ role }) => role === wanted.role)
    ? exact.filter(({ role }) => role === wanted.role)
    : exact;
  // Without a name only the place is left, so the place has to be the same one.
  const near = wanted.name === "" ? same.filter(({ nth }) => nth === wanted.nth) : same;
  const best = near.length === 0 ? [] : byPlace(nodes, near, wanted);
  const [node] = best;
  if (best.length === 1 && node !== undefined) return { kind: "one", node };
  const others = best.length > 1 ? best : alike.length > 0 ? sortByPlace(nodes, alike, wanted) : [];
  return {
    kind: best.length > 1 ? "many" : "none",
    candidates: others.slice(0, MOST_CANDIDATES).map((node) => toCandidate(nodes, node)),
  };
};

const sortByPlace = (
  nodes: ReadonlyArray<WindowNode>,
  found: ReadonlyArray<WindowNode>,
  wanted: TaskControl,
) => {
  const first = byPlace(nodes, found, wanted);
  return [...first, ...found.filter((node) => !first.includes(node))];
};

const words = (title: string) =>
  new Set(
    plain(title)
      .split(/[^\p{L}]+/u)
      .filter((word) => word.length > 1),
  );

/** 2: the same title. 1: only numbers, dates or few words differ. 0: another window. */
export const titleFits = (title: string, wanted: string) => {
  if (plain(title) === plain(wanted)) return 2;
  const [own, other] = [words(title), words(wanted)];
  if (own.size === 0 || other.size === 0) return 0;
  const shared = [...own].filter((word) => other.has(word)).length;
  return shared * 2 > Math.max(own.size, other.size) ? 1 : 0;
};
