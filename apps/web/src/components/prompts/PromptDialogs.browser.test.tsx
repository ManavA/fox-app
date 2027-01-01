import type { SavedPrompt } from "@t3tools/contracts/savedPrompts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";
import { Dialog, DialogPopup } from "../ui/dialog";
import { FillBlanks, PromptForm } from "./PromptDialogs";

const inDialog = (children: React.ReactNode) => (
  <Dialog open>
    <DialogPopup>{children}</DialogPopup>
  </Dialog>
);

it("saves a message under a name and asks before it replaces one", async () => {
  const onSave = vi
    .fn<
      (
        prompt: SavedPrompt,
        replaces: string | null,
      ) => Promise<{ readonly existing: string } | null>
    >()
    .mockResolvedValueOnce({ existing: "Old text" })
    .mockResolvedValueOnce(null);
  await using _screen = await render(
    inDialog(
      <PromptForm
        editing={null}
        text={"Review {file}\n"}
        projectTitle="Shop"
        onSave={onSave}
        onCancel={() => {}}
      />,
    ),
  );
  await expect.element(page.getByText("Asks for file")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByLabelText("Name").fill("Review a file");
  await page.getByText("In the project's files, to share with Git").click();
  await page.getByRole("button", { name: "Save" }).click();
  const saved = { name: "review-a-file", text: "Review {file}", place: "shared" };
  expect(onSave).toHaveBeenLastCalledWith(saved, null);
  await expect.element(page.getByText("Old text")).toBeVisible();
  await page.getByRole("button", { name: "Replace" }).click();
  expect(onSave).toHaveBeenLastCalledWith(saved, "Old text");
});

it("asks for the blanks with the keyboard alone", async () => {
  const onFilled = vi.fn();
  await using _screen = await render(
    inDialog(
      <FillBlanks
        prompt={{ name: "move", place: "all", text: "Move {from} to {to}" }}
        onFilled={onFilled}
        onCancel={() => {}}
      />,
    ),
  );
  await expect.element(page.getByText("All projects")).toBeVisible();
  await expect.element(page.getByLabelText("from")).toHaveFocus();
  await userEvent.keyboard("a.ts{Tab}b.ts{Enter}");
  expect(onFilled).toHaveBeenCalledWith("Move a.ts to b.ts");
});
