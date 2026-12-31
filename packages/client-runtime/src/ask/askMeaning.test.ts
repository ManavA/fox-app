import { expect, it } from "vite-plus/test";

import type { AskDoc, AskRow } from "./ask.ts";
import { mostPickedActions } from "./askPicks.ts";
import { askCandidates, joinMeaning } from "./askMeaning.ts";

const row = (id: string, score: number): AskRow => ({ id, kind: "setting", score, why: null });
const setting = (at: number): AskDoc => ({
  id: `setting:${at}`,
  kind: "setting",
  title: `A setting with a rather long name ${at}`,
});

it("offers at most 30 short names, with the few things that words miss", () => {
  const docs = new Map(Array.from({ length: 60 }, (_, at) => [`setting:${at}`, setting(at)]));
  docs.set("terminal:dev", { id: "terminal:dev", kind: "terminal", title: "vp dev" });
  const candidates = askCandidates(
    Array.from({ length: 30 }, (_, at) => row(`setting:${at}`, 0.3)),
    docs,
  );
  expect(candidates.length).toBeLessThanOrEqual(30);
  expect(candidates.map(({ id }) => id)).toContain("terminal:dev");
  expect(candidates.reduce((sum, { label }) => sum + label.length, 0)).toBeLessThanOrEqual(1_200);
});

it("offers the actions picked most", () => {
  const action = { id: "action:wrapped", kind: "action", title: "Wrapped" } as const;
  const picks = { party: [action.id], year: [action.id, "setting:1"] };
  expect(mostPickedActions(picks)).toEqual([action.id]);
  expect(askCandidates([], new Map([[action.id, action]]), mostPickedActions(picks))).toHaveLength(
    1,
  );
});

it("moves a likely row up, but never above a strong answer by words", () => {
  const choices = [
    { id: "b", probability: 0.8 },
    { id: "new", probability: 0.15 },
    { id: "c", probability: 0.05 },
  ];
  const weak = [row("a", 0.4), row("b", 0.3), row("c", 0.3)];
  expect(joinMeaning(weak, choices, 8)).toEqual(["b", "new", "a", "c"]);
  expect(joinMeaning([row("a", 1.2), row("b", 0.3)], choices, 8)).toEqual(["a", "b", "new"]);
  expect(joinMeaning([row("a", 0.4)], [], 8)).toEqual(["a"]);
});
