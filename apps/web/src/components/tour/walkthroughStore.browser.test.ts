import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { readLocalStorageValue } from "../../hooks/useLocalStorage";
import { finishFeature, isFeatureNew, noteBeta } from "./walkthroughStore";

const Saved = Schema.Struct({ done: Schema.Array(Schema.String), knownBeta: Schema.Number });
const isNew = (id: string, since: number) =>
  isFeatureNew(readLocalStorageValue("fox:walkthrough:v1", null, Schema.NullOr(Saved))!, {
    id,
    since,
  });

const fromStart = (): Disposable => {
  localStorage.removeItem("fox:walkthrough:v1");
  return { [Symbol.dispose]: () => localStorage.removeItem("fox:walkthrough:v1") };
};

it("marks nothing as new for a person who starts with this beta", () => {
  using _store = fromStart();
  noteBeta(7, false);
  expect([isNew("old", 6), isNew("plans", 7)]).toEqual([false, false]);
});

it("marks only what the update brought, until the person has seen it", () => {
  using _store = fromStart();
  noteBeta(7, true);
  expect([isNew("old", 6), isNew("plans", 7)]).toEqual([false, true]);
  noteBeta(7, true);
  expect(isNew("plans", 7)).toBe(true);
  finishFeature("plans");
  expect(isNew("plans", 7)).toBe(false);
  noteBeta(8, true);
  expect([isNew("other", 7), isNew("next", 8)]).toEqual([false, true]);
});
