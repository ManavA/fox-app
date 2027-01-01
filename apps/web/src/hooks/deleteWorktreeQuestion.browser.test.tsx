import "../index.css";
import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { requestConfirmDialog } from "../confirmDialog";
import { deleteWorktreeQuestion } from "./deleteWorktreeQuestion";

it("names what would be lost and starts on keeping the folder", async () => {
  await using _screen = await render(<ConfirmDialogHost />);
  const answer = requestConfirmDialog(
    deleteWorktreeQuestion({
      path: "~/worktrees/shop/checkout",
      loss: {
        uncommittedFiles: 4,
        hiddenEdits: 1,
        ignoredFiles: 2,
        ignoredNames: [".env", "notes/"],
        lostCommits: 0,
        submoduleWork: false,
        nestedRepositories: ["tools/helper/"],
        branch: "checkout",
        unpushedCommits: 2,
        seen: "a",
      },
      changed: false,
      resolve: mSource,
    }),
    { variant: "destructive", confirmLabel: "Delete the folder", cancelLabel: "Keep the folder" },
  );
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByText("Delete the folder copy too?")).toBeVisible();
  await expect.element(dialog.getByText(/4 uncommitted files/)).toBeVisible();
  await expect.element(dialog.getByText(/Ignored by Git: \.env, notes\//)).toBeVisible();
  await expect.element(dialog.getByText(/A repository of its own: tools\/helper\//)).toBeVisible();
  const keep = dialog.getByRole("button", { name: "Keep the folder" });
  await expect.element(keep).toHaveFocus();
  if (import.meta.env.VITE_QUESTION_PICTURE)
    await page.screenshot({ path: import.meta.env.VITE_QUESTION_PICTURE });
  await keep.click();
  expect(await answer).toBe(false);
});
