import "../../index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Swarm } from "@t3tools/contracts/swarm";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { SwarmPlacesSection } from "./SwarmPlaces";

const mini = EnvironmentId.make("mini");
const leadThreadId = ThreadId.make("lead");
const createdAt = "2026-01-01T00:00:00.000Z";
const group: Swarm = {
  swarmId: "group",
  title: "Tests",
  leadThreadId,
  environmentId: EnvironmentId.make("here"),
  createdAt,
  stoppedAt: null,
  counts: { queued: 1, working: 0, blocked: 0, done: 0, failed: 0, stopped: 0 },
  waitingFor: "machine",
  runOn: mini,
  workers: [
    {
      workerId: "a",
      title: "Run the tests",
      state: "queued",
      reason: null,
      depth: 1,
      parentThreadId: leadThreadId,
      environmentId: EnvironmentId.make("any"),
      machine: null,
      places: [{ environmentId: mini, label: "Mac mini", state: "unreachable" }],
      pendingRequest: null,
      threadId: null,
      taskId: null,
      provider: null,
      model: null,
      branch: null,
      lastLine: null,
      changedFiles: null,
      createdAt,
      startedAt: null,
      endedAt: null,
    },
  ],
};

it("says that the chosen computer is off, and lets the person choose another", async () => {
  const chosen: Array<string> = [];
  await using screen = await render(
    <SwarmPlacesSection
      group={group}
      computers={[{ environmentId: mini, label: "Mac mini" }]}
      disabled={false}
      onChange={(runOn) => chosen.push(runOn)}
    />,
  );
  await expect.element(screen.getByText("Waiting. Mac mini: off or not reachable")).toBeVisible();
  await screen.getByRole("combobox", { name: "Run workers on" }).click();
  await screen.getByRole("option", { name: "This computer" }).click();
  expect(chosen).toEqual(["local"]);
});
