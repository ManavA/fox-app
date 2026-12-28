import "../../index.css";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { confirmTerminalPaste } from "./confirmTerminalPaste";

it("shows what a risky paste holds, and asks nothing when the setting is off", async () => {
  using _settings = { [Symbol.dispose]: __resetClientSettingsPersistenceForTests };
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  await using _screen = await render(<ConfirmDialogHost />);

  const pasted = confirmTerminalPaste("ls\n\u001b[2Jrm x", window);
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().textContent).toContain("ls\n\u241b[2Jrm x");
  await page.getByRole("button", { name: "Paste" }).click();
  expect(await pasted).toBe(true);

  const cancelled = confirmTerminalPaste("a\nb", window);
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(await cancelled).toBe(false);

  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalPaste: false });
  expect(await confirmTerminalPaste("a\nb", window)).toBe(true);
});
