import { foldSearchQuery } from "@t3tools/shared/paletteSearch";

import { ASK_PHRASES } from "./askPhrases.ts";
import { type AskTask, asksForFailure, askHints } from "./askIntent.ts";
import { type AskWord, askTypos, askWords, relatedStems } from "@t3tools/shared/askWords";

export type AskKind =
  | "action"
  | "setting"
  | "chat"
  | "file"
  | "code"
  | "note"
  | "terminal"
  | "page"
  | "help"
  | "skill"
  | "project"
  | "task";

/** One thing the field can find. */
export interface AskDoc {
  readonly id: string;
  readonly kind: AskKind;
  readonly title: string;
  /** Other names, each on its own. */
  readonly names?: ReadonlyArray<string>;
  /** Text about it, such as a message or a path. Counts less than a name. */
  readonly text?: string;
  /** How well its own search ranked it, from 0 to 1. */
  readonly lift?: number;
  readonly failing?: boolean;
  /** Comes after an equal answer, such as the shortcut of an action. */
  readonly minor?: boolean;
  /** The id whose other names it shares, where an app uses ids of its own. */
  readonly like?: string;
}

export interface AskRow {
  readonly id: string;
  readonly kind: AskKind;
  readonly score: number;
  /** The other name or text that matched, when the title does not show why. */
  readonly why: string | null;
}

interface Field {
  readonly text: string;
  readonly folded: string;
  readonly words: ReadonlyMap<string, number>;
  readonly weight: number;
  readonly kind: "title" | "name" | "text";
}
interface Entry {
  readonly doc: AskDoc;
  readonly fields: ReadonlyArray<Field>;
}
export interface AskIndex {
  readonly entries: ReadonlyArray<Entry>;
  /** Which entries hold a stem. */
  readonly holders: ReadonlyMap<string, ReadonlyArray<number>>;
  readonly stems: ReadonlyArray<string>;
}

const LIGHT = 0.12;
const RELATED_WEIGHT = 0.7;
const PREFIX_WEIGHT = 0.8;
const TYPO_WEIGHT = 0.75;
const PART_WEIGHT = 0.6;
const LEAST_RARITY = 0.35;
const LOWEST = 0.2;
/** A doc its own search found by meaning may share no word with the request. */
const LIFT_WEIGHT = 0.5;
/** The code search always answers, so its order alone says little unless code was asked for. */
const UNASKED_CODE = 0.3;
const OTHER_ASKED_CODE = 0.15;
/** A named number of agents or a plan is plain; a verb alone gives way to a good match. */
const TASK_SCORE = { race: 1.5, plan: 1.1, send: 0.62 } as const;
const MINOR = 0.8;
/** Rows this far below the first are noise. */
const FAR_BEHIND = 0.45;
export const ASK_ROWS = 8;

const KNOWN_ENTRIES = 12_000;
/** By id: a screen makes its rows anew on every key, while their names stay the same. */
const entryOf = new Map<string, Entry>();
let lastIndex: AskIndex = { entries: [], holders: new Map(), stems: [] };

const sameDoc = (left: AskDoc, right: AskDoc) =>
  left === right ||
  (left.kind === right.kind &&
    left.title === right.title &&
    left.text === right.text &&
    left.like === right.like &&
    left.lift === right.lift &&
    left.failing === right.failing &&
    left.minor === right.minor &&
    left.names?.length === right.names?.length &&
    (left.names ?? []).every((name, at) => name === right.names![at]));

function readField(text: string, weight: number, kind: Field["kind"]): Field {
  const words = new Map<string, number>();
  for (const { stem, light } of askWords(text)) {
    words.set(stem, Math.max(words.get(stem) ?? 0, light ? LIGHT : 1));
  }
  return { text, folded: foldSearchQuery(text), words, weight, kind };
}

