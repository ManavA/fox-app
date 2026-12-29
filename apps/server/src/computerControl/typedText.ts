const HIDDEN = "[not recorded]";
const MAX_DEPTH = 24;

/** Where a typed text starts in a call that cannot be read as JSON. Its quotes may be escaped. */
const TYPED = /(\\*")(?:text|keys|until)\1\s*:\s*\1/g;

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

const MAX_PRESSED = 200;
const pressed = (step: Readonly<Record<string, unknown>>) => {
  const times = [step.count, step.repeat].reduce<number>(
    (all, next) => all * (typeof next === "number" && next > 1 ? Math.floor(next) : 1),
    1,
  );
  return Math.min(times, MAX_PRESSED);
};

/** What a call typed: its texts, and keys pressed one after the other as one text. */
const typedIn = (steps: ReadonlyArray<unknown>, found: Set<string>) => {
  let run = "";
  const add = (text: string) => {
    if (text !== HIDDEN && text.trim() !== "") found.add(text);
  };
  for (const step of [...steps, undefined]) {
    const hidden = isStep(step) ? withoutText(step) : step;
    if (isStep(step) && step.do === "key" && hidden !== step && typeof step.keys === "string") {
      if (step.keys === HIDDEN) continue;
      const key = [...step.keys].at(-1) ?? "";
      const typed = step.keys.length > key.length ? key.toUpperCase() : key;
      const times = pressed(step);
      // It may have stopped earlier, so one press counts too.
      if (times > 1) add(run + typed);
      run += typed.repeat(times);
      continue;
    }
    add(run);
    run = "";
    if (isStep(step) && hidden !== step && typeof step.text === "string") add(step.text);
  }
};

const collect = (value: unknown, depth: number, found: Set<string>): void => {
  if (depth > MAX_DEPTH) return;
  if (typeof value === "string") {
    if (!value.includes("steps") || !value.includes('"do')) return;
    try {
      collect(JSON.parse(value), depth + 1, found);
    } catch {
      return;
    }
  } else if (Array.isArray(value)) {
    for (const entry of value) collect(entry, depth + 1, found);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "steps" && Array.isArray(entry) && entry.some(isStep)) typedIn(entry, found);
      else collect(entry, depth + 1, found);
    }
  }
};

/** From this length on, a text is also looked for inside other text. */
const LONG = 4;
const flat = (text: string) => text.replace(/\s+/g, " ").trim().replaceAll('"', "'");
const escaped = (text: string) => JSON.stringify(text).slice(1, -1);
const pattern = (text: string) => {
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = /^[\p{L}\p{N}]/u.test(text) ? "(?<![\\p{L}\\p{N}])" : "";
  const end = /[\p{L}\p{N}]$/u.test(text) ? "(?![\\p{L}\\p{N}])" : "";
  return `${start}${literal}${end}`;
};
const anyOf = (texts: Iterable<string>) => {
  const sorted = [...new Set(texts)].sort((a, b) => b.length - a.length);
  return sorted.length === 0 ? undefined : new RegExp(sorted.map(pattern).join("|"), "gu");
};

/** From this many letters and digits on, a text is also looked for in another form. */
const LOOSE = 6;
const MAX_LOOSE = 200;
/** The same letters and digits, in any case, with other or no spaces and signs between them. */
const loosePattern = (text: string) => {
  const signs = [...text].filter((sign) => /[\p{L}\p{N}]/u.test(sign));
  return signs.length < LOOSE || signs.length > MAX_LOOSE
    ? []
    : [`(?<![\\p{L}\\p{N}])${signs.join('[^\\p{L}\\p{N}"]{0,3}')}(?![\\p{L}\\p{N}])`];
};
const looseOf = (texts: ReadonlyArray<string>) => {
  const patterns = texts.flatMap(loosePattern).sort((a, b) => b.length - a.length);
  return patterns.length === 0 ? undefined : new RegExp(patterns.join("|"), "giu");
};

/** A short code, such as "pw9" or "123". Short words and single signs are in too much other text. */
const isCode = (text: string) =>
  text.length < LONG && (/^\d{3}$/.test(text) || (/\p{L}/u.test(text) && /\p{N}/u.test(text)));

