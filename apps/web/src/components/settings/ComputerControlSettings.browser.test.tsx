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
  { allowed = true, own = false }: { allowed?: boolean; own?: boolean } = {},
) => (
  <ComputerControlStatusSections
    status={status}
    error={null}
    onRetry={() => {}}
    onApprove={allowed ? () => done.push("approve") : null}
    onStop={allowed ? () => done.push("stop") : null}
    codexUsesOwn={own}
    onCodexUsesOwn={allowed ? (next) => done.push(next ? "own" : "fox") : null}
    onSetUp={allowed ? () => done.push("set up") : null}
  />
);

const permissions = (accessibility: boolean, recording: boolean) =>
  [
    { id: "accessibility", granted: accessibility },
    { id: "screen_recording", granted: recording },
  ] as const;

it("shows what is allowed and leads to the guided setup on Linux", async () => {
  const done: Array<string> = [];
  const linux = { ...ready, platform: "linux" as const };
  await using screen = await render(sections(linux, done));
  await expect.element(screen.getByText("Not allowed yet")).toBeVisible();
  await screen.getByRole("button", { name: "Set up" }).click();
  expect(done).toEqual(["set up"]);
  await screen.rerender(sections({ ...linux, permissions: permissions(true, true) }, done));
  await expect.element(screen.getByText("All set. Fox can control this computer")).toBeVisible();
});

it("uses the names that the running macOS gives the permissions", async () => {
  const missing = { ...ready, permissions: permissions(false, false) };
  for (const [systemVersion, accessibility, recording] of [
    ["14.6", "Accessibility", "Screen Recording"],
    ["26.4", "Accessibility", "Screen & System Audio Recording"],
    ["27.2", "Device Control and Data Access", "Screen & System Audio Recording"],
    ["27.3", "System & App Protection Override", "Screen & System Audio Recording"],
  ] as const) {
    await using screen = await render(sections({ ...missing, systemVersion }, []));
    await expect.element(screen.getByText(accessibility, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(recording, { exact: true })).toBeVisible();
  }
});

it("says which computer use Codex gets, on macOS only", async () => {
  await using mac = await render(sections(ready, []));
  await expect.element(mac.getByText(/^Codex uses Fox's computer control/)).toBeVisible();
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
  expect(done.at(-1)).toBe("stop");
});

it("says why it is unavailable without the desktop app", async () => {
  await using screen = await render(
    sections({ ...ready, availability: "no-desktop-app", permissions: [] }, []),
  );
  await expect.element(screen.getByText("Not available on this environment")).toBeVisible();
  await expect.element(screen.getByText(/needs the desktop app running/)).toBeVisible();

  const { props } = sections({ ...ready, availability: "no-desktop-app", permissions: [] }, []);
  await screen.rerender(<ComputerControlStatusSections {...props} waits />);
  await expect.element(screen.getByText(/starts once no agent or terminal/)).toBeVisible();
  expect(screen.container.textContent).not.toContain("needs the desktop app running");
});

it("says why the switch stays off without the desktop app", async () => {
  await using screen = await render(
    <ComputerControlAnswer asking={false} answer={{ ...ready, availability: "no-desktop-app" }} />,
  );
  await expect.element(screen.getByText(/needs the desktop app running/)).toBeVisible();
  await using on = await render(<ComputerControlAnswer asking={false} answer={ready} />);
  expect(on.container.textContent).toBe("");
});

it("sends another device to the computer itself", async () => {
  await using screen = await render(sections(ready, [], { allowed: false }));
  await expect.element(screen.getByText(/^Set it up on the computer itself/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Set up" }).elements()).toEqual([]);
  await screen.rerender(
    sections({ ...ready, permissions: permissions(true, true) }, [], { allowed: false }),
  );
  await expect.element(screen.getByText("All set. Fox can control this Mac")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Set it up on the computer itself");
});

it("says that the setting alone is not enough, and takes the yes where the computer is", async () => {
  const here: Array<string> = [];
  await using local = await render(sections({ ...ready, approved: false }, here));
  await expect.element(local.getByText(/use your apps without asking for each step/)).toBeVisible();
  await local.getByRole("button", { name: "Turn on computer control" }).click();
  expect(here).toEqual(["approve"]);
  await local.unmount();

  const done: Array<string> = [];
  await using screen = await render(
    <ComputerControlStatusSections
      {...sections({ ...ready, approved: false }, done).props}
      onSetUp={null}
    />,
  );
  await expect.element(screen.getByText("Needs your answer in the desktop app")).toBeVisible();
  await screen.getByRole("button", { name: "Ask in the desktop app" }).click();
  expect(done).toEqual(["approve"]);
  await using approved = await render(sections(ready, []));
  expect(approved.container.textContent).not.toContain("Needs your answer");
});

it("lets Codex use its own control and says that Fox's Stop button does not reach it", async () => {
  const done: Array<string> = [];
  await using screen = await render(sections(ready, done));
  await screen.getByRole("combobox", { name: "Computer control for Codex" }).click();
  await screen.getByRole("option", { name: "Codex's own" }).click();
  expect(done).toContain("own");
  await screen.rerender(sections(ready, done, { own: true }));
  await expect.element(screen.getByText(/Stop button does not stop it/)).toBeVisible();
});

it("names the app that is being controlled", async () => {
  const controller = { threadId: ThreadId.make("one"), title: "Fix it", app: "RustDesk" };
  await using screen = await render(sections({ ...ready, controller }, []));
  await expect.element(screen.getByText("Fox is controlling RustDesk")).toBeVisible();
});

it("uses one Mac permission action and includes Full Disk Access from the card", async () => {
  const done: string[] = [];
  const card = {
    isReady: false,
    status: {
      permissions: [{ id: "full-disk-access" as const, granted: false, optional: false }],
      needsRestart: false,
    },
    action: { label: "Grant", run: () => done.push("card") },
  };
  const setup = sections(ready, done).props;
  await using screen = await render(<ComputerControlStatusSections {...setup} macCard={card} />);
  await expect.element(screen.getByText("Full Disk Access", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Set up" }).elements()).toEqual([]);
  await screen.getByRole("button", { name: "Grant", exact: true }).click();
  await screen.rerender(
    <ComputerControlStatusSections
      {...setup}
      status={{ ...ready, permissions: permissions(true, true) }}
      macCard={{
        ...card,
        isReady: true,
        status: {
          ...card.status,
          permissions: [{ ...card.status.permissions[0]!, granted: true }],
        },
      }}
    />,
  );
  await screen.getByRole("button", { name: "Check again" }).click();
  expect(done).toEqual(["card", "card"]);
});
