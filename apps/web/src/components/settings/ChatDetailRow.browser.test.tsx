import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ChatDetailRow } from "./SettingsPanels";
import { SettingsScopeProvider } from "./SettingsScopeContext";

it("sets the chat detail and puts it back", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <ChatDetailRow />
    </SettingsScopeProvider>,
  );
  const level = screen.getByRole("combobox", { name: "Chat detail" });
  await expect.element(level).toHaveTextContent("Normal");
  await level.click();
  await page.getByRole("option", { name: "Brief" }).click();
  await expect.element(level).toHaveTextContent("Brief");
  expect(getClientSettings().chatDetail).toBe("brief");
  await screen.getByRole("button", { name: "Reset chat detail to default" }).click();
  await expect.element(level).toHaveTextContent("Normal");
  expect(getClientSettings().chatDetail).toBe("normal");
});
