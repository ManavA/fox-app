const HIDDEN = "[not recorded]";
const MAX_DEPTH = 24;

/** Where a typed text starts in a call that cannot be read as JSON. Its quotes may be escaped. */
const TYPED = /(\\*")(?:text|keys)\1\s*:\s*\1/g;

/** The end of a JSON string whose own quote is written with `escapes` backslashes before it. */
const endOfString = (text: string, from: number, escapes: number) => {
  for (let at = text.indexOf('"', from); at !== -1; at = text.indexOf('"', at + 1)) {
    let slashes = 0;
    while (at - slashes > from && text[at - slashes - 1] === "\\") slashes++;
    if (slashes % (2 * (escapes + 1)) === escapes) return at - escapes;
  }
  return text.length;
};

const withoutLooseText = (text: string) => {
  let kept = "";
  let done = 0;
  for (const match of text.matchAll(TYPED)) {
    if (match.index < done) continue;
    const start = match.index + match[0].length;
    kept += text.slice(done, start) + HIDDEN;
    done = endOfString(text, start, (match[1]?.length ?? 1) - 1);
  }
  return kept + text.slice(done);
};

const isStep = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && "do" in value && typeof value.do === "string";

const withoutText = (step: Readonly<Record<string, unknown>>) => {
  if ((step.do === "type" || step.do === "set") && "text" in step) return { ...step, text: HIDDEN };
  // A password can also be pressed key by key.
  if (step.do === "key" && typeof step.keys === "string" && /^(?:shift\+)?.$/u.test(step.keys))
    return { ...step, keys: HIDDEN };
  return step;
};

const inString = (text: string, depth: number): string => {
  if (!text.includes('"do') && !text.includes('"do\\')) return text;
  if (!text.includes("steps")) return text;
  try {
    const parsed: unknown = JSON.parse(text);
    const kept = hide(parsed, depth + 1);
    return kept === parsed ? text : JSON.stringify(kept);
  } catch {
    return withoutLooseText(text);
  }
};

const hide = (value: unknown, depth: number): unknown => {
  if (typeof value === "string") return inString(value, depth);
  if (typeof value !== "object" || value === null || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    const kept = value.map((entry) => hide(entry, depth + 1));
    return kept.some((entry, index) => entry !== value[index]) ? kept : value;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  let kept: Record<string, unknown> | undefined;
  for (const [key, entry] of Object.entries(value)) {
    const next =
      key === "steps" && Array.isArray(entry) && entry.some(isStep)
        ? entry.map((step) => (isStep(step) ? withoutText(step) : step))
        : hide(entry, depth + 1);
    if (next !== entry) kept = { ...(kept ?? value), [key]: next };
  }
  return kept ?? value;
};

/**
 * Leaves out what an agent typed into apps. Whether a field takes a password is known only after
 * the step ran, so no typed text is recorded; the result says which steps went into one.
 */
export const withoutTypedText = <T>(value: T): T => hide(value, 0) as T;
