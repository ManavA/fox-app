import { parseDiffFromFile } from "@pierre/diffs";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "../../hooks/useTheme";
import { StyledDiffCodeView } from "./StyledDiffCodeView";

it.each(["fox-red-green-safe", "fox-blue-yellow-safe"])(
  "shows plus and minus signs on changed lines in %s",
  async (theme) => {
    const previous = getThemeSnapshot();
    setAppearanceMode("dark");
    setTheme(theme);
    try {
      const fileDiff = parseDiffFromFile(
        { name: "example.txt", contents: "old\n" },
        { name: "example.txt", contents: "new\n" },
      );
      await using screen = await render(
        <StyledDiffCodeView
          className="h-64 w-96"
          items={[{ type: "diff", id: "example", fileDiff }]}
          options={{ theme: "pierre-dark", diffStyle: "unified" }}
        />,
        { router: false },
      );
      const sign = (type: string) => {
        const line = screen.container
          .querySelector("diffs-container")
          ?.shadowRoot?.querySelector(`[data-line][data-line-type="${type}"]`);
        return line && getComputedStyle(line, "::before").content;
      };
      await expect.poll(() => sign("change-addition"), { timeout: 10_000 }).toMatch(/^"\+"/);
      expect(sign("change-deletion")).toMatch(/^"−"/);
    } finally {
      setTheme(previous.theme);
      setAppearanceMode(previous.appearanceMode);
    }
  },
);
