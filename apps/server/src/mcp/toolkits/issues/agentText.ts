import { JWT } from "@t3tools/shared/telemetryScrub";

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu;
const URL_LOGIN = /(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+(?=@)/giu;
/** Stricter than telemetry's pattern: here a false match spoils a text that people read. */
const KEY =
  /\b(?:sk-|[spr]k_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|xapp-|AIza|AKIA|ASIA)(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}|\b(?:npm_|hf_)[A-Za-z0-9]{30,}/gu;
/** The home folder of the person, and the same name where another system keeps home folders. */
const homeFolder = (home: string) => {
  const literal = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const name = home.split(/[\\/]/u).findLast((part) => part !== "") ?? home;
  return new RegExp(
    String.raw`(?<![\w.:/~-])(?:${literal(home)}|(?:/home/|/Users/|[A-Za-z]:\\Users\\)${literal(name)})(?![\w-]|\.\w)`,
    "gu",
  );
};

const REMOVED = "[removed]";
const rules = (home: string) =>
  [
    [PRIVATE_KEY, REMOVED],
    [KEY, REMOVED],
    [JWT, REMOVED],
    [URL_LOGIN, REMOVED],
    [homeFolder(home), "~"],
  ] as const;

export interface CleanText {
  readonly text: string;
  readonly changedLines: ReadonlyArray<number>;
}

/** What an agent may send to an issue tracker: no keys, no name of the person's home folder. */
export function cleanAgentText(text: string, home: string): CleanText {
  const all = rules(home);
  const lines = all.flatMap(([pattern]) =>
    [...text.matchAll(pattern)].map((match) => text.slice(0, match.index).split("\n").length),
  );
  return {
    text: all.reduce((result, [pattern, next]) => result.replace(pattern, next), text),
    changedLines: [...new Set(lines)].toSorted((a, b) => a - b),
  };
}
