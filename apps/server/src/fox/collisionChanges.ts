import { structuredPatch, type StructuredPatch } from "diff";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";

import { codeTokens, normalizedCode, type ChangedCode, type CodeSymbol } from "./collisionGuard.ts";

export interface ChangeHunk {
  readonly start: number;
  readonly count: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly before: string;
  readonly after: string;
}

interface FunctionSpan {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly signature: string;
  readonly body: ReadonlyArray<string>;
  readonly parameters: ReadonlyArray<string>;
  readonly text: string;
}

const tsPath = /\.[cm]?[jt]sx?$/u;
const rustPath = /\.rs$/u;

function functionsIn(path: string, text: string): ReadonlyArray<FunctionSpan> {
  if (!tsPath.test(path) && !rustPath.test(path)) return [];
  const literals =
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|\x60(?:\\[\s\S]|[^\x60\\])*\x60/u;
  const quoted = tsPath.test(path) ? /'(?:\\.|[^'\\\n])*'/u : /'(?:\\.|[^'\\\n])'/u;
  const words = /[\p{L}_$][\p{L}\p{N}_$]*|=>|\S/u;
  const syntax = new RegExp([literals.source, quoted.source, words.source].join("|"), "gu");
  const tokens = [...text.matchAll(syntax)].filter(
    ([value]) => !value.startsWith("//") && !value.startsWith("/*"),
  );
  const closing = new Map<number, number>();
  const stack: number[] = [];
  const openers: Readonly<Record<string, string>> = { ")": "(", "}": "{", "]": "[" };
  for (const [index, [value]] of tokens.entries()) {
    if (value === "(" || value === "{" || value === "[") stack.push(index);
    else if (openers[value] !== undefined) {
      const open = stack.pop();
      if (open !== undefined && tokens[open]?.[0] === openers[value]) closing.set(open, index);
    }
  }
  const result: FunctionSpan[] = [];
  const declaration = rustPath.test(path) ? "fn" : "function";
  const lines = [0, ...Array.from(text.matchAll(/\n/gu), ({ index }) => index + 1)];
  const lineOf = (offset: number) => {
    let low = 0;
    let high = lines.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (lines[middle]! <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
  const methods = new Map<number, string>();
  if (tsPath.test(path)) {
    for (const [index, token] of tokens.entries()) {
      if (token[0] !== "class") continue;
      const owner = tokens[index + 1]?.[0];
      if (owner === undefined || !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(owner)) continue;
      let opening = index + 2;
      while (tokens[opening] && !["{", ";"].includes(tokens[opening]![0])) opening++;
      const closingBrace = closing.get(opening);
      if (closingBrace === undefined || tokens[opening]?.[0] !== "{") continue;
      for (let member = opening + 1; member < closingBrace; member++) {
        const name = tokens[member]![0];
        if (
          tokens[member + 1]?.[0] === "(" &&
          /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name) &&
          !["=", ".", "=>"].includes(tokens[member - 1]?.[0] ?? "")
        ) {
          methods.set(member, owner + "." + name);
        }
        member = closing.get(member) ?? member;
      }
    }
  }
  for (const [index, token] of tokens.entries()) {
    const arrow =
      tsPath.test(path) &&
      ["const", "let", "var"].includes(token[0]) &&
      tokens[index + 2]?.[0] === "=";
    const method = methods.get(index);
    if (!arrow && method === undefined && token[0] !== declaration) continue;
    const name =
      method === undefined
        ? tokens[index + (tokens[index + 1]?.[0] === "*" ? 2 : 1)]?.[0]
        : token[0];
    if (name === undefined || !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)) continue;
    let parameters = index + (method !== undefined ? 1 : arrow ? 3 : 2);
    if (arrow && tokens[parameters]?.[0] === "async") parameters++;
    if (!arrow || tokens[parameters]?.[0] === "<") {
      while (tokens[parameters] && !["(", "{", ";"].includes(tokens[parameters]![0])) parameters++;
    }
    const closeParameters =
      tokens[parameters]?.[0] === "("
        ? closing.get(parameters)
        : arrow && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(tokens[parameters]?.[0] ?? "")
          ? parameters
          : undefined;
    if (closeParameters === undefined) continue;
    let body = closeParameters + 1;
    while (tokens[body] && !["{", ";", "=>", ",", ")"].includes(tokens[body]![0])) {
      if (arrow && tokens[closeParameters + 1]?.[0] !== ":") break;
      body++;
    }
    if (arrow) {
      if (tokens[body]?.[0] !== "=>") continue;
      body++;
    }
    const block = tokens[body]?.[0] === "{";
    let end = closing.get(body);
    if (!block && arrow && tokens[body]) {
      end = body;
      for (let i = body; tokens[i]; i++) {
        if ([";", ",", "}", ")"].includes(tokens[i]![0])) break;
        if (i > body && lineOf(tokens[i]!.index) > lineOf(tokens[end]!.index)) break;
        i = closing.get(i) ?? i;
        end = i;
      }
    }
    if (end === undefined) continue;
    const startOffset = token.index;
    const bodyOffset = tokens[body]!.index;
    const endOffset = tokens[end]!.index;
    result.push({
      name: method ?? name,
      start: lineOf(startOffset),
      end: lineOf(endOffset),
      signature: text.slice(startOffset, bodyOffset),
      body: tokens.slice(block ? body + 1 : body, block ? end : end + 1).map(([value]) => value),
      parameters: tokens.slice(parameters, closeParameters + 1).map(([value]) => value),
      text: text.slice(startOffset, endOffset + tokens[end]![0].length),
    });
  }
  // Names shared by multiple declarations do not identify a function on their own.
  const counts = new Map<string, number>();
  for (const { name } of result) counts.set(name, (counts.get(name) ?? 0) + 1);
  return result.filter(({ name }) => counts.get(name) === 1);
}

function relativeImport(path: string, specifier: string): string {
  const parts = path.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function callsIn(
  path: string,
  source: string,
  fn: FunctionSpan,
  localSymbols: ReadonlyArray<FunctionSpan>,
): ReadonlyArray<CodeSymbol> {
  const { body, parameters } = fn;
  const bindings = new Set([
    ...parameters.filter(
      (token, index) => parameters[index + 1] === ":" || parameters.length === 1,
    ),
    ...body.filter((_, index) =>
      ["const", "let", "var", "function", "fn"].includes(body[index - 1] ?? ""),
    ),
  ]);
  const names = new Set(
    body.filter(
      (token, index) =>
        body[index + 1] === "(" &&
        /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(token) &&
        ![".", ":", "function", "fn"].includes(body[index - 1] ?? "") &&
        !bindings.has(token),
    ),
  );
  const local = localSymbols
    .filter(({ name }) => names.has(name))
    .map(({ name }) => ({ path, symbol: name }));
  if (rustPath.test(path)) {
    const root = path.startsWith("src/") ? "src/" : "";
    const imports = [...source.matchAll(/use\s+crate::([\w:]+)::(\w+)\s*;/gu)];
    return [
      ...local,
      ...imports.flatMap(([, module, name]) => {
        if (!names.has(name!)) return [];
        const directory = root + module!.replaceAll("::", "/");
        return [
          { path: directory + ".rs", symbol: name! },
          { path: directory + "/mod.rs", symbol: name! },
        ];
      }),
    ];
  }
  if (!tsPath.test(path)) return local;
  const imports = [...source.matchAll(/\bimport\s*\{([^{}]+)\}\s*from\s*["'](\.[^"']+)["']/gu)];
  return [
    ...local,
    ...imports.flatMap(([, bindings, specifier]) => {
      const stem = relativeImport(path, specifier!).replace(/\.[cm]?js$/u, "");
      const paths = tsPath.test(stem)
        ? [stem]
        : [
            stem + ".ts",
            stem + ".tsx",
            stem + ".js",
            stem + ".jsx",
            stem + "/index.ts",
            stem + "/index.js",
          ];
      return bindings!.split(",").flatMap((binding) => {
        const match = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/u.exec(binding);
        const imported = match?.[1];
        if (imported === undefined || !names.has(match?.[2] ?? imported)) return [];
        return paths.map((path) => ({ path, symbol: imported }));
      });
    }),
  ];
}

function uncoveredRanges(
  start: number,
  count: number,
  text: string,
  functions: ReadonlyArray<FunctionSpan>,
) {
  const ranges: Array<{ start: number; end: number; text: string }> = [];
  const lines = text.split("\n");
  const end = start + count;
  const add = (from: number, to: number) => {
    if (from < to)
      ranges.push({
        start: from,
        end: to - 1,
        text: lines.slice(from - start, to - start).join("\n"),
      });
  };
  let from = start;
  for (const span of functions.toSorted((a, b) => a.start - b.start)) {
    add(from, Math.min(span.start, end));
    from = Math.max(from, span.end + 1);
  }
  add(from, end);
  return ranges;
}

function integratedLineChange(
  path: string,
  start: number,
  count: number,
  replacement: string,
  hunks: StructuredPatch["hunks"],
): boolean {
  return hunks.some((hunk) => {
    const baseStart = hunk.oldLines === 0 ? hunk.oldStart - 1 : hunk.oldStart;
    const exact = baseStart === start && hunk.oldLines === count;
    const offset = start - baseStart;
    if (
      !exact &&
      (count === 0 ||
        offset < 0 ||
        offset + count > hunk.oldLines ||
        hunk.oldLines !== hunk.newLines)
    )
      return false;
    const added = hunk.lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));
    const integrated = (exact ? added : added.slice(offset, offset + count)).join("\n");
    return normalizedCode(path, integrated) === normalizedCode(path, replacement);
  });
}

