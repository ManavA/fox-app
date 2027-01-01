import { expect, it, onTestFinished } from "vite-plus/test";

import { laterIn } from "./computerTunnel";

/** What a browser does to a page nobody sees: its timers wait, its messages do not. */
const holdTimers = () => {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
  onTestFinished(() => void (globalThis.setTimeout = real));
};

it("sends gathered messages at once from a tab that nobody sees", async () => {
  holdTimers();
  await new Promise<void>((resolve) => void laterIn(true, 2, resolve));
});

it("takes back what a hidden tab was about to send", async () => {
  const done: string[] = [];
  laterIn(true, 2, () => done.push("taken back"))();
  await new Promise<void>((resolve) => void laterIn(true, 2, resolve));
  expect(done).toEqual([]);
});
