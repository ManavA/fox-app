import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { CommandBlock } from "./CommandBlock";

describe("CommandBlock", () => {
  it("names the button Copied while the checkmark shows", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await using screen = await render(
      <CommandBlock command="curl -fsSL https://t3.codes/install.sh | sh" />,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Copy command" }));
    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith("curl -fsSL https://t3.codes/install.sh | sh");
    writeText.mockRestore();
  });
});

it("gives the flag, path, expansion and pipe distinct colors", async () => {
  await using screen = await render(
    <CommandBlock command={'tool --flag ./src/test.ts "$HOME" | cat'} />,
  );
  const tokens = ["--flag", "./src/test.ts", "$HOME", "|"];
  await vi.waitFor(() => {
    const colors = tokens.map(
      (text) => getComputedStyle(screen.getByText(text, { exact: true }).element()).color,
    );
    expect(new Set(colors).size).toBe(tokens.length);
  });
});
