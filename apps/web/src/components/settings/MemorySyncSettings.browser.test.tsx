import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { MemorySyncSnapshot } from "@t3tools/contracts/pairing";
import { expect, it } from "vite-plus/test";

import "../../index.css";
import { render } from "../../../test/render";
import { MemorySyncRows, useRefreshAfterChange } from "./MemorySyncSettings";

const mini = EnvironmentId.make("mini");
const key = `k${"a".repeat(32)}`;
const notes = { projectId: ProjectId.make("notes"), title: "Notes", on: false, heldBack: 0 };
const none: MemorySyncSnapshot = {
  problem: null,
  projects: [notes],
  allProjects: false,
  computers: [{ environmentId: mini, syncing: false, lastSyncAt: null, problem: null, offers: [] }],
};
const rows = (snapshot: MemorySyncSnapshot, done: Array<unknown> = []) => (
  <MemorySyncRows
    snapshot={snapshot}
    computers={[{ environmentId: mini, label: "Mac mini" }]}
    failure={null}
    onSet={(...input) => done.push(input)}
    onConnect={(...input) => done.push(input)}
    onSync={(computer) => done.push(computer)}
  />
);

it("shares no project until the person turns it on", async () => {
  const done: Array<unknown> = [];
  await using screen = await render(rows(none, done));
  await expect.element(screen.getByText("No project is shared.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Sync now" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Choose projects" }).click();
  await expect
    .element(screen.getByRole("switch", { name: "Notes", exact: true }))
    .not.toBeChecked();
  await screen.getByRole("switch", { name: "Notes", exact: true }).click();
  await screen.getByRole("switch", { name: "Notes that belong to no project" }).click();
  expect(done).toEqual([
    ["notes", true],
    [null, true],
  ]);
});

it("says why nothing syncs, and connects a project that is offered", async () => {
  const done: Array<unknown> = [];
  await using screen = await render(
    rows(
      {
        ...none,
        projects: [{ ...notes, on: true }],
        computers: [
          {
            ...none.computers[0]!,
            problem: "off_there",
            offers: [{ key, label: "old-notes" }],
          },
        ],
      },
      done,
    ),
  );
  await expect.element(screen.getByText(/No project is turned on there yet/)).toBeVisible();
  await screen.getByRole("button", { name: "Sync now" }).click();
  await screen.getByRole("combobox", { name: "Connect old-notes to" }).click();
  await screen.getByRole("option", { name: "Notes" }).click();
  expect(done).toEqual([mini, [key, "notes"]]);
});

it("names an old fox-db plainly and offers no switch", async () => {
  await using screen = await render(rows({ ...none, problem: "old" }));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("fox-db on this computer cannot sync memory yet. It needs a newer version.");
  await expect.element(screen.getByRole("button", { name: "Choose projects" })).toBeDisabled();
});

it("says that there are no projects yet", async () => {
  await using screen = await render(rows({ ...none, projects: [] }));
  await screen.getByRole("button", { name: "Choose projects" }).click();
  await expect
    .element(screen.getByText("There are no projects on this computer yet."))
    .toBeVisible();
});

it("asks for the list again when a project is added", async () => {
  let asked = 0;
  const refresh = () => {
    asked += 1;
  };
  function Follows({ projects }: { readonly projects: string }) {
    useRefreshAfterChange(projects, refresh);
    return <p>{projects}</p>;
  }
  await using screen = await render(<Follows projects="notes" />);
  await screen.rerender(<Follows projects="notes" />);
  expect(asked).toBe(0);
  await screen.rerender(<Follows projects="notes app" />);
  await expect.element(screen.getByText("notes app")).toBeVisible();
  expect(asked).toBe(1);
});
