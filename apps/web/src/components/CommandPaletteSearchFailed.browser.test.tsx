import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { SearchFailedOn } from "./CommandPaletteSearchFailed";

it("names the one computer whose chats are missing, or counts them", async () => {
  await using screen = await render(<SearchFailedOn computers={["Mac mini"]} />);
  const notice = screen.getByRole("status");
  await expect.element(notice).toHaveTextContent("Could not search chats on Mac mini");
  await screen.rerender(<SearchFailedOn computers={["Mac mini", "Desk"]} />);
  await expect.element(notice).toHaveTextContent("Could not search chats on 2 computers");
  await screen.rerender(<SearchFailedOn computers={[]} />);
  await expect.element(notice).not.toBeInTheDocument();
});
