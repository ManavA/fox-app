import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { dynamicToolSurface, isJavaScriptReplTool, meaningfulToolTitle } from "./toolActivity.ts";
import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";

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
import {
  isTypingStep,
  isTypingTool,
  readComputerCode,
  typedValues,
  TYPED_FIELDS,
  TYPING_LISTS,
  type ReadComputerCode,
} from "./computerCode.ts";
import { isToolScript, toolScriptCalls } from "./toolScript.ts";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;
export type ComputerToolCall = Pick<
  ToolItem,
  "toolName" | "input" | "title" | "toolSurface" | "toolIcon" | "toolSource"
> & { readonly output?: unknown; readonly status?: string };

/** How an agent reaches a page or an app. Background control of an app has no name of its own. */
export const COMPUTER_WAYS = ["myChrome", "foxBrowser", "mouse"] as const;
export type ComputerWay = (typeof COMPUTER_WAYS)[number];

/** What a step on the computer or in a browser did, without words, so every client can say it. */
export interface ComputerStep {
  readonly title?: string;
  /** Set only on the first step of its way, so a chat does not repeat it. */
  readonly way?: ComputerWay;
  readonly actions: ReadonlyArray<ComputerAction>;
  readonly place?: ComputerPlace;
  readonly places: ReadonlyArray<ComputerPlace>;
}

export interface StepContext {
  readonly runId: string | null;
  readonly app?: ComputerPlace;
  readonly site?: ComputerPlace;
  /** The browser of the current tab and of each known tab, and the way the last step used. */
  readonly browser?: ComputerWay;
  readonly tabs?: ReadonlyMap<string, ComputerWay>;
  readonly way?: ComputerWay | "background";
  readonly variables: ComputerVariables;
  readonly typed: ReadonlyArray<string>;
}

export const START_OF_STEPS: StepContext = {
  runId: null,
  variables: EMPTY_COMPUTER_VARIABLES,
  typed: [],
};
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

const MY_CHROME = /^my[- ]chrome$/iu;

/** A tab keeps its browser, and preview_open goes on in the tab that is open. */
function openedBrowser(
  input: Readonly<Record<string, unknown>>,
  before: ComputerWay | undefined,
): ComputerWay {
  const profile = input.profileId;
  if (typeof profile === "string") return MY_CHROME.test(profile) ? "myChrome" : "foxBrowser";
  return input.reuseExistingTab === false ? "foxBrowser" : (before ?? "foxBrowser");
}

interface OpenTabs {
  readonly current: string | undefined;
  readonly tabs: ReadonlyMap<string, ComputerWay>;
}

