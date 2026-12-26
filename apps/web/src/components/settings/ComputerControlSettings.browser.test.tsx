import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComputerControlStatus } from "@t3tools/contracts/computerControl";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { ComputerControlAnswer, ComputerControlStatusSections } from "./ComputerControlSettings";

const ready: ComputerControlStatus = {
  availability: "ready",
  approved: true,
  platform: "darwin",
  permissions: [
    { id: "accessibility", granted: true },
    { id: "screen_recording", granted: false },
  ],
  controller: null,
};

const sections = (
  status: ComputerControlStatus,
  done: Array<string>,
  access: { readonly allowed: boolean } = { allowed: true },
) => (
  <ComputerControlStatusSections
    status={status}
    error={null}
    onRetry={() => {}}
    onApprove={access.allowed ? () => done.push("approve") : null}
    onStop={access.allowed ? () => done.push("stop") : null}
    onRequest={
      access.allowed
        ? async (permission) => {
            done.push(permission);
          }
        : null
    }
  />
);

it("shows each permission and opens the page of the missing one", async () => {
  const done: Array<string> = [];
  await using screen = await render(sections(ready, done));
  await expect.element(screen.getByText("Allowed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Not allowed yet", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Open Accessibility settings" }).elements()).toEqual(
    [],
  );
  await screen.getByRole("button", { name: "Open Screen Recording settings" }).click();
  expect(done).toEqual(["screen_recording"]);
});

it("uses the name that the running macOS gives the permission", async () => {
  const missing = { ...ready, permissions: [{ id: "accessibility", granted: false }] as const };
  for (const [systemVersion, title] of [
    ["26.4", "Accessibility"],
    ["27.0", "Device Control and Data Access"],
    ["27.2", "Device Control and Data Access"],
    ["27.3", "System & App Protection Override"],
    ["28.0", "System & App Protection Override"],
  ] as const) {
    await using screen = await render(sections({ ...missing, systemVersion }, []));
    await expect.element(screen.getByText(title, { exact: true })).toBeVisible();
  }
});

it("says which computer use Codex gets, on macOS only", async () => {
  await using mac = await render(sections(ready, []));
  await expect.element(mac.getByText("Codex uses Fox's computer control")).toBeVisible();
  await using linux = await render(sections({ ...ready, platform: "linux" }, []));
  expect(linux.container.textContent).not.toContain("Codex");
});

it("names the thread in control and stops it", async () => {
  const done: Array<string> = [];
  await using screen = await render(
    sections(
      { ...ready, controller: { threadId: ThreadId.make("thread-1"), title: "Fix the menu" } },
      done,
    ),
  );
  await expect.element(screen.getByText("Fix the menu")).toBeVisible();
  await screen.getByRole("button", { name: "Stop", exact: true }).click();
  expect(done).toEqual(["stop"]);
});

it("says why it is unavailable without the desktop app", async () => {
  await using screen = await render(
    sections({ ...ready, availability: "no-desktop-app", permissions: [] }, []),
  );
  await expect.element(screen.getByText("Not available on this environment")).toBeVisible();
  await expect.element(screen.getByText(/needs the desktop app running/)).toBeVisible();
});

it("says why the switch stays off without the desktop app", async () => {
  await using screen = await render(
    <ComputerControlAnswer asking={false} answer={{ ...ready, availability: "no-desktop-app" }} />,
  );
  await expect.element(screen.getByText(/needs the desktop app running/)).toBeVisible();
  await using on = await render(<ComputerControlAnswer asking={false} answer={ready} />);
  expect(on.container.textContent).toBe("");
});

it("does not let a read-only connection open system pages", async () => {
  await using screen = await render(sections(ready, [], { allowed: false }));
  await expect
    .element(screen.getByRole("button", { name: "Open Screen Recording settings" }))
    .toBeDisabled();
});

it("says that the setting alone is not enough and asks in the desktop app", async () => {
  const done: Array<string> = [];
  await using screen = await render(sections({ ...ready, approved: false }, done));
  await expect.element(screen.getByText("Needs your answer in the desktop app")).toBeVisible();
  await screen.getByRole("button", { name: "Ask in the desktop app" }).click();
  expect(done).toEqual(["approve"]);
  await using approved = await render(sections(ready, []));
  expect(approved.container.textContent).not.toContain("Needs your answer");
});
