import "../../index.css";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HomeKind, HomeStatus } from "@t3tools/contracts/home";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { AddToProjectView } from "./AddToProject";
import { ChatChangesNotes } from "./ChatChangesNotes";
import { useHomeKind } from "./resultHome";

const ready: HomeStatus = {
  state: "ready",
  files: 3,
  lines: 12,
  clashes: [],
  leftOut: [],
  commitBlock: null,
  added: null,
  target: null,
  copyExists: true,
};
const added = { id: "one", kind: "changes", files: 3, at: "2026-01-01T00:00:00.000Z" } as const;
const view = (status: HomeStatus, more: object = {}, kind: HomeKind = "changes") => {
  useHomeKind.getState().setKind(kind);
  const calls = { onAdd: vi.fn(), onUndo: vi.fn(), onFit: vi.fn(), onRemoveCopy: vi.fn() };
  return {
    calls,
    element: <AddToProjectView status={status} busy={false} canAdd canFit {...calls} {...more} />,
  };
};

it("adds as changes, and keeps the choice of one commit", async () => {
  const { calls, element } = view(ready);
  await using screen = await render(element);
  await screen.getByRole("button", { name: "Add to project" }).click();
  expect(calls.onAdd).toHaveBeenLastCalledWith("changes");
  await screen.getByRole("button", { name: "How to add it" }).click();
  await page.getByRole("menuitemradio", { name: "As one commit" }).click();
  await screen.getByRole("button", { name: "Add to project" }).click();
  expect(calls.onAdd).toHaveBeenLastCalledWith("commit");
});

it("falls back to changes and says why where no commit can be made", async () => {
  const { calls, element } = view({ ...ready, commitBlock: "unfinished" }, {}, "commit");
  await using screen = await render(element);
  await screen.getByRole("button", { name: "Add to project" }).click();
  expect(calls.onAdd).toHaveBeenLastCalledWith("changes");
  await screen.getByRole("button", { name: "How to add it" }).click();
  await expect.element(page.getByText("A merge is not finished")).toBeVisible();
});

it("names the files that do not fit and lets the agent fit them", async () => {
  const { calls, element } = view({
    ...ready,
    state: "clash",
    clashes: [{ path: "src/route.ts", reason: "lines" }],
  });
  await using screen = await render(element);
  await expect.element(screen.getByText("src/route.ts")).toBeVisible();
  await expect.element(screen.getByText("Both changed the same lines")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Add to project" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Let the agent fit it" }).click();
  expect(calls.onFit).toHaveBeenCalledOnce();
});

it("offers undo and removing the copy once the result is added", async () => {
  const { calls, element } = view({ ...ready, state: "added", added });
  await using screen = await render(element);
  await expect.element(screen.getByText("Added", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Undo" }).click();
  expect(calls.onUndo).toHaveBeenCalledWith("one");
  await screen.getByRole("button", { name: "Remove the copy" }).click();
  expect(calls.onRemoveCopy).toHaveBeenCalledOnce();
});

it("still offers undo once the copy is gone", async () => {
  const { calls, element } = view({ ...ready, state: "added", added, copyExists: false });
  await using screen = await render(element);
  await expect
    .element(screen.getByRole("button", { name: "Remove the copy" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Undo" }).click();
  expect(calls.onUndo).toHaveBeenCalledWith("one");
});

it("asks before a copy goes away with files that Git ignores", async () => {
  const ignored = { files: [".secret"], count: 3, revision: "shown" };
  const { calls, element } = view({ ...ready, state: "added", added, ignored });
  await using screen = await render(
    <>
      {element}
      <ConfirmDialogHost />
    </>,
  );
  await screen.getByRole("button", { name: "Remove the copy" }).click();
  await expect.element(page.getByText(/\.secret/)).toBeVisible();
  await expect.element(page.getByText(/2 more/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(calls.onRemoveCopy).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Remove the copy" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => calls.onRemoveCopy.mock.calls.length).toBe(1);
  expect(calls.onRemoveCopy).toHaveBeenCalledWith("shown");
});

it("waits while the agent works and stays away without a copy", async () => {
  const { element } = view({ ...ready, state: "working" });
  await using screen = await render(element);
  await expect.element(screen.getByRole("button", { name: "Add to project" })).toBeDisabled();
  await screen.rerender(view({ ...ready, state: "none", copyExists: false }).element);
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});

it("names the chats that changed the same file", async () => {
  await using screen = await render(
    <ChatChangesNotes
      changes={{
        files: [
          {
            path: "a.ts",
            additions: 1,
            deletions: 0,
            sharedWith: [{ threadId: ThreadId.make("b"), title: "Fix the footer" }],
          },
          { path: "b.ts", additions: 1, deletions: 0, sharedWith: [] },
        ],
        patch: "",
        truncated: false,
        known: true,
      }}
    />,
  );
  await expect.element(screen.getByText("a.ts was also changed by Fix the footer")).toBeVisible();
  await expect.element(screen.getByText(/b\.ts/)).not.toBeInTheDocument();
});
