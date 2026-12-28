import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { AgentInlineMarkdown } from "./AgentInlineMarkdown";

it("draws compact agent text without introducing nested controls", async () => {
  await using screen = await render(
    <button type="button">
      <AgentInlineMarkdown
        text={"# **Ready**\n\nUse `file.ts` or [the guide](https://example.org)."}
      />
    </button>,
  );
  expect(screen.container.querySelector("strong")?.textContent).toBe("Ready");
  expect(screen.container.querySelector("code")?.textContent).toBe("file.ts");
  expect(screen.container.querySelector("a")).toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Ready Use file.ts or the guide." }))
    .toBeVisible();
});
