import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SwarmPlace } from "@t3tools/contracts/swarm";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { swarmPlaceText } from "./swarmPlaces.ts";

const mini: SwarmPlace = {
  environmentId: EnvironmentId.make("mini"),
  label: "Mac mini",
  state: "chosen",
  used: 2,
  limit: 16,
  memoryFree: 38.9 * 1024 ** 3,
};
const here: SwarmPlace = {
  environmentId: EnvironmentId.make("here"),
  label: "Studio",
  state: "full",
  used: 4,
  limit: 4,
};

it("says where a worker runs, or what each computer lacks while it waits", () => {
  const text = (state: "working" | "queued", places: ReadonlyArray<SwarmPlace>) =>
    swarmPlaceText({ state, places }, mSource);
  expect(text("working", [here, mini])).toEqual({
    where: "Mac mini",
    details: "Studio: 4 of 4 places used. Mac mini: 2 of 16 places used, 38 GB free",
  });
  expect(
    text("queued", [here, { ...mini, state: "other", detail: "Codex is not signed in" }]),
  ).toEqual({
    where: "Waiting. Studio: 4 of 4 places used. Mac mini: Codex is not signed in",
    details: null,
  });
  expect(text("working", [])).toBeNull();
});
