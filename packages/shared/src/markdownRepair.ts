const fence = /^( {0,3})(`{3,}|~{3,})(.*)$/u;
const ansi = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/gu;
const tableRule = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/u;

function unwrapMarkdown(source: string): string {
  const wrapper =
    /^( {0,3})(`{3,}|~{3,})(?:md|markdown)[ \t]*\n([\s\S]*?)\n {0,3}(\2[`~]*)[ \t]*$/iu.exec(
      source.trimEnd(),
    );
  if (!wrapper) return source;
  const ticks = wrapper[2]!;
  const body = wrapper[3]!;
  if (
    [...body.matchAll(/^ {0,3}(`{3,}|~{3,})[ \t]*$/gmu)].some(
      (match) => match[1]?.[0] === ticks[0] && (match[1]?.length ?? 0) >= ticks.length,
    )
  )
    return source;
  return /^(?: {0,3}#{1,6}\s+|\s*[-*]\s+|\s*\|.+\|\s*$)|\*\*[^*]+\*\*/mu.test(body) ? body : source;
}

function closeInlineTail(line: string): string {
  const incompleteLink = /(?<![\\!])\[([^[\]\n]+)\]\([^)]*$/u.exec(line);
  if (incompleteLink && !line.endsWith(")"))
    line = line.slice(0, incompleteLink.index) + incompleteLink[1];
  let code: string | undefined;
  let strong: string | undefined;
  for (const match of line.matchAll(/(?<!\\)(`+|\*\*)(?![`*])/gu)) {
    const marker = match[0];
    if (marker.startsWith("`")) {
      if (marker === code) code = undefined;
      else if (!code) code = marker;
    } else if (!code) {
      if (strong) strong = undefined;
      else if (match.index === 0 || /[\s([:“]/u.test(line[match.index - 1] ?? "")) strong = marker;
    }
  }
  const closing = (code ?? "") + (strong ?? "");
  if (!closing) return line;
  if (line.endsWith(closing) || (code && line.endsWith(code)))
    return line.slice(0, -(code ?? strong)!.length);
  const trimmed = line.trimEnd();
  return trimmed + closing + line.slice(trimmed.length);
}

function standaloneIndentedFences(lines: readonly string[]): Map<number, number> {
  const closingLengths = new Map<string, number>();
  const openings = new Map<number, number>();
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (line[3] !== " ") continue;
    const closing = /^( {4,8})([`~]{3,})\s*$/u.exec(line);
    if (closing) {
      const marker = /^(`+|~+)/u.exec(closing[2]!)![0];
      const key = closing[1]! + marker[0];
      closingLengths.set(key, Math.max(closingLengths.get(key) ?? 0, marker.length));
      continue;
    }
    if (
      index !== 0 &&
      (lines[index - 1]?.trim() || /^\s*(?:[-+*]|\d+[.)])\s/u.test(lines[index - 2] ?? ""))
    )
      continue;
    const opening = /^( {4,8})(`{3,}|~{3,})[\w+-].*$/u.exec(line);
    if (opening) {
      const indentation = opening[1]!;
      const marker = opening[2]!;
      if ((closingLengths.get(indentation + marker[0]) ?? 0) >= marker.length)
        openings.set(index, indentation.length);
    }
  }
  return openings;
}

/** Repairs display-only Markdown from providers. Keep source text for edits and citations. */
export function repairAgentMarkdown(source: string, streaming = false): string {
  if (source.length > 100_000 || !/[#|•`~*[\u001b\u009b]/u.test(source)) return source;
  let text = source.replace(ansi, "").replaceAll("\r\n", "\n");
  if (
    !text.includes("\n") &&
    /\\{1,2}n\\{1,2}n/u.test(text) &&
    /(?:^#{1,6}\s+|\\{1,2}n(?:#{1,6}\s+|[-*]\s+|\|)|\*\*[^*]+\*\*)/u.test(text)
  ) {
    text = text.replace(/(?<ticks>`+)[^`]*?\k<ticks>|(?<!\s)\\{1,2}n/gu, (match) =>
      match.startsWith("`") ? match : "\n",
    );
  }
  text = unwrapMarkdown(text);
  const lines = text.split("\n");
  const indentedFences = standaloneIndentedFences(lines);
  const repaired: string[] = [];
  let activeFence: string | undefined;
  let fenceIndent = "";
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index]!;
    if (activeFence && fenceIndent && line.startsWith(fenceIndent))
      line = line.slice(fenceIndent.length);
    // Nested list fences remain indented.
    const indentation = !activeFence ? indentedFences.get(index) : undefined;
    if (indentation !== undefined) {
      fenceIndent = line.slice(0, indentation);
      line = line.slice(indentation);
    }
    const delimiter = fence.exec(line);
    const marker = delimiter?.[2];
    if (
      marker &&
      (!activeFence ||
        (activeFence[0] === marker[0] &&
          activeFence.length <= marker.length &&
          !delimiter?.[3]?.trim()))
    ) {
      activeFence = activeFence ? undefined : marker;
      if (!activeFence) fenceIndent = "";
    } else if (!activeFence && !line.startsWith("    ") && !line.startsWith("\t")) {
      line = line
        .replace(/^( *)(?:•)\s+/u, "$1- ")
        .replace(/^( {0,3}#{2,6})(?=\p{L})/u, "$1 ")
        .replace(/^( {0,3}#)(?=\p{Lu}[\p{L}\p{M}]+\s+\p{L})/u, "$1 ");
      if (
        index > 0 &&
        line.includes("|") &&
        tableRule.test(lines[index + 1] ?? "") &&
        repaired.at(-1)?.trim() &&
        !repaired.at(-1)?.includes("|")
      )
        repaired.push("");
      if (streaming && index === lines.length - 1) line = closeInlineTail(line);
    }
    repaired.push(line);
  }
  return repaired.join("\n");
}
