import { askWords } from "@t3tools/shared/askWords";

/** What was picked for which words, newest words last. */
export type AskPicks = Readonly<Record<string, ReadonlyArray<string>>>;

const REQUESTS = 300;
const PICKS = 3;

/** The same words in another form or order are the same request. */
function requestKey(query: string): string {
  const words = askWords(query);
  const own = words.filter(({ light }) => !light);
  return [...new Set((own.length > 0 ? own : words).map(({ stem }) => stem))].sort().join(" ");
}

export function recordAskPick(picks: AskPicks, query: string, id: string): AskPicks {
  const key = requestKey(query);
  if (key === "") return picks;
  const { [key]: before = [], ...rest } = picks;
  const kept = Object.entries(rest).slice(1 - REQUESTS);
  return Object.fromEntries([
    ...kept,
    [key, [id, ...before.filter((other) => other !== id)].slice(0, PICKS)],
  ]);
}

/** The actions picked for the most requests. */
export function mostPickedActions(picks: AskPicks): ReadonlyArray<string> {
  const counts = new Map<string, number>();
  for (const id of Object.values(picks).flat()) {
    if (/^(?:thread-)?action:/u.test(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 4)
    .map(([id]) => id);
}

export const askPicksFor = (picks: AskPicks, query: string): ReadonlyArray<string> =>
  picks[requestKey(query)] ?? [];
