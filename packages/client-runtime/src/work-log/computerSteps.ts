import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import {
  dynamicToolSurface,
  isJavaScriptReplTool,
  meaningfulToolTitle,
} from "@t3tools/shared/toolActivity";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  EMPTY_COMPUTER_VARIABLES,
  appNameOf,
  computerAction,
  hostOf,
  isActionName,
  sameName,
  type ComputerAction,
  type ComputerPlace,
  type ComputerVariables,
} from "./computerActions.ts";
import { readComputerCode, type ReadComputerCode } from "./computerCode.ts";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;
export type ComputerToolCall = Pick<
  ToolItem,
  "toolName" | "input" | "title" | "toolSurface" | "toolIcon" | "toolSource"
> & { readonly output?: unknown };

/** What a step on the computer or in a browser did, without words, so every client can say it. */
export interface ComputerStep {
  readonly title?: string;
  readonly actions: ReadonlyArray<ComputerAction>;
  readonly place?: ComputerPlace;
  readonly places: ReadonlyArray<ComputerPlace>;
}

interface StepContext {
  readonly runId: string | null;
  readonly app?: ComputerPlace;
  readonly site?: ComputerPlace;
  readonly variables: ComputerVariables;
  readonly typed: ReadonlyArray<string>;
}

const START: StepContext = { runId: null, variables: EMPTY_COMPUTER_VARIABLES, typed: [] };
const NOT_RECORDED = "[not recorded]";
const MAX_TYPED = 50;

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const isWordPart = (sign: string | undefined) => sign !== undefined && /[\p{L}\p{N}]/u.test(sign);
/** Whether `text` stands in `shown` as words of its own. */
function holds(shown: string, text: string, least: number): boolean {
  const wanted = text.replaceAll(/\s+/gu, " ").trim().toLowerCase();
  if (wanted.length < least) return false;
  const all = shown.toLowerCase();
  for (let at = all.indexOf(wanted); at !== -1; at = all.indexOf(wanted, at + 1)) {
    if (!isWordPart(all[at - 1]) && !isWordPart(all[at + wanted.length])) return true;
  }
  return false;
}

function structuredCalls(
  tool: string,
  input: Readonly<Record<string, unknown>>,
): ReadonlyArray<ReadonlyArray<unknown>> | undefined {
  switch (tool) {
    case "computer_apps":
      return [[input.app === undefined ? "listapps" : "read", input]];
    case "computer_look":
      return [[input.region === undefined && input.picture === undefined ? "read" : "look", input]];
    case "computer_act":
      return Array.isArray(input.steps)
        ? input.steps.map((step) => [asRecord(step)?.do, step])
        : [];
    case "preview_act":
      return Array.isArray(input.steps)
        ? input.steps.map((step) => [asRecord(step)?.action, step])
        : [[input.action, input]];
    case "preview_open":
      return [["open", input]];
    case "preview_navigate":
      return [["navigate", input]];
    case "preview_snapshot":
      return [["look", input]];
    case "preview_wait_for":
      return [["wait", input]];
    default:
      return /^preview_(?:click|press|type|hover|select|drag|upload|scroll)$/u.test(tool)
        ? [[tool.slice("preview_".length), input]]
        : undefined;
  }
}

function readCalls(calls: ReadonlyArray<ReadonlyArray<unknown>>, given: ComputerPlace | undefined) {
  const actions: ComputerAction[] = [];
  const typed: string[] = [];
  let place = given;
  for (const [name, input] of calls) {
    if (typeof name !== "string") continue;
    const word = sameName(name);
    const about = asRecord(input);
    if (word === "focus" && about?.on !== undefined) continue;
    const verb = word === "snapshot" ? "look" : word;
    const result = computerAction(verb, [input]);
    if (result === undefined) continue;
    let { action } = result;
    if (result.typed === NOT_RECORDED) action = { kind: "type" };
    else if (result.typed !== undefined) typed.push(result.typed);
    if (action.kind === "open") {
      place = result.place ?? place;
      if (place === undefined) continue;
    }
    actions.push(place === undefined ? action : { ...action, place });
  }
  return { actions, typed, place };
}

