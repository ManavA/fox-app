import { expect, it } from "@effect/vitest";

import { bestPlace } from "./placementRule.ts";

const GB = 1024 ** 3;
const here = { name: "here", free: 8, used: 0, limit: 8, memoryFree: 16 * GB };
const mini = { name: "mini", free: 14, used: 2, limit: 16, memoryFree: 38 * GB };

it.each([
  ["the smallest share in use", [{ ...here, used: 4, free: 4 }, mini], "mini"],
  ["a share, not the number of free places", [here, mini], "here"],
  ["more memory when the shares are equal", [here, { ...mini, used: 0, free: 16 }], "mini"],
  [
    "this computer when memory differs by less than a gigabyte",
    [here, { ...mini, used: 0, free: 16, memoryFree: 16.5 * GB }],
    "here",
  ],
  ["no full computer", [{ ...here, free: 0 }, mini], "mini"],
  [
    "one that names its places before one that does not",
    [
      { name: "old", free: 9 },
      { ...mini, used: 15, free: 1 },
    ],
    "mini",
  ],
  [
    "one that only says it has places over none",
    [
      { ...here, free: 0 },
      { name: "old", free: 1 },
    ],
    "old",
  ],
  ["nothing when nothing is free", [{ ...here, free: 0 }], undefined],
] as const)("chooses %s", (_, places, expected) => {
  expect(bestPlace<{ name: string } & Parameters<typeof bestPlace>[0][number]>(places)?.name).toBe(
    expected,
  );
});
