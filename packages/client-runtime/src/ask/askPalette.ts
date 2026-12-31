import { type AskDoc, type AskKind, buildAskIndex, rankAsk } from "./ask.ts";

interface PaletteItem {
  readonly key: string;
  readonly kind: "action" | "project" | "thread" | "terminal";
  readonly title: string;
  readonly detail?: string;
  readonly searchTerms: ReadonlyArray<string>;
}
interface FoundItem extends PaletteItem {
  readonly fromMessages?: boolean;
  readonly source?: AskKind;
}

/** The phone apps' own command names, by the id that carries their other names. */
const LIKE: Readonly<Record<string, string>> = {
  newTask: "action:new-thread-in",
  newThread: "action:new-thread",
  addProject: "action:add-project",
  triage: "action:triage",
  settings: "action:settings",
  usage: "action:usage",
  files: "action:open-file-picker",
  agents: "action:open-thread-subagents",
  terminal: "terminal-actions",
  copyThreadReference: "action:copy-thread-link",
  shareWithGuest: "action:share-thread-with-guest",
};

/** The best rows over every kind first, then what the word search found besides. */
export function rankPaletteResults<Item extends PaletteItem, Result extends FoundItem>(
  query: string,
  items: ReadonlyArray<Item>,
  found: ReadonlyArray<Result>,
  messages: ReadonlyMap<
    string,
    { readonly snippet: string; readonly quality?: number | undefined }
  >,
): ReadonlyArray<Result | (Item & Pick<FoundItem, "fromMessages" | "source">)> {
  if (query.trim() === "" || query.startsWith(">")) return found;
  const resultByKey = new Map(found.map((item) => [item.key, item]));
  const all = new Map<string, Item | Result>(items.map((item) => [item.key, item]));
  for (const item of found) all.set(item.key, item);
  const docs = [...all.values()].map((item): AskDoc => {
    const message = item.kind === "thread" ? messages.get(item.key) : undefined;
    const like = LIKE[item.key];
    return {
      id: item.key,
      kind: item.kind === "thread" ? "chat" : item.kind,
      title: item.title,
      names: item.searchTerms,
      ...(like === undefined ? {} : { like }),
      ...(message
        ? { text: message.snippet, lift: Math.min(1, message.quality ?? 0) }
        : item.detail === undefined
          ? {}
          : { text: item.detail }),
    };
  });
  const first = rankAsk(query, buildAskIndex(docs)).map(({ id, kind }) => {
    const item = resultByKey.get(id) ?? all.get(id)!;
    return { ...item, source: kind, ...(messages.has(id) ? { fromMessages: true } : {}) };
  });
  const listed = new Set(first.map(({ key }) => key));
  return [...first, ...found.filter(({ key }) => !listed.has(key))];
}