/** The window a Fox computer call ended in, when its result is at hand. */
function resultApp(output: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  if (typeof output === "string") {
    if (!output.startsWith("{")) return undefined;
    try {
      return resultApp(JSON.parse(output), depth + 1);
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(output)) {
    for (const block of output) {
      const app = resultApp(asRecord(block)?.text, depth + 1);
      if (app !== undefined) return app;
    }
    return undefined;
  }
  const record = asRecord(output);
  if (record === undefined) return undefined;
  const window = asRecord(record.window) ?? asRecord(record.front);
  return appNameOf(window?.app) ?? resultApp(record.structuredContent ?? record.content, depth + 1);
}

function namedPlace(call: ComputerToolCall): ComputerPlace | undefined {
  const icons = [call.toolIcon, call.toolSource?.icon];
  for (const icon of icons) {
    if (icon?._tag === "website") {
      const name = hostOf(icon.pageUrl);
      if (name !== undefined) return { kind: "site", name };
    }
  }
  if (call.toolSurface === "browser") return undefined;
  for (const icon of icons) {
    if (icon?._tag !== "native-app") continue;
    const name = appNameOf(icon.app._tag === "app-id" ? icon.app.appId : icon.app.displayName);
    if (name !== undefined) return { kind: "app", name };
  }
  const name = call.toolSource?.kind === "computer" ? appNameOf(call.toolSource.name) : undefined;
  return name === undefined ? undefined : { kind: "app", name };
}

function readStep(
  call: ComputerToolCall,
  before: StepContext,
): { readonly step: ComputerStep; readonly after: StepContext } | undefined {
  const toolId = resolveT3McpToolId(call.toolName);
  const input = asRecord(call.input) ?? {};
  let read: Pick<ReadComputerCode, "actions" | "typed" | "places"> & {
    readonly variables?: ComputerVariables;
  };
  const surface =
    call.toolSurface ??
    (call.toolSource?.kind === "integration" ? undefined : call.toolSource?.kind);
  let browser = surface === "browser";
  let title: string | undefined;
  const calls =
    toolId === undefined || toolId === null ? undefined : structuredCalls(toolId, input);
  if (calls !== undefined) {
    browser = toolId!.startsWith("preview_");
    const app = browser ? undefined : appNameOf(input.app);
    const result = readCalls(calls, app === undefined ? undefined : { kind: "app", name: app });
    const ended = browser ? undefined : resultApp(call.output);
    const last = ended === undefined ? result.place : ({ kind: "app", name: ended } as const);
    read = {
      ...result,
      actions: result.actions.map((action) =>
        action.place === undefined && last !== undefined ? { ...action, place: last } : action,
      ),
      places: last === undefined ? [] : [last],
    };
  } else if (isJavaScriptReplTool(call.toolName)) {
    if (surface === undefined && dynamicToolSurface(call.toolName, input) === undefined) {
      return undefined;
    }
    title = meaningfulToolTitle(call.toolName, input, call.title);
    read = readComputerCode(typeof input.code === "string" ? input.code : "", before.variables);
  } else {
    const name = sameName(call.toolName?.split(/__|[./]/u).at(-1) ?? "");
    if (toolId || surface === undefined) return undefined;
    const given = [input.app, input.appName, input.application, input.bundleId]
      .map(appNameOf)
      .find((app) => app !== undefined);
    const result = readCalls(
      isActionName(name.replace(/^browser/u, "")) ? [[name.replace(/^browser/u, ""), input]] : [],
      given === undefined ? undefined : { kind: "app", name: given },
    );
    read = { ...result, places: result.place === undefined ? [] : [result.place] };
  }

  const sameRun = (id: StepContext) => (browser ? (id.site ?? id.app) : (id.app ?? id.site));
  const fallback = read.places.at(-1) ?? namedPlace(call) ?? sameRun(before);
  const shown = [title, ...read.actions.map((action) => action.target)];
  const isPrivate = (text: string) =>
    read.typed.some((typed) => holds(text, typed, 3) || text === typed) ||
    before.typed.some((typed) => holds(text, typed, 8) || text === typed);
  const hidden = new Set(shown.filter((text) => text !== undefined && isPrivate(text)));
  const actions = read.actions.map((action): ComputerAction => {
    const { target, ...rest } = action;
    const place = action.place ?? (action.kind === "list" ? undefined : fallback);
    return {
      ...rest,
      ...(target === undefined || hidden.has(target) ? {} : { target }),
      ...(place === undefined ? {} : { place }),
    };
  });
  const used = [
    ...new Map(
      actions.flatMap(({ place }) => (place === undefined ? [] : [[place.name, place] as const])),
    ).values(),
  ];
  const places = used.length > 0 ? used : fallback === undefined ? [] : [fallback];
  const last = places.at(-1);
  const variables = read.variables ?? before.variables;
  return {
    step: {
      ...(title === undefined || hidden.has(title) ? {} : { title }),
      actions,
      places,
      ...(last === undefined ? {} : { place: last }),
    },
    after: {
      ...before,
      variables,
      typed: [...before.typed, ...read.typed].slice(-MAX_TYPED),
      ...(last === undefined ? {} : last.kind === "app" ? { app: last } : { site: last }),
    },
  };
}

interface KnownStep {
  readonly before: StepContext;
  readonly after: StepContext;
  readonly step: ComputerStep | undefined;
}
// A step reads the same as long as the steps before it do, so a streaming chat reads only new ones.
const knownSteps = new WeakMap<ToolItem, KnownStep>();

function stepAfter(item: ToolItem, before: StepContext): KnownStep {
  const known = knownSteps.get(item);
  if (known?.before === before) return known;
  const start =
    before.runId === item.runId
      ? before
      : { runId: item.runId, variables: before.variables, typed: before.typed };
  const read = readStep(item, start);
  const next = { before, step: read?.step, after: read?.after ?? before };
  knownSteps.set(item, next);
  return next;
}

/** The computer and browser steps of a chat, each read with what the steps before it said. */
export function computerStepsOf(
  rows: ReadonlyArray<{ readonly item: OrchestrationV2TurnItem }>,
): ReadonlyMap<OrchestrationV2TurnItem, ComputerStep> {
  const steps = new Map<OrchestrationV2TurnItem, ComputerStep>();
  let context = START;
  for (const { item } of rows) {
    if (item.type !== "dynamic_tool") continue;
    const { after, step } = stepAfter(item, context);
    context = after;
    if (step !== undefined) steps.set(item, step);
  }
  return steps;
}

/** One step by itself, for places that do not have the chat. */
export function computerStepOf(call: ComputerToolCall): ComputerStep | undefined {
  return readStep(call, START)?.step;
}

export type ComputerStepStatus =
  | "inProgress"
  | "completed"
  | "failed"
  | "declined"
  | "stopped"
  | "idle"
  | "other";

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
  if (status === "failed") return resolve(msg`Failed · ${{ label }}`);
  if (status === "declined") return resolve(msg`Declined · ${{ label }}`);
  if (status === "stopped") return resolve(msg`Stopped · ${{ label }}`);
  return label;
}

