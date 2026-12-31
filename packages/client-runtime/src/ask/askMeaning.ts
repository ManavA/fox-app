import type { AskDoc, AskKind, AskRow } from "./ask.ts";
import { ASK_PHRASES } from "./askPhrases.ts";

export interface AskCandidate {
  readonly id: string;
  readonly label: string;
}
export interface AskChoice {
  readonly id: string;
  readonly probability: number;
}

const CANDIDATES = 30;
/** All labels together, so that a small model reads them in one step. */
const LETTERS = 1_200;
const LABEL = 72;
/** An answer by words this good stays first. */
const STRONG = 0.9;
/** The judge must be this sure of a row to move it up. */
const LIKELY = 0.1;

/** Few of each exist, and people rarely know their names. */
const SMALL: ReadonlySet<AskKind> = new Set(["terminal", "page", "skill", "note"]);
const SMALL_EACH = 3;
const COMMON = [
  "action:new-thread",
  "action:new-project",
  "action:add-project",
  "action:search-project-contents",
  "action:open-thread-subagents",
  "action:usage",
  "action:settings",
  "action:share-thread-with-guest",
];
const TASKS: Readonly<Record<string, string>> = {
  "task:send": "give this work to an agent",
  "task:plan": "ask an agent to plan this work first",
  "task:race": "let several agents try this work",
};

const clip = (text: string, most: number) =>
  text.length > most ? text.slice(0, most).trimEnd() : text;

function labelOf(doc: AskDoc): string {
  const says =
    ASK_PHRASES[doc.like ?? doc.id]
      ?.split(";")
      .slice(0, 2)
      .map((phrase) => phrase.trim())
      .join(", ") ?? doc.text;
  return clip(`${doc.kind}: ${clip(doc.title, 48)}${says ? ` (${says}` : ""}`, LABEL);
}

/** What the judge chooses from: the rows found by words, then a few it could not find by words. */
export function askCandidates(
  rows: ReadonlyArray<AskRow>,
  docs: ReadonlyMap<string, AskDoc>,
  mostPicked: ReadonlyArray<string> = [],
): AskCandidate[] {
  const each = new Map<AskKind, number>();
  const extra = [...docs.values()].filter(({ kind }) => {
    if (!SMALL.has(kind)) return false;
    const count = (each.get(kind) ?? 0) + 1;
    each.set(kind, count);
    return count <= SMALL_EACH;
  });
  const ids = new Set([
    ...rows.slice(0, CANDIDATES - 12).map(({ id }) => id),
    ...extra.map(({ id }) => id),
    ...[...mostPicked, ...COMMON].slice(0, COMMON.length).filter((id) => docs.has(id)),
    ...rows.map(({ id }) => id),
  ]);
  const candidates: AskCandidate[] = [];
  let letters = 0;
  for (const id of ids) {
    const doc = docs.get(id);
    const label = doc ? labelOf(doc) : TASKS[id];
    if (label === undefined) continue;
    letters += label.length + 6;
    if (candidates.length === CANDIDATES || letters > LETTERS) break;
    candidates.push({ id, label });
  }
  return candidates;
}

/** The rows after the judge: a strong answer by words keeps its place. */
export function joinMeaning(
  rows: ReadonlyArray<AskRow>,
  choices: ReadonlyArray<AskChoice>,
  limit: number,
): ReadonlyArray<string> {
  const byWords = rows.map(({ id }) => id);
  if (choices.length === 0) return byWords.slice(0, limit);
  const strong = rows.filter(({ score }) => score >= STRONG).map(({ id }) => id);
  const likely = choices
    .filter(({ probability }) => probability >= LIKELY)
    .sort((left, right) => right.probability - left.probability)
    .map(({ id }) => id);
  return [...new Set([...strong, ...likely, ...byWords])].slice(0, limit);
}