export function changedCode(
  path: string,
  before: string,
  after: string,
  hunks: ReadonlyArray<ChangeHunk>,
  integrated = before,
): ReadonlyArray<ChangedCode> {
  const oldFunctions = functionsIn(path, before);
  const newFunctions = functionsIn(path, after);
  const mainByName = new Map(
    (integrated === before ? oldFunctions : functionsIn(path, integrated)).map((fn) => [
      fn.name,
      fn,
    ]),
  );
  const oldByName = new Map(oldFunctions.map((symbol) => [symbol.name, symbol]));
  const newByName = new Map(newFunctions.map((symbol) => [symbol.name, symbol]));
  const touched = (functions: ReadonlyArray<FunctionSpan>, start: number, count: number) => {
    const end = start + Math.max(0, count - 1);
    const candidates = functions
      .filter(
        (symbol) => symbol.start <= end && (count === 0 ? symbol.end > start : symbol.end >= start),
      )
      .toSorted((left, right) => left.end - left.start - (right.end - right.start));
    const covered = new Set<number>();
    return candidates.filter((symbol) => {
      let contributes = false;
      for (let line = Math.max(start, symbol.start); line <= Math.min(end, symbol.end); line++) {
        if (!covered.has(line)) contributes = true;
        covered.add(line);
      }
      return contributes;
    });
  };
  const affected = new Map<string, ChangeHunk[]>();
  const lines: ChangedCode[] = [];
  const baseFile = canonicalJsonDigest(before);
  let integratedHunks: StructuredPatch["hunks"] | undefined;
  for (const hunk of hunks) {
    const oldMatches = touched(oldFunctions, hunk.start, hunk.count);
    const newMatches = touched(newFunctions, hunk.newStart, hunk.newCount);
    const matches = [...oldMatches, ...newMatches];
    const oldRanges = uncoveredRanges(hunk.start, hunk.count, hunk.before, oldMatches);
    const newRanges = uncoveredRanges(hunk.newStart, hunk.newCount, hunk.after, newMatches);
    for (let index = 0; index < Math.max(oldRanges.length, newRanges.length); index++) {
      const oldRange = oldRanges[index];
      const newRange = newRanges[index];
      const anchor =
        hunk.count === 0
          ? hunk.start
          : hunk.start +
            Math.min(hunk.count - 1, (newRange?.start ?? hunk.newStart) - hunk.newStart);
      const start = oldRange?.start ?? anchor;
      const replacement = newRange?.text ?? "";
      if (integrated !== before) {
        integratedHunks ??=
          structuredPatch(path, path, before, integrated, undefined, undefined, {
            context: 0,
            timeout: 20,
          })?.hunks ?? [];
        const count = oldRange ? oldRange.end - oldRange.start + 1 : 0;
        if (integratedLineChange(path, start, count, replacement, integratedHunks)) continue;
      }
      lines.push({
        path,
        baseFile,
        baseText: before,
        range: { start, end: oldRange?.end ?? anchor },
        before: oldRange?.text ?? "",
        after: replacement,
      });
    }
    for (const name of new Set(matches.map(({ name }) => name))) {
      const edits = affected.get(name) ?? [];
      edits.push(hunk);
      affected.set(name, edits);
    }
  }
  return [
    ...lines,
    ...Array.from(affected).flatMap(([symbol, edits]): ReadonlyArray<ChangedCode> => {
      const old = oldByName.get(symbol);
      const current = newByName.get(symbol);
      const main = mainByName.get(symbol);
      if (
        integrated !== before &&
        normalizedCode(path, main?.text ?? "") === normalizedCode(path, current?.text ?? "")
      )
        return [];
      const breaksCallers =
        old !== undefined &&
        (current === undefined ||
          JSON.stringify(codeTokens(old.signature)) !==
            JSON.stringify(codeTokens(current.signature)));
      return [
        {
          path,
          symbol,
          before: old?.text ?? "",
          after: current?.text ?? "",
          ...(old === undefined ? {} : { baseLines: { start: old.start, end: old.end } }),
          preview: {
            before: edits.map((edit) => edit.before).join("\n"),
            after: edits.map((edit) => edit.after).join("\n"),
          },
          breaksCallers,
          calls: current === undefined ? [] : callsIn(path, after, current, newFunctions),
        },
      ];
    }),
  ];
}
