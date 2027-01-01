import type { TaskControl, TaskItem, TaskStep, TaughtTask } from "@t3tools/contracts/taughtTasks";

const MARK = /\{\{([a-z][a-z0-9_]*(?:\.\d+)?)\}\}/gu;

/** Puts values in a text. A mark without a value stays as it is, so that it can be reported. */
export const fill = (text: string, values: ReadonlyMap<string, string>) =>
  text.replaceAll(MARK, (mark, name: string) => values.get(name) ?? mark);

export const marksIn = (text: string) => [...text.matchAll(MARK)].map((match) => match[1] ?? "");

const RISKY = new Set(
  `bin send submit buy purchase order pay checkout transfer delete remove erase trash discard approve
  confirm publish post release sign unsubscribe archive reset format overwrite replace merge
  senden absenden kaufen bestellen bezahlen löschen entfernen genehmigen bestätigen überweisen
  veröffentlichen verwerfen envoyer acheter payer commander supprimer approuver confirmer publier
  enviar comprar pagar eliminar borrar aprobar confirmar publicar inviare acquistare pagare
  eliminare approvare confermare verzenden kopen betalen verwijderen goedkeuren bevestigen`.split(
    /\s+/u,
  ),
);

/** Keys that send or delete in common apps. */
const RISKY_KEYS = new Set([
  "mod+enter",
  "mod+shift+d",
  "mod+backspace",
  "mod+delete",
  "mod+alt+backspace",
  "mod+shift+backspace",
  "delete",
]);

export const isRiskyName = (name: string) =>
  name
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .some((word) => RISKY.has(word));

/** Steps that send, buy, delete or approve always wait for a person. */
export const isRisky = (step: TaskStep) => {
  if (step.do === "menu") return (step.path ?? []).some(isRiskyName);
  if (step.do === "key") return RISKY_KEYS.has(step.keys ?? "");
  if (step.do !== "click" && step.do !== "drag") return false;
  const { control, to } = step;
  // The text of a row or a field is content. What it is dropped on can be the bin.
  const pressed = control !== undefined && !["row", "field", "text"].includes(control.role);
  return (
    (step.do === "click" && pressed && [control.name, ...(control.also ?? [])].some(isRiskyName)) ||
    (to !== undefined && isRiskyName(to.name))
  );
};

const ROLES: Readonly<Record<string, string>> = {
  menuitem: "menu item",
  choice: "menu",
  field: "field",
  text: "text",
  outline: "list",
  switch: "switch",
};

const roleOf = ({ role }: TaskControl) => ROLES[role] ?? role;

const nameOf = (control: TaskControl | undefined) => {
  if (control === undefined) return "";
  const row = control.row?.cells.find((cell) => cell !== "") ?? control.name;
  if (row !== "" && (control.role === "row" || control.name === "")) {
    return control.role === "row" ? `the row "${row}"` : `the ${roleOf(control)} of "${row}"`;
  }
  return control.name === "" ? `the ${roleOf(control)}` : `"${control.name}"`;
};

const MAC_MODIFIERS = [
  ["ctrl", "⌃"],
  ["alt", "⌥"],
  ["shift", "⇧"],
  ["mod", "⌘"],
] as const;
const MAC_KEYS: Readonly<Record<string, string>> = {
  enter: "Return",
  backspace: "Delete",
  delete: "Forward Delete",
};
const KEYS: Readonly<Record<string, string>> = {
  mod: "Ctrl",
  escape: "Esc",
  pageup: "Page Up",
  pagedown: "Page Down",
  left: "Left Arrow",
  right: "Right Arrow",
  up: "Up Arrow",
  down: "Down Arrow",
};

/** Keys as they stand on the keyboard: ⌘S on a Mac, Ctrl+S elsewhere. */
export const keyWords = (keys: string, system: TaughtTask["system"] = "macos") => {
  // The last key can be a plus itself.
  const [, before = "", last = keys] = /^(.*)\+(.+)$/u.exec(keys) ?? [];
  const held = before.split("+").filter((key) => key !== "");
  const isMac = system === "macos";
  const said = (key: string) =>
    (isMac ? MAC_KEYS[key] : undefined) ??
    KEYS[key] ??
    `${key.slice(0, 1).toUpperCase()}${key.slice(1)}`;
  return isMac
    ? `${MAC_MODIFIERS.flatMap(([key, sign]) => (held.includes(key) ? [sign] : [])).join("")}${said(last)}`
    : [...held, last].map(said).join("+");
};