const makeTyped = (texts: ReadonlySet<string>) => {
  const all = [...texts];
  const shown = [
    ...new Set(all.flatMap((text) => [text, ...text.split(/[\r\n]+/)].map(flat))),
  ].filter((text) => text !== "");
  const long = shown.filter((text) => text.length >= LONG);
  return {
    shown,
    long,
    inside: anyOf(long),
    codes: anyOf(shown.filter(isCode)),
    /** For what an app shows, and with a digit in it for everything else. */
    loose: looseOf(shown),
    looseWithDigit: looseOf(shown.filter((text) => /\p{N}/u.test(text))),
    /** Texts that no sentence of Fox's own holds by chance. */
    distinct: anyOf(
      [...all, ...long].flatMap((text) =>
        text.length >= LONG && !/^\p{L}+$/u.test(text)
          ? [text, escaped(text), escaped(escaped(text))]
          : [],
      ),
    ),
  };
};
type Typed = ReturnType<typeof makeTyped>;

/** A text as an app shows it: a field's value, or a line read from the window or its picture. */
const VALUE = /= \\*"$/;
const READ = /(?:seen|text) \\*"$/;

const TITLE = /title\\*"\s*:\s*\\*"$/;

const hideAll = (text: string, patterns: ReadonlyArray<RegExp | undefined>) =>
  patterns.reduce<string>(
    (kept, next) => (next === undefined ? kept : kept.replace(next, HIDDEN)),
    text,
  );

/** A window's title is often a document's name or first line next to the app's name. */
const withoutTitle = (typed: Typed, title: string) =>
  hideAll(title, [typed.inside, typed.looseWithDigit])
    .split(/(\s+[-–—|·•]\s+|:\s+|^[*•●]\s*)/u)
    .map((part) => (typed.shown.includes(flat(part)) ? HIDDEN : part))
    .join("");

const withoutQuoted = (typed: Typed, before: string, quoted: string) => {
  if (TITLE.test(before)) return withoutTitle(typed, quoted);
  const text = quoted.endsWith("…") ? quoted.slice(0, -1) : quoted;
  const cut = text !== quoted;
  if (/^[\s\p{P}]*$/u.test(text) && !VALUE.test(before) && !READ.test(before)) return quoted;
  if (typed.shown.some((shown) => shown === text || (cut && shown.startsWith(text)))) return HIDDEN;
  if (
    VALUE.test(before) &&
    typed.shown.some(
      (shown) =>
        text.startsWith(shown) ||
        text.endsWith(shown) ||
        (shown.length >= LONG && text.includes(shown)),
    )
  )
    return HIDDEN;
  if (
    (VALUE.test(before) || READ.test(before)) &&
    text.length >= LONG &&
    typed.long.some((shown) => shown.includes(text))
  )
    return HIDDEN;
  return hideAll(
    quoted,
    VALUE.test(before) || READ.test(before)
      ? [typed.inside, typed.loose, typed.codes]
      : [typed.inside, typed.looseWithDigit],
  );
};

/** Whether two lines read one after the other are pieces of one typed text that an app wrapped. */
const isWrapped = (typed: Typed, first: string, second: string) =>
  [`${first} ${second}`, first + second]
    .map(flat)
    .some((joined) => joined.length >= LONG && typed.long.some((text) => text.includes(joined)));

const QUOTE = /\\*"/g;

const withoutValues = (typed: Typed, text: string) => {
  const clean = typed.distinct === undefined ? text : text.replace(typed.distinct, HIDDEN);
  const parts: Array<{ readonly text: string; readonly before: string | undefined }> = [];
  let done = 0;
  let last: string | undefined;
  for (const { 0: quote, index } of clean.matchAll(QUOTE)) {
    const text = clean.slice(done, index);
    const before = last === quote ? clean.slice(Math.max(0, done - 20), done) : undefined;
    parts.push({ text, before }, { text: quote, before: undefined });
    done = index + quote.length;
    last = quote;
  }
  parts.push({ text: clean.slice(done), before: undefined });
  const read = parts.filter(({ before }) => before !== undefined && READ.test(before));
  const wrapped = new Set(
    read.flatMap((part, index) => {
      const next = read[index + 1];
      return next !== undefined && isWrapped(typed, part.text, next.text) ? [part, next] : [];
    }),
  );
  return parts
    .map((part) => {
      if (wrapped.has(part)) return HIDDEN;
      return part.before === undefined ? part.text : withoutQuoted(typed, part.before, part.text);
    })
    .join("");
};

