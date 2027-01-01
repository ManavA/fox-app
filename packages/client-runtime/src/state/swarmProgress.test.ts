import { expect, it } from "vite-plus/test";
import { swarmProgress } from "./swarmProgress.ts";

it("keeps simultaneous workers current and only names a next worker when there is one candidate", () => {
  const a = { title: "Read the notes", state: "working" as const };
  const b = { title: "Check the map", state: "blocked" as const };
  const c = { title: "Print the map", state: "queued" as const };
  const d = { title: "Prepare the route", state: "done" as const };
  expect(swarmProgress([a, b, c, d])).toEqual({ current: [a, b], next: c, finished: 1, total: 4 });
  expect(swarmProgress([a, c, { ...c, title: "Mark the stops" }])?.next).toBeNull();
  expect(swarmProgress([d, { ...a, state: "failed" }])).toBeNull();
  expect(swarmProgress([])).toBeNull();
});
