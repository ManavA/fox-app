import * as Cause from "effect/Cause";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { DiffFileStatus } from "./DiffFileStatus";

it("says why a diff did not load, when there is a reason", async () => {
  await using screen = await render(
    <DiffFileStatus error cause={Cause.fail(new Error("The file is gone."))} retry={() => {}} />,
  );
  await expect
    .element(
      screen.getByRole("button", {
        name: "Could not load this diff: The file is gone. Click to retry.",
      }),
    )
    .toBeVisible();
  await screen.rerender(<DiffFileStatus error retry={() => {}} />);
  await expect
    .element(screen.getByRole("button", { name: "Could not load this diff. Click to retry." }))
    .toBeVisible();
});
