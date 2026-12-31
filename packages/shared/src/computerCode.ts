import {
  EMPTY_COMPUTER_VARIABLES,
  computerAction,
  computerPlaceOf,
  isActionName,
  isPrivateField,
  labelOf,
  sameName,
  type ComputerAction,
  type ComputerPlace,
  type ComputerVariable,
  type ComputerVariables,
} from "./computerActions.ts";

interface Token {
  readonly kind: "name" | "text" | "number" | "sign";
  readonly value: string;
  readonly start: number;
  readonly end: number;
  /** A template with `${}` in it: its value is not known. */
  readonly open?: boolean;
}

const MAX_CODE = 20_000;
const MAX_TOKENS = 4_000;
const MAX_DEPTH = 24;
const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`|[\p{L}_$][\p{L}\p{N}_$]*|\d[\d_]*(?:\.\d+)?|=>|\?\?=|\|\|=|[=!]==?|\?\.|[^\s]/gu;

const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r" };
const unescaped = (text: string) =>
  text.replace(
    /\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|([\s\S]))/giu,
    (whole, long?: string, short?: string, byte?: string, sign?: string) => {
      const code = long ?? short ?? byte;
      if (code === undefined) return ESCAPES[sign ?? ""] ?? sign ?? whole;
      const point = Number.parseInt(code, 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    },
  );

function tokensOf(code: string): Token[] {
  const tokens: Token[] = [];
  for (const match of code.slice(0, MAX_CODE).matchAll(TOKEN)) {
    const value = match[0];
    if (value.startsWith("//") || value.startsWith("/*")) continue;
    if (tokens.length >= MAX_TOKENS) break;
    const at = { start: match.index, end: match.index + value.length };
    const first = value[0]!;
    if (value.length > 1 && (first === '"' || first === "'" || first === "`")) {
      const open = first === "`" && value.includes("${");
      tokens.push({
        kind: "text",
        value: unescaped(value.slice(1, -1)),
        ...at,
        ...(open ? { open } : {}),
      });
    } else if (/[\p{L}_$]/u.test(first)) tokens.push({ kind: "name", value, ...at });
    else if (/\d/u.test(first)) tokens.push({ kind: "number", value, ...at });
    else tokens.push({ kind: "sign", value, ...at });
  }
  return tokens;
}

const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);

/** Where the bracket at `from` closes, or the end of the code when it was cut. */
function closing(tokens: ReadonlyArray<Token>, from: number, to: number): number {
  let depth = 0;
  for (let at = from; at < to; at += 1) {
    const token = tokens[at]!;
    if (token.kind !== "sign") continue;
    if (OPENERS.has(token.value)) depth += 1;
    else if (CLOSERS.has(token.value) && --depth === 0) return at;
  }
  return to;
}

function split(tokens: ReadonlyArray<Token>, from: number, to: number) {
  const parts: Array<readonly [number, number]> = [];
  let start = from;
  for (let at = from; at < to; at += 1) {
    const token = tokens[at]!;
    if (token.kind !== "sign") continue;
    if (OPENERS.has(token.value)) at = closing(tokens, at, to);
    else if (token.value === ",") {
      parts.push([start, at]);
      start = at + 1;
    }
  }
  if (start < to) parts.push([start, to]);
  return parts;
}

const isSign = (token: Token | undefined, value: string) =>
  token?.kind === "sign" && token.value === value;

/** Bases whose calls never act on an app. */
const PLAIN_BASES = new Set(["console", "Math", "JSON", "Array", "Object", "Number", "String"]);
const FINDERS =
  /^(?:getby|locator|find|query|element|button|link|field|textfield|menuitem|frame|row|cell|tab$)/u;
const GET_APP = new Set(["getapp", "app", "openapp", "launchapp", "getapplication"]);
const APP_KEYS = ["app", "appName", "application", "bundleId", "appId", "app_name", "bundle_id"];

export interface ReadComputerCode {
  readonly actions: ReadonlyArray<ComputerAction>;
  readonly variables: ComputerVariables;
  readonly typed: ReadonlyArray<string>;
  /** Where typed texts stand in the code. */
  readonly spans: ReadonlyArray<readonly [number, number]>;
  readonly places: ReadonlyArray<ComputerPlace>;
}

