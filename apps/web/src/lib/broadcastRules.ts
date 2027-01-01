const octet = /(?:25[0-5]|2[0-4]\d|1?\d?\d)/.source;
/** A name such as SECRET_KEY, token or DB_PASSWORD. */
const secretName =
  /(?<![\w.-])[\w.-]{0,128}(?:(?:api|access|private|secret)[_-]?key|token|passw(?:or)?d|passphrase|secret)(?:[_-]?(?:access|key|base|value))*/
    .source;
const typeName =
  /(?:string|str|bool|boolean|int|integer|float|double|number|char|data|any|object|null|nil|none|undefined|unknown|void|never)/
    .source;
const type = `(?:(?:optional|option|maybe|array|list|set|promise)<|\\[)*${typeName}[\\]>?]*`;
/** What may follow a secret's name and stay readable. Everything else counts as the secret. */
const onlyTypes = `(?!${type}(?:\\|${type})*(?![^\\s,;)}]))`;

/** What broadcast mode hides. The native Mac app has the same rules in ScreenMask.swift. */
export const broadcastRules = new RegExp(
  [
    /:\/\/[^\s/:@]{0,64}:[^\s/]{1,256}@/.source,
    /[\w.+%-]{1,64}@[\w.-]+\.[a-z]{2,}/.source,
    `(?<![\\w.])(?<!\\bversion )(?<!/(?=\\d{1,3}\\.0\\.0\\.0\\b))(?:${octet}\\.){3}${octet}(?!\\w|\\.\\d)`,
    /(?<!\w)(?:[\da-f]{2}:){5}[\da-f]{2}(?!\w)/.source,
    /(?<![\w:])(?=[\da-f:]*[\da-f])(?![\da-f:]*:::)(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?=[\da-f:]*::)[\da-f]{0,4}(?::[\da-f]{0,4}){2,7})(?![\w:])/
      .source,
    /\b(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AIza|AKIA|npm_|hf_)[\w-]{8,}/.source,
    /\bbearer\s+(?!tokens?\b)[\w.+/%=~-]{6,}/.source,
    `${secretName}["']?[ \\t]*(?::=|=>|[:=])[ \\t]*(?:"[^"\\n]+"|'[^'\\n]+'|${onlyTypes}(?=[^\\s"'\`<>]*\\w)[^\\s"'\`<>]+)`,
    /(?:US\$|[€£])\s?\d[\d,.\u00a0\u202f]*|\$\s?\d(?:[\d,.\u00a0\u202f]*\d|(?=(?:k|m|bn)\b|\s(?:million|billion|thousand|usd|per|an?)\b))/
      .source,
    /\b\d[\d,.\u00a0\u202f]{0,32}\s?(?:US\$|\$US\b|[€£]|\$(?![\w{(])|USD\b)/.source,
  ].join("|"),
  "gi",
);

/** For text that the system draws itself, such as notifications and native tooltips. */
export const maskBroadcastPlainText = (text: string) => text.replace(broadcastRules, "•••");
