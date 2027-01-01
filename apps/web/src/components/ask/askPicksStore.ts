import { type AskPicks, recordAskPick } from "@t3tools/client-runtime/ask-picks";
import * as Schema from "effect/Schema";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "../../hooks/useLocalStorage";

const KEY = "fox:ask-picks:v1";
const Picks = Schema.Record(Schema.String, Schema.Array(Schema.String));

export function readAskPicks(): AskPicks {
  try {
    return getLocalStorageItem(KEY, Picks) ?? {};
  } catch {
    return {};
  }
}

export function saveAskPick(query: string, id: string): void {
  try {
    setLocalStorageItem(KEY, recordAskPick(readAskPicks(), query, id), Picks);
  } catch {
    // A full or blocked storage only loses the order of the next search.
  }
}

export const clearAskPicks = (): void => removeLocalStorageItem(KEY);
