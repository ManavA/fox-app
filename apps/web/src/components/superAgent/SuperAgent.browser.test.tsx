import type { ComputerControlStatus } from "@t3tools/contracts/computerControl";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { SuperAgentControl } from "../../state/superAgent";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  SuperAgentBanner,
  SuperAgentMenuSwitch,
  SuperAgentPermissionsNotice,
  SuperAgentSettingsSection,
} from "./SuperAgent";

const control = (
  changes: Array<boolean>,
  other: Partial<SuperAgentControl> = {},
): SuperAgentControl => ({
  on: false,
  availability: "ready",
  asking: false,
  error: null,
  change: (on) => changes.push(on),
  ...other,
});

it("turns on with one switch and says where the question is", async () => {
  const changes: Array<boolean> = [];
  await using screen = await render(<SuperAgentSettingsSection mode={control(changes)} />);
  // Without the app's styles the switch has no size to click on.
  (screen.getByRole("switch", { name: "Super agent mode" }).element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  expect(changes).toEqual([true]);
  await screen.rerender(
    <SuperAgentSettingsSection mode={control(changes, { asking: true, change: null })} />,
  );
  await expect.element(screen.getByText(/^Answer the question that Fox shows/)).toBeVisible();
});

it("cannot be turned on from a browser or against the organization's rules", async () => {
  await using screen = await render(
    <SuperAgentSettingsSection mode={control([], { change: null })} />,
  );
  await expect.element(screen.getByRole("switch", { name: "Super agent mode" })).toBeDisabled();
  await expect.element(screen.getByText(/only in the Fox desktop app/)).toBeVisible();
  await screen.rerender(
    <SuperAgentSettingsSection mode={control([], { change: null, connected: false })} />,
  );
  expect(screen.container.textContent).not.toContain("only in the Fox desktop app");
  await screen.rerender(
    <SuperAgentSettingsSection mode={control([], { change: null, availability: "managed" })} />,
  );
  await expect.element(screen.getByText(/organization does not allow/)).toBeVisible();
});

it("shows a sign that turns it off with one click", async () => {
  const changes: Array<boolean> = [];
  await using screen = await render(
    <SuperAgentBanner mode={control(changes, { on: true })} label="Studio" />,
  );
  await expect.element(screen.getByRole("region", { name: "Super agent mode" })).toBeVisible();
  await expect.element(screen.getByText("Studio")).toBeVisible();
  await screen.getByRole("button", { name: "Turn off" }).click();
  expect(changes).toEqual([false]);
});

it("is in a chat's permissions menu", async () => {
  const changes: Array<boolean> = [];
  await using screen = await render(
    <Menu defaultOpen>
      <MenuTrigger>Permissions</MenuTrigger>
      <MenuPopup>
        <SuperAgentMenuSwitch mode={control(changes, { on: true })} />
      </MenuPopup>
    </Menu>,
  );
  await expect.element(screen.getByText(/choice above applies again/)).toBeVisible();
  await screen.getByRole("menuitemcheckbox").click();
  expect(changes).toEqual([false]);
});

it("offers the setup only while the system has not allowed everything", async () => {
  const opened: Array<string> = [];
  const status = (granted: boolean): ComputerControlStatus => ({
    availability: "ready",
    approved: false,
    platform: "darwin",
    permissions: [{ id: "accessibility", granted }],
    controller: null,
  });
  const notice = (granted: boolean) => (
    <SuperAgentPermissionsNotice status={status(granted)} onSetUp={() => opened.push("setup")} />
  );
  await using screen = await render(notice(false));
  await screen.getByRole("button", { name: "Set up" }).click();
  expect(opened).toEqual(["setup"]);
  await screen.rerender(notice(true));
  expect(screen.container.textContent).toBe("");
});
