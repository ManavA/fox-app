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
  {
    allowed = true,
    guided = false,
    own = false,
  }: { allowed?: boolean; guided?: boolean; own?: boolean } = {},
) => (
  <ComputerControlStatusSections
    status={status}
    error={null}
    onRetry={() => {}}
    onApprove={allowed ? () => done.push("approve") : null}
    onStop={allowed ? () => done.push("stop") : null}
    codexUsesOwn={own}
    onCodexUsesOwn={allowed ? (next) => done.push(next ? "own" : "fox") : null}
    guided={guided}
    onGuide={() => done.push("guide")}
    onProgress={(open) => done.push(open ? "open" : "closed")}
    onHelp={
      allowed
        ? async (permission, help) => {
            done.push(`${help} ${permission}`);
            return null;
          }
        : null
    }
  />
);

const permissions = (accessibility: boolean, recording: boolean) =>
  [
    { id: "accessibility", granted: accessibility },
    { id: "screen_recording", granted: recording },
  ] as const;

it("asks for one missing permission after the other once the user starts the setup", async () => {
  const done: Array<string> = [];
  const at = (accessibility: boolean, recording: boolean, guided = true) =>
    sections({ ...ready, permissions: permissions(accessibility, recording) }, done, { guided });
  await using screen = await render(at(false, false, false));
  await expect.element(screen.getByText(/^Step 1 of 2: /)).toBeVisible();
  expect(done).toEqual(["closed"]);
  await screen.getByRole("button", { name: "Set up" }).click();
  expect(done.at(-1)).toBe("guide");

  done.length = 0;
  await screen.rerender(at(false, false));
  await expect.poll(() => done).toEqual(["closed", "ask accessibility", "open"]);
  await screen.rerender(at(false, false));
  await screen.rerender(at(true, false));
  await expect.poll(() => done.at(-1)).toBe("ask screen_recording");
  expect(done.filter((call) => call.startsWith("ask"))).toHaveLength(2);

  await screen.rerender(at(true, true));
  await expect.element(screen.getByText("All set. Fox can control this Mac")).toBeVisible();
  expect(done.at(-1)).toBe("closed");
  expect(screen.getByRole("button", { name: "Open System Settings" }).elements()).toEqual([]);
});

it("offers the other ways when macOS does not ask or Fox is not in the list", async () => {
  const done: Array<string> = [];
  await using screen = await render(sections(ready, done, { guided: true }));
  for (const [name, help] of [
    ["Open System Settings", "settings"],
    ["Show Fox in Finder", "finder"],
    ["Restart Fox", "restart"],
  ] as const) {
    await screen.getByRole("button", { name }).click();
    expect(done.at(-1)).toBe(`${help} screen_recording`);
  }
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
    await expect.element(screen.getByText(`Step 1 of 2: ${accessibility}`)).toBeVisible();
    await expect.element(screen.getByText(`Step 2 of 2: ${recording}`)).toBeVisible();
  }
});

it("leads through the Linux steps with the desktop's own questions", async () => {
  const done: Array<string> = [];
  const linux: ComputerControlStatus = {
    ...ready,
    platform: "linux",
    permissions: [...permissions(true, true), { id: "input", granted: false }],
  };
  await using screen = await render(sections(linux, done, { guided: true }));
  await expect.element(screen.getByText(/^Step 3 of 3: /)).toBeVisible();
  await expect.poll(() => done).toContain("ask input");
  await screen.getByRole("button", { name: "Ask for permission" }).click();
  expect(done.filter((call) => call === "ask input")).toHaveLength(2);
  expect(screen.container.textContent).not.toMatch(/Finder|Restart Fox/);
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
  await expect.element(screen.getByRole("button", { name: "Set up" })).toBeDisabled();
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