const LOOKS: ReadonlySet<string> = new Set(["read", "look", "wait", "list", "hover"]);

/** Whether a step changed something, so that a closed group can name the last one that did. */
export const computerStepActs = (step: ComputerStep): boolean =>
  step.actions.length === 0
    ? step.title !== undefined
    : step.actions.some((action) => !LOOKS.has(action.kind));

const typedNote = (count: number) => `[${count} characters]`;

/** The input of a call as its details show it, with every typed text left out. */
export function withoutTypedInput(toolName: string | null | undefined, input: unknown): unknown {
  const record = asRecord(input);
  if (record === undefined) return input;
  if (isJavaScriptReplTool(toolName) && typeof record.code === "string") {
    const { spans, typed } = readComputerCode(record.code);
    if (spans.length === 0 && typed.length === 0) return input;
    let code = "";
    let done = 0;
    for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
      if (start < done) continue;
      code += `${record.code.slice(done, start)}"${typedNote(end - start - 2)}"`;
      done = end;
    }
    code += record.code.slice(done);
    const title = typeof record.title === "string" ? withoutTypedOutput(record.title, typed) : null;
    return { ...record, code, ...(title === null ? {} : { title }) };
  }
  if (
    !/(?:^|[._])(?:type|type_text|set_value|fill|preview_act|computer_act)$/iu.test(toolName ?? "")
  ) {
    return input;
  }
  const hide = (value: unknown): unknown => {
    const part = asRecord(value);
    if (part === undefined) return value;
    const verb = part.do ?? part.action;
    if (typeof verb === "string" && !["type", "set", "fill"].includes(verb)) return value;
    const shown = { ...part };
    for (const key of ["text", "value"]) {
      const text = shown[key];
      if (typeof text === "string" && text !== NOT_RECORDED)
        shown[key] = typedNote([...text].length);
    }
    return shown;
  };
  return Array.isArray(record.steps) ? { ...record, steps: record.steps.map(hide) } : hide(record);
}

/** Texts a call typed, so that its own result does not show them either. */
export function typedTextsOf(toolName: string | null | undefined, input: unknown) {
  const code = asRecord(input)?.code;
  return isJavaScriptReplTool(toolName) && typeof code === "string"
    ? readComputerCode(code).typed
    : [];
}

export function withoutTypedOutput(text: string, typed: ReadonlyArray<string>): string {
  return typed
    .filter((entry) => entry.trim().length >= 3)
    .sort((a, b) => b.length - a.length)
    .reduce((kept, entry) => kept.replaceAll(entry, typedNote([...entry].length)), text);
}
