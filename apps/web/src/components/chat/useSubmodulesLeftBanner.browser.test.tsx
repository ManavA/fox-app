import { CommandId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useSubmodulesLeftBanner } from "./useSubmodulesLeftBanner";

function Notice({ command }: { command: string | null }) {
  const item = useSubmodulesLeftBanner({
    requestId: CommandId.make("rewind"),
    repositories: [],
    submodules: [{ path: "libs/core", command }],
  });
  return <ComposerBannerStack detached items={item ? [item] : []} />;
}

it("names submodules a rewind left alone and shows the command until dismissed", async () => {
  await using screen = await render(<Notice command="git restore core" />);
  await expect.element(screen.getByText("Submodules were not rewound")).toBeVisible();
  await expect.element(screen.getByText(/libs\/core/)).toBeVisible();
  await expect.element(screen.getByText(/git restore core/)).toBeVisible();
  await screen.getByRole("button", { name: /Dismiss/ }).click();
  await expect.element(screen.getByText("Submodules were not rewound")).not.toBeInTheDocument();
});

it("offers no command for a submodule without a safe snapshot", async () => {
  await using screen = await render(<Notice command={null} />);
  await expect.element(screen.getByText(/libs\/core/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Copy command" }))
    .not.toBeInTheDocument();
});