function readEntry(doc: AskDoc): Entry {
  const known = entryOf.get(doc.id);
  if (known && sameDoc(known.doc, doc)) return known;
  const phrases = ASK_PHRASES[doc.like ?? doc.id]?.split(";").map((phrase) => phrase.trim()) ?? [];
  const names = (doc.names ?? []).filter((name) => name !== "" && name !== doc.title);
  const entry: Entry = {
    doc,
    fields: [
      readField(doc.title, 1, "title"),
      ...phrases.map((phrase) => readField(phrase, 0.97, "name")),
      ...names.map((name) => readField(name, 0.85, "name")),
      ...(doc.text ? [readField(doc.text, 0.72, "text")] : []),
    ],
  };
  if (entryOf.size >= KNOWN_ENTRIES) entryOf.clear();
  entryOf.set(doc.id, entry);
  return entry;
}

/** Reads names ahead of the first key. */
export const readAhead = (docs: ReadonlyArray<AskDoc>): void => docs.forEach(readEntry);

export function buildAskIndex(docs: ReadonlyArray<AskDoc>): AskIndex {
  const entries = docs.map(readEntry);
  if (
    entries.length === lastIndex.entries.length &&
    entries.every((entry, at) => entry === lastIndex.entries[at])
  ) {
    return lastIndex;
  }
  const holders = new Map<string, number[]>();
  entries.forEach(({ fields }, at) => {
    for (const { words } of fields) {
      for (const stem of words.keys()) {
        const list = holders.get(stem);
        if (!list) holders.set(stem, [at]);
        else if (list.at(-1) !== at) list.push(at);
      }
    }
  });
  lastIndex = { entries, holders, stems: [...holders.keys()] };
  return lastIndex;
}

function rarityOf(index: AskIndex) {
  const total = Math.max(index.entries.length, 200);
  return (stem: string) =>
    Math.max(
      LEAST_RARITY,
      Math.log(1 + total / (1 + (index.holders.get(stem)?.length ?? 0))) / Math.log(1 + total),
    );
}

/** Which stems of the index a typed word can mean, with how sure that is. */
function meanings(word: AskWord, index: AskIndex, isLast: boolean): Map<string, number> {
  const found = new Map<string, number>();
  const add = (stem: string, weight: number) => {
    if (index.holders.has(stem) && (found.get(stem) ?? 0) < weight) found.set(stem, weight);
  };
  const { stem } = word;
  add(stem, 1);
  for (const other of relatedStems(stem)) add(other, RELATED_WEIGHT);
  if (word.light) return found;
  if (stem.length >= (isLast ? 2 : 4)) {
    for (const other of index.stems) {
      if (other.length > stem.length && other.startsWith(stem)) add(other, PREFIX_WEIGHT);
      else if (
        // German joins words: "Zeilen" sits inside "Zeilenumbruch".
        stem.length >= 5 &&
        other.length >= 5 &&
        (other.includes(stem) || stem.includes(other))
      ) {
        add(other, PART_WEIGHT);
      }
    }
  }
  const isKnown = [...found.values()].some((weight) => weight >= PREFIX_WEIGHT);
  if (!isKnown && word.word.length >= 4) {
    const most = stem.length >= 7 ? 2 : 1;
    for (const other of index.stems) {
      if (other[0] !== stem[0] && other[1] !== stem[1]) continue;
      const typos = askTypos(stem, other, most);
      if (typos <= most) add(other, TYPO_WEIGHT - (typos - 1) * 0.15);
    }
  }
  return found;
}

export interface AskOptions {
  /** What was picked before for the same words, newest first. */
  readonly picked?: ReadonlyArray<string>;
  /** Offers the request itself as work for an agent. */
  readonly task?: AskTask | null;
  readonly limit?: number;
  /** Keeps weak rows too, for a second judge. */
  readonly weak?: boolean;
}