/** Fox's own words and names, which hold no typed text outside quotes. */
const FIXED = new Set([
  "id",
  "do",
  "code",
  "type",
  "app",
  "mimeType",
  "status",
  "data",
  "toolName",
]);
const PROSE = new Set(["note", "message", "changes", "text", "error"]);

/** The text a repeated step stops at may be one that was typed. */
const withoutUntil = (typed: Typed, steps: ReadonlyArray<unknown>, depth: number) => {
  const kept = steps.map((step) => {
    if (!isStep(step) || typeof step.until !== "string") return step;
    const until = typed.shown.includes(flat(step.until)) ? HIDDEN : scrub(typed, step.until, depth);
    return until === step.until ? step : { ...step, until };
  });
  return kept.some((step, index) => step !== steps[index]) ? kept : steps;
};

const scrub = (typed: Typed, value: unknown, depth: number, key = ""): unknown => {
  if (typeof value === "string") {
    if (FIXED.has(key)) return value;
    if (/^\s*[[{]/.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        const kept = scrub(typed, parsed, depth + 1);
        return kept === parsed ? value : JSON.stringify(kept);
      } catch {
        return withoutValues(typed, value);
      }
    }
    if (typed.long.includes(flat(value))) return HIDDEN;
    if (key === "title") return withoutTitle(typed, value);
    const kept = withoutValues(typed, value);
    return PROSE.has(key) || kept.includes('"') || typed.inside === undefined
      ? kept
      : kept.replace(typed.inside, HIDDEN);
  }
  if (typeof value !== "object" || value === null || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    const kept = value.map((entry) => scrub(typed, entry, depth + 1, key));
    return kept.some((entry, index) => entry !== value[index]) ? kept : value;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  let kept: Record<string, unknown> | undefined;
  for (const [name, entry] of Object.entries(value)) {
    const next =
      name === "steps" && Array.isArray(entry) && entry.some(isStep)
        ? withoutUntil(typed, entry, depth + 1)
        : scrub(typed, entry, depth + 1, name);
    if (next !== entry) kept = { ...(kept ?? value), [name]: next };
  }
  return kept ?? value;
};

const without = <T>(value: T, texts: ReadonlySet<string>): T => {
  const kept = hide(value, 0);
  return (texts.size === 0 ? kept : scrub(makeTyped(texts), kept, 0)) as T;
};

/**
 * Leaves out what an agent typed into apps, from the call and from the result next to it. Whether
 * a field takes a password is known only after the step ran, so no typed text is recorded; the
 * result says which steps went into one. A later call that reads an ordinary field keeps its text.
 */
export const withoutTypedText = <T>(value: T): T => {
  const texts = new Set<string>();
  collect(value, 0, texts);
  return without(value, texts);
};

const MAX_CALLS = 200;
const MAX_TEXTS = 50;

/** `withoutTypedText` for calls and results that come one by one, matched by `key`. */
export const rememberTypedText = () => {
  const calls = new Map<string, Set<string>>();
  return <T>(key: string, value: T): T => {
    const texts = calls.get(key) ?? new Set<string>();
    collect(value, 0, texts);
    if (texts.size === 0) return without(value, texts);
    for (const text of texts) {
      if (texts.size <= MAX_TEXTS) break;
      texts.delete(text);
    }
    calls.delete(key);
    calls.set(key, texts);
    for (const old of calls.keys()) {
      if (calls.size <= MAX_CALLS) break;
      calls.delete(old);
    }
    return without(value, texts);
  };
};