/** One step in plain words, with `show` turning marks into what the reader calls them. */
export const stepWords = (
  step: TaskStep,
  show: (text: string) => string = (text) => text,
  system?: TaughtTask["system"],
) => {
  const name = nameOf(step.control);
  const where = step.window === "" ? step.app.name : step.window;
  if ((step.do === "set" || step.do === "type") && step.text === undefined)
    return `Types text in ${step.app.name}`;
  const said = () => {
    switch (step.do) {
      case "click":
        if (step.checked !== undefined && step.control?.role !== "radio")
          return `Turn ${step.checked ? "on" : "off"} ${name}`;
        if (step.button === "right") return `Right-click ${name}`;
        return `${(step.count ?? 1) > 1 ? "Double-click" : "Click"} ${name}`;
      case "set":
        if (step.control?.role === "choice") return `Choose "${step.text}" in ${name}`;
        return step.text === "" ? `Empty ${name}` : `Write "${step.text}" in ${name}`;
      case "type":
        return `Type "${step.text}"`;
      case "key":
        return `Press ${keyWords(step.keys ?? "", system)}`;
      case "menu":
        return `Choose ${(step.path ?? []).join(" > ")}`;
      case "copy":
        return `Take the text of ${name}`;
      case "drag":
        return `Drag ${name} to ${nameOf(step.to)}`;
      case "you":
        return `You fill in ${name}`;
    }
  };
  return show(`${said()} in ${where}`);
};

/** The name of a row, field or text is content, which can be what a person typed before. */
const withoutContent = ({ row: _row, ...control }: TaskControl): TaskControl => {
  const { role, nth } = control;
  return ["row", "field", "text"].includes(role)
    ? { role, name: "", path: [], nth }
    : { ...control, path: [] };
};

/** A window is often named after its text, so its title goes too. */
const stepWithoutTyped = (step: TaskStep): TaskStep => {
  const { text: _text, around: _around, windows: _windows, control, to, ...rest } = step;
  return {
    ...rest,
    window: "",
    ...(control === undefined ? {} : { control: withoutContent(control) }),
    ...(to === undefined ? {} : { to: withoutContent(to) }),
  };
};

/** A step of the task as it was saved, for someone who may not see what was typed. */
export const stepWordsWithoutText = (step: TaskStep, system?: TaughtTask["system"]) =>
  stepWords(stepWithoutTyped(step), (text) => text.replaceAll(MARK, "…"), system);

/** A whole task for someone who may not see what was typed. `stepWords` still names its steps. */
export const taskWithoutTyped = (task: TaughtTask): TaughtTask => ({
  ...task,
  fields: task.fields.map((field) => ({ ...field, value: "" })),
  items: task.items.map((item) => {
    if (item.do !== "each") return stepWithoutTyped(item);
    const { over } = item;
    return {
      ...item,
      over:
        over.kind === "rows" ? { ...over, window: "", table: withoutContent(over.table) } : over,
      steps: item.steps.map(stepWithoutTyped),
    };
  }),
});

export const showMarks = (task: TaughtTask) => {
  const names = new Map(task.fields.map(({ id, name }) => [id, name]));
  const rows = new Map<string, string>(
    task.items.flatMap((item) => {
      if (item.do !== "each" || item.over.kind === "rows") return [];
      const { field } = item.over;
      const columns = task.fields.find(({ id }) => id === field)?.columns ?? [];
      return columns.map((column, at) => [`row.${at + 1}`, column] as const);
    }),
  );
  return (text: string) =>
    text.replaceAll(MARK, (_, mark: string) => {
      if (mark.startsWith("row.")) return `[${rows.get(mark) ?? `column ${mark.slice(4)}`}]`;
      return `[${names.get(mark) ?? "copied text"}]`;
    });
};

export const loopWords = (item: Extract<TaskItem, { do: "each" }>, task: TaughtTask) => {
  const { over } = item;
  if (over.kind === "rows")
    return over.table.name === ""
      ? `For each row in ${over.window || over.app.name}`
      : `For each row of "${over.table.name}"`;
  const name = task.fields.find(({ id }) => id === over.field)?.name ?? over.field;
  return over.kind === "files" ? `For each file in [${name}]` : `For each line of [${name}]`;
};
