import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import {
  FoxdbInstallText,
  FoxdbMissingFolder,
  FoxdbStoreLine,
  FoxdbUpdateCard,
} from "./FoxdbInstallation";

it("says that the store is separate and updates the older foxdb with one button", async () => {
  await using screen = await render(
    <FoxdbUpdateCard
      selection={{ source: "bundled", store: "separate", version: "0.4.0", outdated: "0.3.0" }}
      canUpdate
      onUpdate={async () => ({ backup: "/home/me/.foxdb/backup/now" })}
    />,
  );

  await expect.element(screen.getByText(/separate store\. Your other tools/)).toBeVisible();
  await screen.getByRole("button", { name: "Update foxdb for your other tools" }).click();
  await expect.element(screen.getByText(/\/home\/me\/\.foxdb\/backup\/now/)).toBeVisible();
});

it("offers another build of the installed version, and says that the store may change", async () => {
  await using screen = await render(
    <FoxdbUpdateCard
      selection={{
        source: "installed",
        store: "shared",
        version: "0.4.0",
        outdated: null,
        otherBuild: true,
      }}
      canUpdate
      onUpdate={async () => ({ backup: "/home/me/.foxdb/backup/now" })}
    />,
  );

  await expect.element(screen.getByText(/another build of foxdb 0\.4\.0/)).toBeVisible();
  await expect.element(screen.getByText(/cannot be undone/)).toBeVisible();
  await screen.getByRole("button", { name: "Use the build from Fox" }).click();
  await expect.element(screen.getByText(/\/home\/me\/\.foxdb\/backup\/now/)).toBeVisible();
});

it("installs with one button, and shows the command only where it may not run one", async () => {
  const repair = vi.fn();
  await using bundled = await render(
    <FoxdbInstallText bundled onInstall={null} onCheck={() => {}} onRepair={repair} />,
  );
  await expect
    .element(bundled.getByText(/could not start the FoxDB that comes with it/))
    .toBeVisible();
  await bundled.getByRole("button", { name: "Repair" }).click();
  expect(repair).toHaveBeenCalledOnce();
  await expect.element(bundled.getByText(/curl/)).not.toBeInTheDocument();
  await using remote = await render(
    <FoxdbInstallText bundled={false} onInstall={null} onCheck={() => {}} />,
  );
  await expect.element(remote.getByText(/curl/)).toBeVisible();
  const onInstall = vi.fn();
  const onCheck = vi.fn();
  await using here = await render(
    <FoxdbInstallText bundled={false} onInstall={onInstall} onCheck={onCheck} />,
  );
  await here.getByRole("button", { name: "Install FoxDB" }).click();
  await here.getByRole("button", { name: "Check again" }).click();
  expect([onInstall, onCheck].map((call) => call.mock.calls.length)).toEqual([1, 1]);
});

it("names the drive that turned foxdb off, and looks for it again", async () => {
  const onCheck = vi.fn();
  await using screen = await render(
    <FoxdbMissingFolder
      missing={{ folder: "/Volumes/My Disk/foxdb", drive: "My Disk" }}
      onCheck={onCheck}
    />,
  );
  await expect.element(screen.getByText(/drive “My Disk” is not connected/)).toBeVisible();
  await expect.element(screen.getByText("/Volumes/My Disk/foxdb")).toBeVisible();
  await screen.getByRole("button", { name: "Check again" }).click();
  expect(onCheck).toHaveBeenCalledTimes(1);
  // Nobody has to press the button.
  await expect.poll(() => onCheck.mock.calls.length, { timeout: 8_000 }).toBeGreaterThan(1);
});

it("offers the fox command for a terminal only where it is asked to", async () => {
  const selection = {
    source: "bundled",
    store: "separate",
    version: "0.4.0",
    outdated: null,
  } as const;
  const onUpdate = async () => ({ backup: "/home/me/.foxdb/backup/now" });
  await using quiet = await render(
    <FoxdbUpdateCard selection={selection} canUpdate onUpdate={onUpdate} />,
  );
  await expect.element(quiet.getByRole("button")).not.toBeInTheDocument();
  await using screen = await render(
    <FoxdbUpdateCard selection={selection} canUpdate offerTerminal onUpdate={onUpdate} />,
  );
  await expect.element(screen.getByText(/needs no install/)).toBeVisible();
  await screen.getByRole("button", { name: "Install the fox command" }).click();
  await expect.element(screen.getByText(/^Installed\./)).toBeVisible();
});

it.each([
  ["separate", "Fox keeps its own memory"],
  ["shared", "Shared with the FoxDB on this computer"],
] as const)("names the %s store and shows its path", async (store, message) => {
  await using screen = await render(<FoxdbStoreLine store={store} path="/data/memory" />);
  await screen.getByText(message).hover();
  await expect.element(screen.getByText("/data/memory")).toBeVisible();
});
