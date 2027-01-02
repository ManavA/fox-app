import { JWT, TOKEN_PREFIX } from "@t3tools/shared/telemetryScrub";

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu;
const URL_LOGIN = /(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+(?=@)/giu;
const HOME_FOLDER =
  /(?<![\w.:/~-])(?:\/(?:home|Users)\/|[A-Za-z]:\\Users\\)[^\s/\\"'\x60<>(){},;:|]+(?=[/\\]|\b)/gu;

const REMOVED = "[removed]";
const RULES = [
  [PRIVATE_KEY, REMOVED],
  [TOKEN_PREFIX, REMOVED],
  [JWT, REMOVED],
  [URL_LOGIN, REMOVED],
  [HOME_FOLDER, "~"],
] as const;

export interface CleanText {
  readonly text: string;
  readonly changedLines: ReadonlyArray<number>;
}

/** What an agent may send to an issue tracker: no keys, no name of the person's home folder. */
export function cleanAgentText(text: string): CleanText {
  const lines = RULES.flatMap(([pattern]) =>
    [...text.matchAll(pattern)].map((match) => text.slice(0, match.index).split("\n").length),
  );
  return {
    text: RULES.reduce((result, [pattern, next]) => result.replace(pattern, next), text),
    changedLines: [...new Set(lines)].toSorted((a, b) => a - b),
  };
}
