import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import type { ComputerAction, ComputerPlace } from "./computerActions.ts";
import type { ComputerStep, ComputerWay } from "./computerSteps.ts";

export type ComputerStepStatus =
  | "inProgress"
  | "completed"
  | "failed"
  | "declined"
  | "stopped"
  | "idle"
  | "other";

const BROWSERS =
  /^(?:(?:google )?chrome(?: canary| beta| dev)?|chromium|safari(?: technology preview)?|firefox|microsoft edge|arc|brave(?: browser)?|opera|vivaldi|zen(?: browser)?|orion|dia)$/iu;
const opensTab = ({ keys, place }: ComputerAction) =>
  place?.kind === "app" &&
  BROWSERS.test(place.name) &&
  (keys === "Command-T" || keys === "Ctrl/Cmd-T" || keys === "Control-T");

function actionWords(action: ComputerAction, done: boolean, alone: boolean, resolve: M): string {
  const { target, place, keys, count } = action;
  const name = place?.name;
  switch (action.kind) {
    case "open":
      return resolve(done ? msg`Opened ${{ app: name! }}` : msg`Opening ${{ app: name! }}`);
    case "click":
      if (target === undefined) return resolve(done ? msg("Clicked") : msg("Clicking"));
      return resolve(done ? msg`Clicked ${{ target }}` : msg`Clicking ${{ target }}`);
    case "type":
      if (count === undefined) return resolve(done ? msg("Typed") : msg("Typing"));
      return resolve(
        done
          ? msg`${plural({ count }, { one: part`Typed ${{ count }} character`, other: part`Typed ${{ count }} characters` })}`
          : msg`${plural({ count }, { one: part`Typing ${{ count }} character`, other: part`Typing ${{ count }} characters` })}`,
      );
    case "key":
      if (opensTab(action))
        return resolve(done ? msg("Opened a new tab") : msg("Opening a new tab"));
      if (keys === undefined) return resolve(done ? msg("Pressed a key") : msg("Pressing a key"));
      return resolve(done ? msg`Pressed ${{ keys }}` : msg`Pressing ${{ keys }}`);
    case "scroll":
      return resolve(done ? msg("Scrolled") : msg("Scrolling"));
    case "drag":
      return resolve(done ? msg("Dragged") : msg("Dragging"));
    case "choose":
      if (target === undefined)
        return resolve(done ? msg("Made a selection") : msg("Making a selection"));
      return resolve(done ? msg`Chose ${{ target }}` : msg`Choosing ${{ target }}`);
    case "hover":
      return resolve(done ? msg("Moved the pointer") : msg("Moving the pointer"));
    case "wait":
      return resolve(done ? msg("Waited") : msg("Waiting"));
    case "upload":
      return resolve(done ? msg("Added files") : msg("Adding files"));
    case "list":
      return resolve(done ? msg("Looked at the open apps") : msg("Looking at the open apps"));
    case "read":
      if (name === undefined)
        return resolve(done ? msg("Read the screen") : msg("Reading the screen"));
      return resolve(
        done ? msg`Read what ${{ app: name }} shows` : msg`Reading what ${{ app: name }} shows`,
      );
    case "look":
      if (name === undefined)
        return resolve(done ? msg("Looked at the screen") : msg("Looking at the screen"));
      if (alone && place?.kind === "app") {
        return resolve(
          done
            ? msg`Looked at the screen of ${{ app: name }}`
            : msg`Looking at the screen of ${{ app: name }}`,
        );
      }
      return resolve(done ? msg`Looked at ${{ app: name }}` : msg`Looking at ${{ app: name }}`);
  }
}

const NAMES_PLACE = new Set(["open", "read", "look", "list"]);

function withPlace(words: string, place: ComputerPlace | undefined, resolve: M): string {
  if (place === undefined) return words;
  return resolve(
    place.kind === "site"
      ? msg`${{ step: words }} on ${{ site: place.name }}`
      : msg`${{ step: words }} in ${{ app: place.name }}`,
  );
}

