import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { OpenMediaLink } from "./OpenMediaLink";

it("says why a video does not come through the relay", async () => {
  const answer = Promise.withResolvers<Response>();
  using _fetch = stubGlobal("fetch", () => answer.promise);
  const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
  onTestFinished(() => toast.mockRestore());
  await using screen = await render(
    <OpenMediaLink
      src="https://0a.fox-link.invalid/api/assets/token/clip.mp4"
      fileName="clip.mp4"
    />,
  );
  const button = screen.getByRole("button", { name: "Download video" });
  await button.click();
  await expect.element(button).toBeDisabled();
  answer.resolve(new Response(null, { status: 413 }));
  await expect.element(button).toBeEnabled();
  expect(toast.mock.calls).toMatchObject([
    [
      {
        title: "Could not download clip.mp4",
        description: "Files over 32 MB cannot go through the relay.",
      },
    ],
  ]);
});
