import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { CopyFilesQuestion } from "./WorktreeCopyFiles";

const snapshot = {
  copyOffer: [
    { path: ".env", bytes: 4 },
    { path: "config/local.json", bytes: 20 },
  ],
  leftOutFiles: [
    { path: "models/", bytes: 1_200_000_000 },
    { path: "links/deps", bytes: null },
  ],
};

const show = async () => {
  const answers: unknown[] = [];
  const screen = await render(
    <CopyFilesQuestion
      snapshot={snapshot}
      onAnswer={async (answer) => {
        answers.push(answer);
        return true;
      }}
    />,
  );
  return { screen, answers };
};

it("copies the checked files and asks for a large folder on its own", async () => {
  const { screen: shown, answers } = await show();
  await using screen = shown;
  await screen.getByRole("checkbox", { name: "config/local.json" }).click();
  await screen.getByRole("button", { name: "Copy", exact: true }).click();
  await expect
    .element(screen.getByText("Copy these files into new copies"))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Copy models/ into this copy" }).click();
  await expect.element(screen.getByText("models/")).not.toBeInTheDocument();
  expect(answers).toEqual([
    { files: [".env"], folders: [] },
    { files: [], folders: ["models/"] },
  ]);
});

it("ends the question with not now", async () => {
  const { screen: shown, answers } = await show();
  await using screen = shown;
  await screen.getByRole("button", { name: "Not now" }).click();
  await expect
    .element(screen.getByText("Copy these files into new copies"))
    .not.toBeInTheDocument();
  expect(answers).toEqual([{ files: [], folders: [] }]);
});
