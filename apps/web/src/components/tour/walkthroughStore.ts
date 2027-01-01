import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

/** Raise it with the first card of a new beta. */
export const THIS_BETA = 8;

const KEY = "fox:walkthrough:v1";

const Shown = Schema.Struct({
  id: Schema.String,
  step: Schema.Number,
  environmentId: Schema.NullOr(EnvironmentId),
  /** The sample, when a step needs it. */
  projectId: Schema.NullOr(ProjectId),
  /** The sample chats when the feature was opened, so that a new one stands out. */
  chats: Schema.Array(ThreadId),
  /** The new chat of this step, with its message ready. */
  draft: Schema.NullOr(Schema.String),
  planId: Schema.NullOr(Schema.String),
});
export type Shown = typeof Shown.Type;

const Walkthrough = Schema.Struct({
  done: Schema.Array(Schema.String),
  /** The newest beta whose features this person could know before this one. */
  knownBeta: Schema.Number,
  /** The beta that ran last. */
  lastBeta: Schema.Number,
});
type Walkthrough = typeof Walkthrough.Type;
const START: Walkthrough = { done: [], knownBeta: 0, lastBeta: 0 };

const read = () => readLocalStorageValue(KEY, START, Walkthrough);
const save = (value: Walkthrough) =>
  writeLocalStorageValue(KEY, value, START, Walkthrough, { keepRejected: true });

export const useWalkthrough = () => useLocalStorage(KEY, START, Walkthrough)[0];

/** At the start of Fox: after an update, only what this beta brought is new. */
export function noteBeta(beta: number, usedFoxBefore: boolean) {
  const value = read();
  if (value.lastBeta >= beta) return;
  const before = value.lastBeta === 0 ? (usedFoxBefore ? beta - 1 : beta) : value.lastBeta;
  save({ ...value, knownBeta: before, lastBeta: beta });
}

const SHOWN_KEY = "fox:walkthrough-shown:v1";
const ShownJson = Schema.fromJsonString(Shown);
const decodeShown = Schema.decodeUnknownOption(ShownJson);
const encodeShown = Schema.encodeSync(ShownJson);
const readShown = () => {
  try {
    return Option.getOrNull(decodeShown(sessionStorage.getItem(SHOWN_KEY)));
  } catch {
    return null;
  }
};
/** The open card belongs to one window, and is still there after that window loads again. */
const useShownStore = create<{ readonly shown: Shown | null }>(() => ({ shown: readShown() }));
export const useShown = () => useShownStore((state) => state.shown);

export const showFeature = (shown: Shown | null) => {
  useShownStore.setState({ shown });
  try {
    if (shown === null) sessionStorage.removeItem(SHOWN_KEY);
    else sessionStorage.setItem(SHOWN_KEY, encodeShown(shown));
  } catch {}
};
export const changeShown = (change: Partial<Shown>) => {
  const { shown } = useShownStore.getState();
  if (shown !== null) showFeature({ ...shown, ...change });
};
export const finishFeature = (id: string) => {
  const value = read();
  save({ ...value, done: [...value.done.filter((other) => other !== id), id] });
  showFeature(null);
};

export const isFeatureNew = (
  { done, knownBeta }: Pick<Walkthrough, "done" | "knownBeta">,
  { id, since }: { readonly id: string; readonly since: number },
) => knownBeta > 0 && since > knownBeta && !done.includes(id);
