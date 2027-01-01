import "~/index.css";

import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FoxError, type FoxReadInput } from "@t3tools/contracts/fox";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { FoxProjectPanel } from "./FoxProjectPanel";

const read = vi.hoisted(() => vi.fn());
vi.mock("../../state/fox", () => ({ foxRead: read }));

const project = {
  environmentId: EnvironmentId.make("remote"),
  projectId: ProjectId.make("demo"),
};

it("searches memories and reads the board on the checkout's environment", async () => {
  read.mockReset().mockImplementation(({ input }: { input: FoxReadInput }) => {
    const title =
      input.view === "board"
        ? "Release handoff"
        : input.query === "build"
          ? "Build notes"
          : "Notes";
    return Atom.make(
      AsyncResult.success({
        entries: [
          {
            handle: "h:1a",
            kind: input.view === "board" ? "report" : "finding",
            at: null,
            author: null,
            title,
            body: null,
            topic: null,
            claimedBy: null,
            parent: null,
          },
        ],
        nextCursor: null,
      }),
    );
  });
  await using screen = await render(<FoxProjectPanel project={project} workspaceRoot="/demo" />);
  await screen.getByRole("button", { name: "Memory and handoffs" }).click();
  await expect.element(page.getByText("Notes", { exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search memories" }).fill("build");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect.element(page.getByText("Build notes")).toBeVisible();
  await page.getByRole("button", { name: "Handoff board" }).click();
  await expect.element(page.getByText("Release handoff")).toBeVisible();
  expect(read).toHaveBeenCalledWith({
    environmentId: project.environmentId,
    input: { projectId: project.projectId, view: "board" },
  });
});

it("keeps the panel usable on a host without Fox", async () => {
  let available = false;
  const memories = Atom.make(() =>
    available
      ? AsyncResult.success({ entries: [], nextCursor: null })
      : AsyncResult.fail(new FoxError({ reason: "missing" })),
  );
  read.mockReset().mockReturnValue(memories);
  await using screen = await render(<FoxProjectPanel project={project} workspaceRoot="/demo" />);
  await screen.getByRole("button", { name: "Memory and handoffs" }).click();
  await expect.element(page.getByText("FoxDB is not installed on this computer.")).toBeVisible();
  available = true;
  await page.getByRole("button", { name: "Check again" }).click();
  await expect.element(page.getByText("No memories.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("opens a handoff directly from a stable project link", async () => {
  read
    .mockReset()
    .mockImplementation(() => Atom.make(AsyncResult.success({ entries: [], nextCursor: null })));
  await using _screen = await render(<FoxProjectPanel project={project} workspaceRoot="/demo" />, {
    router: "/#fox/remote/demo/board/h:1a",
  });
  await expect.element(page.getByRole("dialog")).toBeVisible();
  expect(read).toHaveBeenCalledWith({
    environmentId: project.environmentId,
    input: { projectId: project.projectId, view: "board", reference: "h:1a" },
  });
  await page.getByRole("button", { name: "Back to feed" }).click();
  await expect.element(page.getByText("No handoffs.", { exact: true })).toBeVisible();
  expect(read).toHaveBeenLastCalledWith({
    environmentId: project.environmentId,
    input: { projectId: project.projectId, view: "board" },
  });
});

it("refreshes open memories when the window regains focus", async () => {
  let title = "First note";
  const memories = Atom.make(() =>
    AsyncResult.success({
      entries: [
        {
          handle: "g:1",
          kind: "fact",
          at: null,
          author: null,
          title,
          body: null,
          topic: null,
          claimedBy: null,
          parent: null,
        },
      ],
      nextCursor: null,
    }),
  );
  read.mockReset().mockReturnValue(memories);
  await using screen = await render(<FoxProjectPanel project={project} workspaceRoot="/demo" />);
  await screen.getByRole("button", { name: "Memory and handoffs" }).click();
  await expect.element(page.getByText("First note")).toBeVisible();
  title = "New note";
  window.dispatchEvent(new Event("focus"));
  await expect.element(page.getByText("New note")).toBeVisible();
});
