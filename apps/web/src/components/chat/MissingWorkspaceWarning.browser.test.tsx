import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { MissingWorkspaceWarning } from "./ThreadWorkspaceDialog";

it.each([
  ["/Volumes/My Disk/code/app", /on the drive “My Disk”/],
  ["/Users/me/code/app", /If this folder is on an external drive/],
])("says to connect the drive for %s", async (path, text) => {
  await using screen = await render(
    <MissingWorkspaceWarning
      thread={scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"))}
      path={path}
      changeProject
      canMove
      canLeaveProject
      checking={false}
      onCheck={() => {}}
    />,
  );
  await expect.element(screen.getByText(path)).toBeVisible();
  await expect.element(screen.getByText(text)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Check again" })).toBeVisible();
});
