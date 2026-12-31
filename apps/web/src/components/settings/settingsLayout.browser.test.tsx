import "~/index.css";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const title =
  "Sync trail-map, field-notes, and NorthRidgeObservationArchive2026FinalRevisionWithElevationAndWaypoints";

it("keeps settings text inside its row and clear of its action at narrow and wide widths", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await using screen = await render(
    <main className="mx-auto max-w-3xl px-4">
      <SettingsSection title="Trail map">
        <SettingsRow
          title={title}
          description="Share changes from the north ridge and confirm which field notes are ready."
          control={<Button variant="outline">Review settings for this project</Button>}
        />
      </SettingsSection>
    </main>,
  );

  const offendingWidths: number[] = [];
  for (const width of [390, 778, 1280, 1800]) {
    await page.viewport(width, 900);
    const heading = screen.getByRole("heading", { name: title }).element();
    const action = screen
      .getByRole("button", { name: "Review settings for this project" })
      .element();
    const row = heading.closest('[data-slot="settings-row"]')!.getBoundingClientRect();
    const button = action.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(heading);
    const cutOrOverlapping = [...text.getClientRects()].some(
      (line) =>
        line.left < row.left - 1 ||
        line.right > row.right + 1 ||
        (line.left < button.right &&
          line.right > button.left &&
          line.top < button.bottom &&
          line.bottom > button.top),
    );
    if (cutOrOverlapping) offendingWidths.push(width);
  }
  expect(offendingWidths).toEqual([]);
});
