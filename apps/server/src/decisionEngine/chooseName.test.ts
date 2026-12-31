import { expect, it, vi } from "vite-plus/test";

import { chooseWithin } from "./chooseName.ts";
import { askSystemOneNames } from "./systemOne.ts";

it("passes on how likely each name is", async () => {
  expect(await chooseWithin(async () => [0.2, 0.8])).toEqual([0.2, 0.8]);
});

it("answers with nothing when the model is absent, fails or is too slow", async () => {
  expect(await chooseWithin(async () => undefined)).toEqual([]);
  expect(await chooseWithin(() => Promise.reject(new Error("stopped")))).toEqual([]);
  let aborted = false;
  const slow = (signal: AbortSignal) =>
    new Promise<undefined>(() => signal.addEventListener("abort", () => (aborted = true)));
  expect(await chooseWithin(slow, 1)).toEqual([]);
  expect(aborted).toBe(true);
});

it("keeps the order of the names and refuses an incomplete answer", async () => {
  let probabilities: Record<string, number> = { r1: 0.9, r0: 0.1 };
  const fetched = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ answers: { decision: { probabilities } } }));
  const ask = () =>
    askSystemOneNames(
      new URL("http://127.0.0.1:32001"),
      "test-key",
      { words: "too bright", names: ["Usage", "Color scheme"] },
      new AbortController().signal,
    );
  try {
    expect(await ask()).toEqual([0.1, 0.9]);
    probabilities = { r1: 1 };
    expect(await ask()).toBeUndefined();
  } finally {
    fetched.mockRestore();
  }
});
