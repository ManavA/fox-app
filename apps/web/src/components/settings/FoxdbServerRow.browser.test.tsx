import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { FoxdbServerRow } from "./FoxdbAgents";

it("says that agents do not have foxdb yet and adds it", async () => {
  await using screen = await render(
    <FoxdbServerRow add={async () => ({ added: true, name: "foxdb", enabled: true })} />,
  );
  await expect.element(screen.getByText(/^Not added yet\./)).toBeVisible();
  await screen.getByRole("button", { name: "Add foxdb to every agent" }).click();
  await expect
    .element(screen.getByText("Added. Agents get foxdb in their next session."))
    .toBeVisible();
});
