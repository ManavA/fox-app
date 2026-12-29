import "../../index.css";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Swarm } from "@t3tools/contracts/swarm";
import * as DateTime from "effect/DateTime";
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
      openChat={() => null}
      disabled={false}
      onChange={(runOn) => chosen.push(runOn)}
    />,
  );
  await expect.element(screen.getByText("Waiting. Mac mini: off or not reachable")).toBeVisible();
  await screen.getByRole("combobox", { name: "Run workers on" }).click();
  await screen.getByRole("option", { name: "This computer" }).click();
  expect(chosen).toEqual(["local"]);
});

it("shows what a worker on another computer waits for, and where it runs", async () => {
  const opened: Array<string> = [];
  const [worker] = group.workers;
  await using screen = await render(
    <SwarmPlacesSection
      group={{
        ...group,
        workers: [
          {
            ...worker!,
            state: "blocked",
            environmentId: mini,
            threadId: ThreadId.make("worker"),
            model: "gpt-6.1-sol",
            wantedModel: "gpt-6.2-sol",
            hooksNotRun: ["pre-commit", "commit-msg"],
            notSigned: true,
            places: [
              { environmentId: mini, label: "Mac mini", state: "chosen", used: 1, limit: 4 },
              { environmentId: group.environmentId, label: "Studio", state: "passed" },
            ],
            pendingRequest: {
              id: RuntimeRequestId.make("request"),
              kind: "command",
              createdAt: DateTime.makeUnsafe(createdAt),
              summary: "git commit",
            },
          },
        ],
      }}
      computers={[{ environmentId: mini, label: "Mac mini" }]}
      openChat={({ threadId }) => (
        <button type="button" onClick={() => opened.push(threadId)}>
          Open chat
        </button>
      )}
      disabled={false}
      onChange={() => {}}
    />,
  );
  await expect.element(screen.getByText("Needs you: git commit")).toBeVisible();
  await expect
    .element(screen.getByText("Uses gpt-6.1-sol. gpt-6.2-sol was not ready there."))
    .toBeVisible();
  await expect
    .element(screen.getByText("Fox did not run the commit hooks: pre-commit, commit-msg"))
    .toBeVisible();
  await expect.element(screen.getByText("Fox did not sign the commits")).toBeVisible();
  await expect.element(screen.getByText(/1 of 4 places used/)).not.toBeVisible();
  await screen.getByText("Mac mini", { exact: true }).last().click();
  await expect.element(screen.getByText(/1 of 4 places used/)).toBeVisible();
  await screen.getByRole("button", { name: "Open chat" }).click();
  expect(opened).toEqual(["worker"]);
});