/** Reads the calls in a computer or browser script by simple rules. Nothing is run. */
export function readComputerCode(
  code: string,
  earlier: ComputerVariables = EMPTY_COMPUTER_VARIABLES,
): ReadComputerCode {
  const tokens = tokensOf(code);
  const variables = new Map(earlier);
  const declared = new Map<string, Token>();
  const actions: ComputerAction[] = [];
  const typed = new Set<string>();
  const spans: Array<readonly [number, number]> = [];
  const places: ComputerPlace[] = [];
  const got: ComputerPlace[] = [];

  const valueOf = (from: number, to: number, depth: number): unknown => {
    while (tokens[from]?.kind === "name" && tokens[from]!.value === "await") from += 1;
    const first = tokens[from];
    if (first === undefined || from >= to) return undefined;
    if (isSign(first, "{") && closing(tokens, from, to) === to - 1) {
      const record: Record<string, unknown> = {};
      for (const [start, end] of split(tokens, from + 1, to - 1)) {
        const key = tokens[start];
        if (key === undefined || key.kind === "sign") continue;
        record[key.value] = isSign(tokens[start + 1], ":")
          ? depth > 4
            ? undefined
            : valueOf(start + 2, end, depth + 1)
          : end === start + 1
            ? valueOf(start, end, depth + 1)
            : undefined;
      }
      return record;
    }
    if (isSign(first, "[") && closing(tokens, from, to) === to - 1) {
      return depth > 4
        ? undefined
        : split(tokens, from + 1, to - 1).map(([start, end]) => valueOf(start, end, depth + 1));
    }
    if (to !== from + 1) return undefined;
    if (first.kind === "text") return first.open ? undefined : first.value;
    if (first.kind === "number") return Number(first.value.replaceAll("_", ""));
    return first.kind === "name" ? variables.get(first.value) : undefined;
  };

  const markTyped = (from: number, to: number, text: string) => {
    typed.add(text);
    for (let at = from; at < to; at += 1) {
      const token = tokens[at]!;
      if (token.kind === "text" && token.value === text) spans.push([token.start, token.end]);
      if (token.kind !== "name") continue;
      const source = declared.get(token.value);
      if (source?.value === text) spans.push([source.start, source.end]);
    }
  };
  /** A typed template keeps its fixed parts private too. */
  const hideTemplates = (from: number, to: number) => {
    for (let at = from; at < to; at += 1) {
      const token = tokens[at]!;
      if (token.kind === "text" && token.open) spans.push([token.start, token.end]);
    }
  };

  const textOf = (value: unknown): string | undefined =>
    typeof value === "string"
      ? value
      : typeof value === "object" && value !== null && "text" in value
        ? typeof value.text === "string"
          ? value.text
          : undefined
        : undefined;
  const placeOf = (value: unknown): ComputerPlace | undefined =>
    typeof value === "string"
      ? computerPlaceOf(value)
      : typeof value === "object" && value !== null
        ? "place" in value
          ? (value as ComputerVariable).place
          : "text" in value && typeof value.text === "string"
            ? computerPlaceOf(value.text)
            : undefined
        : undefined;

  /** One `base.a().b()` chain from `at`. Answers where it ends and what it stands for. */
  const chain = (
    at: number,
    to: number,
    depth: number,
  ): readonly [number, ComputerVariable | undefined] => {
    const base = tokens[at]!;
    let place = placeOf(variables.get(base.value));
    let finder: string | undefined;
    let secret = false;
    let call: string | undefined;
    let next = at + 1;
    if (isSign(tokens[next], "(")) call = base.value;
    for (;;) {
      if (isSign(tokens[next], ".") || isSign(tokens[next], "?.")) {
        const member = tokens[next + 1];
        if (member?.kind !== "name") break;
        next += 2;
        call = member.value;
        if (!isSign(tokens[next], "(")) {
          if (call === "keyboard" || call === "mouse") finder = undefined;
          continue;
        }
      }
      if (next >= to) break;
      if (isSign(tokens[next], "[")) {
        next = closing(tokens, next, to) + 1;
        continue;
      }
      if (!isSign(tokens[next], "(") || call === undefined) break;
      const end = closing(tokens, next, to);
      const inner = [next + 1, end] as const;
      next = end + 1;
      const name = sameName(call);
      call = undefined;
      read(inner[0], inner[1], depth + 1);
      if (PLAIN_BASES.has(base.value)) continue;
      const args = split(tokens, inner[0], inner[1]).map(([start, stop]) =>
        valueOf(start, stop, 0),
      );
      const record = args.find(
        (value): value is Record<string, unknown> =>
          typeof value === "object" &&
          value !== null &&
          !Array.isArray(value) &&
          ![...variables.values()].includes(value as ComputerVariable),
      );
      const named = placeOf(APP_KEYS.map((key) => record?.[key]).find((value) => value));
      if (GET_APP.has(name)) {
        const found = placeOf(args[0]) ?? named;
        if (found !== undefined) {
          place = found;
          places.push(found);
          if (name === "openapp" || name === "launchapp") {
            actions.push({ kind: "open", place: found });
          } else got.push(found);
        }
        continue;
      }
      if (FINDERS.test(name) && !isActionName(name)) {
        const texts = args.map(textOf).filter((text) => text !== undefined);
        const label = [record?.name, record?.hasText, ...[...texts].reverse()]
          .map((value) => labelOf(textOf(value)))
          .find((text) => text !== undefined);
        finder = label ?? finder;
        secret ||= [...texts, textOf(record?.name)].some(isPrivateField);
        continue;
      }
      const shown = args.map((value) => {
        if (typeof value !== "object" || value === null) return value;
        if (Array.isArray(value)) return value.map((entry) => textOf(entry) ?? entry);
        if (value !== record) return textOf(value) ?? value;
        return Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [
            key,
            Array.isArray(entry)
              ? entry.map((item) => textOf(item) ?? item)
              : (textOf(entry) ?? entry),
          ]),
        );
      });
      const result = computerAction(name, shown, { finder, secret });
      if (result === undefined) continue;
      const first = placeOf(args[0]);
      const givesApp =
        (base.value === "sky" || (first !== undefined && typeof args[0] === "object")) &&
        ["read", "look", "open"].includes(result.action.kind);
      const where = named ?? result.place ?? place ?? (givesApp ? first : undefined);
      if (result.typed !== undefined) markTyped(inner[0], inner[1], result.typed);
      if (result.action.kind === "type") hideTemplates(inner[0], inner[1]);
      if (result.action.kind === "open") {
        if (where === undefined) continue;
        place = where;
      }
      if (where !== undefined) places.push(where);
      actions.push(where === undefined ? result.action : { ...result.action, place: where });
    }
    return [next, place === undefined ? undefined : { place }];
  };

  const read = (from: number, to: number, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    for (let at = from; at < to;) {
      const token = tokens[at]!;
      if (token.kind !== "name" || isSign(tokens[at - 1], ".")) {
        at += 1;
        continue;
      }
      let name = at;
      if (
        (token.value === "globalThis" || token.value === "window") &&
        isSign(tokens[at + 1], ".") &&
        tokens[at + 2]?.kind === "name"
      ) {
        name = at + 2;
      }
      const sets = tokens[name + 1];
      if (sets?.kind === "sign" && ["=", "??=", "||="].includes(sets.value)) {
        let value = name + 2;
        while (tokens[value]?.value === "await" || isSign(tokens[value], "(")) value += 1;
        const start = tokens[value];
        if (start === undefined || value >= to) return;
        const key = tokens[name]!.value;
        if (start.kind === "text") {
          if (start.open) variables.delete(key);
          else {
            variables.set(key, { text: start.value });
            declared.set(key, start);
          }
          at = value + 1;
        } else if (start.kind === "name" && start.value !== "function" && start.value !== "async") {
          const known = variables.get(start.value);
          const [end, result] = chain(value, to, depth);
          const copied = end === value + 1 ? known : result;
          if (copied === undefined) {
            if (sets.value === "=") variables.delete(key);
          } else variables.set(key, copied);
          at = end;
        } else at = value;
        continue;
      }
      if (name !== at) {
        at = Math.max(chain(name, to, depth)[0], at + 1);
        continue;
      }
      if (
        isSign(tokens[at + 1], ".") ||
        isSign(tokens[at + 1], "?.") ||
        isSign(tokens[at + 1], "(")
      ) {
        at = chain(at, to, depth)[0];
        continue;
      }
      at += 1;
    }
  };
  read(0, tokens.length, 0);

  for (const place of got) {
    if (!actions.some((action) => action.place?.name === place.name)) {
      if (actions.length === 0) actions.push({ kind: "open", place });
    }
  }
  return { actions, variables, typed: [...typed], spans, places };
}