/** The tabs that a browser result lists, when it is at hand. */
function openTabs(output: unknown, depth = 0): OpenTabs | undefined {
  if (depth > 4) return undefined;
  if (typeof output === "string") {
    if (!output.startsWith("{")) return undefined;
    try {
      return openTabs(JSON.parse(output), depth + 1);
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(output)) {
    for (const block of output) {
      const found = openTabs(asRecord(block)?.text, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = asRecord(output);
  if (record === undefined) return undefined;
  if (!Array.isArray(record.tabs))
    return openTabs(record.structuredContent ?? record.content, depth + 1);
  return {
    current: typeof record.tabId === "string" ? record.tabId : undefined,
    tabs: new Map(
      record.tabs.flatMap((value) => {
        const tab = asRecord(value);
        return typeof tab?.tabId === "string"
          ? [[tab.tabId, tab.profileId === "my-chrome" ? "myChrome" : "foxBrowser"] as const]
          : [];
      }),
    ),
  };
}

/** The helper names the steps for which it had to bring the app to the front itself. */
function usedForeground(output: unknown): boolean {
  if (typeof output === "string") return output.includes("used_foreground");
  if (Array.isArray(output)) return output.some(usedForeground);
  const record = asRecord(output);
  return (
    record !== undefined &&
    ("used_foreground" in record ||
      usedForeground(record.text) ||
      usedForeground(record.structuredContent) ||
      usedForeground(record.content))
  );
}

function wayOf(
  tool: string | null | undefined,
  input: Readonly<Record<string, unknown>>,
  output: unknown,
  before: StepContext,
): Pick<StepContext, "browser" | "tabs" | "way"> {
  if (tool?.startsWith("preview_")) {
    const listed = openTabs(output);
    const tabs = listed?.tabs ?? before.tabs;
    const named = typeof input.tabId === "string" ? input.tabId : undefined;
    const current = named ?? listed?.current;
    const known = current === undefined ? undefined : tabs?.get(current);
    // A named tab that no result has listed can be in either browser.
    const guess =
      named !== undefined
        ? undefined
        : tool === "preview_open"
          ? openedBrowser(input, before.browser)
          : before.browser;
    const browser = known ?? guess;
    return {
      ...(tabs === undefined ? {} : { tabs }),
      ...(browser === undefined ? {} : { browser, way: browser }),
    };
  }
  if (!tool?.startsWith("computer_")) return {};
  const steps = Array.isArray(input.steps) ? input.steps : [];
  return {
    way:
      steps.some((step) => asRecord(step)?.foreground === true) || usedForeground(output)
        ? "mouse"
        : "background",
  };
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
  const script = toolScriptCalls(call.toolName, call.input);
  const foxCalls = (script ?? [{ toolName: call.toolName, input }]).flatMap((one) => {
    const id = resolveT3McpToolId(one.toolName);
    const calls = id ? structuredCalls(id, one.input) : undefined;
    return calls === undefined ? [] : [{ id: id!, input: one.input, calls }];
  });
  if (foxCalls.length > 0) {
    const actions: ComputerAction[] = [];
    const typed: string[] = [];
    let place: ComputerPlace | undefined;
    for (const [index, one] of foxCalls.entries()) {
      const inBrowser = one.id.startsWith("preview_");
      if (index === 0 || inBrowser !== browser) place = undefined;
      browser = inBrowser;
      const app = browser ? undefined : appNameOf(one.input.app);
      const result = readCalls(one.calls, app === undefined ? place : { kind: "app", name: app });
      actions.push(...result.actions);
      typed.push(...result.typed);
      place = result.place;
    }
    const ended = browser ? undefined : resultApp(call.output);
    const last = ended === undefined ? place : ({ kind: "app", name: ended } as const);
    read = {
      typed,
      actions: actions.map((action) =>
        action.place === undefined && last !== undefined ? { ...action, place: last } : action,
      ),
      places: last === undefined ? [] : [last],
    };
  } else if (script !== undefined) {
    return undefined;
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
  const way = wayOf(toolId, input, call.output, before);
  return {
    step: {
      ...(way.way === undefined || way.way === "background" || way.way === before.way
        ? {}
        : { way: way.way }),
      ...(title === undefined || hidden.has(title) ? {} : { title }),
      actions,
      places,
      ...(last === undefined ? {} : { place: last }),
    },
    after: {
      ...before,
      ...(call.status === "failed" ? {} : way),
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
      : {
          runId: item.runId,
          variables: before.variables,
          typed: before.typed,
          // The tabs stay open between runs.
          ...(before.browser === undefined ? {} : { browser: before.browser }),
          ...(before.tabs === undefined ? {} : { tabs: before.tabs }),
        };
  const read = readStep(item, start);
  const next = { before, step: read?.step, after: read?.after ?? before };
  knownSteps.set(item, next);
  return next;
}

/** The computer and browser steps of a chat, each read with what the steps before it said. */
export function computerStepsOf(
  rows: ReadonlyArray<{
    readonly item:
      | ToolItem
      | { readonly type: Exclude<OrchestrationV2TurnItem["type"], "dynamic_tool"> };
  }>,
): ReadonlyMap<object, ComputerStep> {
  const steps = new Map<object, ComputerStep>();
  let context = START_OF_STEPS;
  for (const { item } of rows) {
    if (item.type !== "dynamic_tool") continue;
    const { after, step } = stepAfter(item, context);
    context = after;
    if (step !== undefined) steps.set(item, step);
  }
  return steps;
}

/** A step read with what the last one left behind, for a reader that gets them one at a time. */
export const nextComputerStep = (item: ToolItem, before: StepContext | undefined) =>
  stepAfter(item, before ?? START_OF_STEPS);

/** One step by itself, for places that do not have the chat. */
export function computerStepOf(call: ComputerToolCall): ComputerStep | undefined {
  return readStep(call, START_OF_STEPS)?.step;
}

const LOOKS: ReadonlySet<string> = new Set(["read", "look", "wait", "list", "hover", "scroll"]);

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
  const isScript = isToolScript(toolName);
  if ((isScript || isJavaScriptReplTool(toolName)) && typeof record.code === "string") {
    const { spans, ...read } = readComputerCode(record.code, undefined, isScript);
    const typed = [...read.typed, ...read.perhapsTyped];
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
  if (!isTypingTool(toolName)) return input;
  const hide = (value: unknown): unknown => {
    const part = asRecord(value);
    if (part === undefined || !isTypingStep(part)) return value;
    const shown = { ...part };
    for (const key of TYPED_FIELDS) {
      const text = shown[key];
      if (typeof text === "string" && text !== NOT_RECORDED)
        shown[key] = typedNote([...text].length);
    }
    return shown;
  };
  const lists = TYPING_LISTS.flatMap((key) => {
    const list = record[key];
    return Array.isArray(list) ? [[key, list.map(hide)]] : [];
  });
  return lists.length > 0 ? { ...record, ...Object.fromEntries(lists) } : hide(record);
}

/** Texts a call typed, so that its own result does not show them either. */
export function typedTextsOf(toolName: string | null | undefined, input: unknown) {
  const record = asRecord(input);
  const code = record?.code;
  const isScript = isToolScript(toolName);
  if ((isScript || isJavaScriptReplTool(toolName)) && typeof code === "string") {
    const { typed, perhapsTyped } = readComputerCode(code, undefined, isScript);
    return [...typed, ...perhapsTyped];
  }
  return record !== undefined && isTypingTool(toolName)
    ? typedValues(record).filter((text) => text !== NOT_RECORDED)
    : [];
}

export function withoutTypedOutput(text: string, typed: ReadonlyArray<string>): string {
  return typed
    .filter((entry) => entry.trim().length >= 3)
    .sort((a, b) => b.length - a.length)
    .reduce((kept, entry) => kept.replaceAll(entry, typedNote([...entry].length)), text);
}