/** The actions worth words: repeats become one, and looking around gives way to doing. */
function tellingActions(all: ReadonlyArray<ComputerAction>): ComputerAction[] {
  const merged: ComputerAction[] = [];
  for (const action of all) {
    const last = merged.at(-1);
    if (
      last?.kind !== action.kind ||
      last.place?.name !== action.place?.name ||
      (last.target !== action.target && last.target !== undefined) ||
      last.keys !== action.keys
    ) {
      merged.push(action);
      continue;
    }
    if (action.kind === "type") {
      const { count: _count, ...rest } = last;
      merged[merged.length - 1] =
        last.count === undefined || action.count === undefined
          ? rest
          : { ...rest, count: last.count + action.count };
    } else merged[merged.length - 1] = { ...last, ...action };
  }
  const idle = (action: ComputerAction) => ["wait", "list", "hover"].includes(action.kind);
  let actions = merged.some((action) => !idle(action))
    ? merged.filter((action) => !idle(action))
    : merged.slice(0, 1);
  const looks = (action: ComputerAction) => action.kind === "read" || action.kind === "look";
  actions = actions.filter(
    (action, index) =>
      action.kind !== "read" ||
      !actions.some(
        (other, at) =>
          at !== index && other.kind === "look" && other.place?.name === action.place?.name,
      ),
  );
  return actions.length > 3 && actions.some((action) => !looks(action))
    ? actions.filter((action) => !looks(action))
    : actions;
}

const lowered = (words: string, action: ComputerAction) =>
  [action.keys, action.target, action.place?.name].some(
    (value) => value !== undefined && words.startsWith(value),
  )
    ? words
    : words.charAt(0).toLowerCase() + words.slice(1);

function actionsWords(all: ReadonlyArray<ComputerAction>, done: boolean, resolve: M): string {
  const actions = tellingActions(all);
  const kept = actions.length > 3 ? actions.slice(0, 2) : actions;
  const more = actions.length - kept.length;
  const words = kept.map((action, index) => {
    const text = actionWords(action, done, actions.length === 1, resolve);
    const name = action.place?.name;
    const said =
      NAMES_PLACE.has(action.kind) ||
      (more === 0 && kept[index + 1]?.place?.name === name) ||
      (kept[0]!.kind === "open" && kept[0]!.place?.name === name) ||
      more > 0;
    const full = said ? text : withPlace(text, action.place, resolve);
    return index === 0 ? full : lowered(full, action);
  });
  if (more > 0) {
    const list = resolve(
      msg`${{ first: words[0]! }}, ${{ second: words[1]! }} and ${{ count: more }} more`,
    );
    const names = new Set(actions.map((action) => action.place?.name));
    return NAMES_PLACE.has(kept[0]!.kind) || names.size > 1
      ? list
      : withPlace(list, kept[0]!.place, resolve);
  }
  if (words.length === 2) return resolve(msg`${{ first: words[0]! }} and ${{ second: words[1]! }}`);
  if (words.length === 3) {
    return resolve(
      msg`${{ first: words[0]! }}, ${{ second: words[1]! }} and ${{ third: words[2]! }}`,
    );
  }
  return words[0]!;
}

function wayWords(way: ComputerWay, label: string, resolve: M): string {
  switch (way) {
    case "myChrome":
      return resolve(msg`In your Chrome · ${{ label }}`);
    case "foxBrowser":
      return resolve(msg`In Fox's browser · ${{ label }}`);
    case "mouse":
      return resolve(msg`With the mouse · ${{ label }}`);
  }
}

/** The step in one line, or undefined when neither an action nor a place is known. */
export function computerStepWords(
  step: ComputerStep,
  status: ComputerStepStatus,
  resolve: M = mSource,
): string | undefined {
  const done = status === "completed" || status === "idle";
  const place = step.place?.name;
  const nowhere =
    place === undefined &&
    step.actions.some((action) => !NAMES_PLACE.has(action.kind) && action.target === undefined);
  const label =
    step.title ??
    (step.actions.length > 0
      ? nowhere
        ? resolve(msg`${{ step: actionsWords(step.actions, done, resolve) }} on this computer`)
        : actionsWords(step.actions, done, resolve)
      : place === undefined
        ? undefined
        : resolve(done ? msg`Used ${{ names: place }}` : msg`Using ${{ names: place }}`));
  if (label === undefined) return undefined;
  const said = step.way === undefined ? label : wayWords(step.way, label, resolve);
  if (status === "failed") return resolve(msg`Failed · ${{ label: said }}`);
  if (status === "declined") return resolve(msg`Declined · ${{ label: said }}`);
  if (status === "stopped") return resolve(msg`Stopped · ${{ label: said }}`);
  return said;
}
