import { askWords, relatedStems } from "@t3tools/shared/askWords";

/** The newest rows read for one word, so a word in every message costs the same as a common one. */
export const PLAIN_WORD_HIT_LIMIT = 3000;
const WORD_LIMIT = 8;
const RELATED_LIMIT = 6;
const RELATED = 0.7;
/** How many messages are read and scored whole. */
const READ_LIMIT = 120;
/** A chat answers with all its messages, but the one that holds the words counts most. */
const REST_OF_CHAT = 0.35;
/** Words in one sentence belong together more than words spread over a long message. */
const SENTENCE = 0.25;
const LOWEST = 0.34;

export interface PlainWordTerm {
  readonly stems: ReadonlyArray<{ readonly stem: string; readonly sure: number }>;
}

/** What to look for, for each word that carries the subject. The index needs three letters. */
export function plainWordTerms(query: string): PlainWordTerm[] {
  const seen = new Set<string>();
  return askWords(query)
    .filter(({ stem, light }) => !light && !seen.has(stem) && seen.add(stem))
    .map(({ stem }) => ({
      stems: [
        { stem, sure: 1 },
        ...relatedStems(stem)
          .filter((other) => other !== stem)
          .slice(0, RELATED_LIMIT)
          .map((other) => ({ stem: other, sure: RELATED })),
      ].filter((term) => Array.from(term.stem).length >= 3),
    }))
    .filter(({ stems }) => stems.length > 0)
    .slice(0, WORD_LIMIT);
}

/** The rows with the rarest words first, and how much each word counts. */
export function rankPlainWordRows(
  terms: ReadonlyArray<PlainWordTerm>,
  hits: ReadonlyMap<string, ReadonlyArray<number>>,
  total: number,
): { readonly rowids: ReadonlyArray<number>; readonly rarity: ReadonlyMap<string, number> } {
  const rarity = new Map<string, number>();
  const scores = new Map<number, number>();
  for (const { stems } of terms) {
    const word = stems[0]!.stem;
    const count = Math.max(0, ...stems.map(({ stem }) => hits.get(stem)?.length ?? 0));
    const weight = Math.log(1 + (total + 1) / (1 + count));
    rarity.set(word, weight);
    const own = new Map<number, number>();
    for (const { stem, sure } of stems) {
      for (const rowid of hits.get(stem) ?? []) {
        if ((own.get(rowid) ?? 0) < sure) own.set(rowid, sure);
      }
    }
    for (const [rowid, sure] of own) scores.set(rowid, (scores.get(rowid) ?? 0) + weight * sure);
  }
  const rowids = [...scores]
    .sort((left, right) => right[1] - left[1] || right[0] - left[0])
    .slice(0, READ_LIMIT)
    .map(([rowid]) => rowid);
  return { rowids, rarity };
}

/** One row for each chat: the message that answers best, with what the rest of the chat adds. */
export function rankPlainWordMessages<
  M extends { readonly threadId: string; readonly text: string },
>(
  terms: ReadonlyArray<PlainWordTerm>,
  rarity: ReadonlyMap<string, number>,
  messages: ReadonlyArray<M>,
) {
  const weights = terms.map(({ stems }) => rarity.get(stems[0]!.stem) ?? 1);
  const asked = weights.reduce((sum, weight) => sum + weight, 0);
  const share = (found: ReadonlyArray<number>) =>
    found.reduce((sum, sure, at) => sum + sure * weights[at]!, 0) / asked;
  const chats = new Map<string, { message: M; quality: number; hits: number; found: number[] }>();
  for (const message of messages) {
    // The index matches inside words too, so each word is checked as a word here.
    const find = (text: string) => {
      const held = new Set(askWords(text).map(({ stem }) => stem));
      return terms.map(({ stems }) =>
        Math.max(0, ...stems.map(({ stem, sure }) => (held.has(stem) ? sure : 0))),
      );
    };
    const parts = message.text
      .split(/[.!?\n]+/u)
      .filter((part) => part.trim() !== "")
      .map(find);
    const found = terms.map((_, at) => Math.max(0, ...parts.map((part) => part[at]!)));
    const whole = share(found);
    const sentence = Math.max(0, ...parts.map(share));
    const quality = whole * (1 - SENTENCE) + sentence * SENTENCE;
    if (quality === 0) continue;
    const chat = chats.get(message.threadId);
    if (!chat) {
      chats.set(message.threadId, { message, quality, hits: 1, found });
      continue;
    }
    chat.hits += 1;
    chat.found = chat.found.map((sure, at) => Math.max(sure, found[at]!));
    if (quality > chat.quality) {
      chat.message = message;
      chat.quality = quality;
    }
  }
  return [...chats.values()]
    .map(({ message, quality, hits, found }) => ({
      message,
      hits,
      quality: quality + (share(found) - quality) * REST_OF_CHAT,
      offset: firstWord(message.text, terms),
    }))
    .filter(({ quality }) => quality >= LOWEST)
    .sort((left, right) => right.quality - left.quality || right.hits - left.hits);
}

function firstWord(text: string, terms: ReadonlyArray<PlainWordTerm>): number {
  const lower = text.toLowerCase();
  for (const { stems } of terms) {
    for (const { stem } of stems) {
      const at = lower.search(
        new RegExp(`(?<![\\p{L}\\p{N}])${stem.replace(/[^\p{L}\p{N}]/gu, "")}`, "u"),
      );
      if (at !== -1) return at;
    }
  }
  return 0;
}