/** One list over everything: exact names first, then the nearest meaning. */
export function rankAsk(query: string, index: AskIndex, options: AskOptions = {}): AskRow[] {
  const typed = askWords(query);
  if (typed.length === 0) return [];
  const rarity = rarityOf(index);
  const onlyLight = typed.every((word) => word.light);
  const words = typed.map((word, at) => ({
    found: meanings(word, index, at === typed.length - 1),
    amount: (word.light && !onlyLight ? LIGHT : 1) * rarity(word.stem),
  }));
  const asked = words.reduce((sum, { amount }) => sum + amount, 0);
  const folded = foldSearchQuery(query);
  const hints = askHints(query);
  const unaskedCode = Object.values(hints).some((amount) => amount >= 0.3)
    ? OTHER_ASKED_CODE
    : UNASKED_CODE;
  const wantsFailure = asksForFailure(query);
  const picked = options.picked ?? [];
  const candidates = new Set<number>();
  for (const { found } of words) {
    for (const stem of found.keys()) for (const at of index.holders.get(stem)!) candidates.add(at);
  }

  index.entries.forEach(({ doc }, at) => {
    if (doc.lift || (wantsFailure && doc.failing === true)) candidates.add(at);
  });

  const rows: AskRow[] = [];
  const { task } = options;
  if (task) {
    rows.push({ id: `task:${task.mode}`, kind: "task", score: TASK_SCORE[task.mode], why: null });
  }
  for (const candidate of candidates) {
    const { doc, fields } = index.entries[candidate]!;
    let best = 0;
    let bestField = fields[0]!;
    const covered = words.map(() => 0);
    for (const field of fields) {
      let hit = 0;
      const used = new Set<string>();
      words.forEach(({ found, amount }, position) => {
        let match = 0;
        let matched = "";
        for (const [stem, sure] of found) {
          if (sure > match && field.words.has(stem)) {
            match = sure;
            matched = stem;
          }
        }
        if (match === 0) return;
        used.add(matched);
        hit += amount * match;
        covered[position] = Math.max(covered[position]!, match * field.weight);
      });
      if (hit === 0) continue;
      let value = field.weight * (hit / asked);
      if (field.kind !== "text") {
        let size = 0;
        let said = 0;
        for (const [stem, amount] of field.words) {
          const own = amount * rarity(stem);
          size += own;
          if (used.has(stem)) said += own;
        }
        value *= 0.55 + 0.45 * (said / size);
        if (field.folded === folded) value += field.kind === "title" ? 0.6 : 0.3;
        else if (field.kind === "title" && folded.length >= 3 && field.folded.startsWith(folded))
          value += 0.2;
      }
      if (value > best) {
        best = value;
        bestField = field;
      }
    }
    const isUnaskedCode =
      (doc.kind === "code" || doc.kind === "file") && (hints[doc.kind] ?? 0) <= 0;
    const lift = (doc.lift ?? 0) * (isUnaskedCode ? unaskedCode : 1);
    best = Math.max(best, LIFT_WEIGHT * lift);
    if (best === 0 && doc.failing !== true) continue;
    const whole =
      words.reduce((sum, { amount }, position) => sum + amount * covered[position]!, 0) / asked;
    const pick = picked.indexOf(doc.id);
    const score =
      Math.max(best, 0.55 * best + 0.4 * whole) * (doc.minor ? MINOR : 1) +
      (hints[doc.kind] ?? 0) * Math.min(1, best * 1.6) +
      0.15 * lift +
      (pick === -1 ? 0 : 2 - pick * 0.01) +
      (wantsFailure && doc.failing === true ? 1 : 0);
    if (score < (options.weak ? LOWEST / 2 : LOWEST)) continue;
    const showsWhy = typed.some(({ stem, light }) => !light && fields[0]!.words.has(stem));
    rows.push({
      id: doc.id,
      kind: doc.kind,
      score,
      why: showsWhy || bestField.kind === "title" ? null : bestField.text,
    });
  }
  rows.sort((left, right) => right.score - left.score);
  if (options.weak) return rows.slice(0, options.limit ?? ASK_ROWS);
  return goodRows(rows, options.limit);
}

/** The rows worth showing among sorted ones. */
export function goodRows(rows: ReadonlyArray<AskRow>, limit = ASK_ROWS): AskRow[] {
  const least = Math.max(LOWEST, FAR_BEHIND * Math.min(1, rows[0]?.score ?? 0));
  return rows.filter(({ score }) => score >= least).slice(0, limit);
}
