import type {
  ComputerControlStatus,
  DesktopComputerSetup,
} from "@t3tools/contracts/computerControl";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { ComputerSetup, type ComputerSetupProps } from "./ComputerSetup";

interface Mac {
  platform: string;
  systemVersion: string;
  approved: boolean;
  accessibility: boolean;
  recording: boolean;
  input?: boolean;
  computer: DesktopComputerSetup;
}

/** A computer whose answers the test changes while the setup is open. */
async function setup(
  change: Partial<Omit<Mac, "computer">> & { computer?: Partial<DesktopComputerSetup> } = {},
  props: Partial<ComputerSetupProps> = {},
  answers: Partial<ComputerSetupProps["actions"]> = {},
) {
  const done: Array<string> = [];
  let mac: Mac = {
    platform: "darwin",
    systemVersion: "26.4",
    approved: true,
    accessibility: false,
    recording: false,
    ...change,
    computer: {
      location: "applications",
      otherCopies: [],
      replaces: null,
      managed: false,
      microphone: "not-determined",
      ...change.computer,
    },
  };
  let update = (_: Mac) => {};
  function Fake() {
    const [now, setNow] = useState(mac);
    update = setNow;
    const status: ComputerControlStatus = {
      availability: "ready",
      approved: now.approved,
      platform: now.platform,
      systemVersion: now.systemVersion,
      permissions: [
        { id: "accessibility", granted: now.accessibility },
        { id: "screen_recording", granted: now.recording },
        ...(now.input === undefined ? [] : [{ id: "input" as const, granted: now.input }]),
      ],
      controller: null,
    };
    return (
      <ComputerSetup
        status={status}
        computer={now.computer}
        dictation={false}
        runningChats={0}
        onStep={(step, asked) => done.push(`step ${step}${asked ? " asked" : ""}`)}
        onTryPrompt={(prompt) => done.push(`try ${prompt}`)}
        onClose={() => done.push("close")}
        {...props}
        actions={{
          approve: async () => {
            done.push("approve");
            return null;
          },
          help: async (permission, help) => {
            done.push(`${help} ${permission}`);
            return null;
          },
          run: async (action) => {
            done.push(action);
            return true;
          },
          tryNotifications: async () => {
            done.push("notify");
            return true;
          },
          turnOnNotifications: async () => void done.push("notifications on"),
          test: async () => "Fox test 4821",
          ...answers,
        }}
      />
    );
  }
  const screen = await render(<Fake />);
  return {
    screen,
    done,
    /** What the person does in System Settings. */
    become: (next: Partial<Mac>) =>
      act(() => {
        mac = { ...mac, ...next };
        update(mac);
      }),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

it("leads from the first question to a visible test, one step at a time", async () => {
  await using fake = await setup({ approved: false });
  const { screen, done, become } = fake;
  const heading = (name: string | RegExp) =>
    expect.element(screen.getByRole("heading", { level: 2, name })).toBeVisible();

  await heading("Let agents control this Mac");
  await screen.getByRole("button", { name: "Turn on" }).click();
  await become({ approved: true });

  await heading("Accessibility");
  await screen.getByRole("button", { name: "Allow screen control" }).click();
  expect(done).toContain("ask accessibility");
  expect(done.at(-1)).toBe("step accessibility asked");
  await become({ accessibility: true });
  await expect.element(screen.getByText("Allowed", { exact: true })).toBeVisible();

  await heading("Screen & System Audio Recording");
  await become({ recording: true });

  await heading("Notifications");
  await screen.getByRole("button", { name: "Send a test notification" }).click();

  await heading("See it work");
  await screen.getByRole("button", { name: "Run the test" }).click();
  await expect.element(screen.getByText("Fox read “Fox test 4821”. It works.")).toBeVisible();
  await screen.getByRole("button", { name: "Continue" }).click();

  await heading("All set");
  expect(done).toContain("close-test-window");
  expect(done.at(-1)).toBe("step null");
  await screen.getByRole("button", { name: "Open in a new chat" }).click();
  expect(done.at(-1)).toMatch(/^try Open the calculator/);
});

it("does not ask for computer control again while Super agent mode has it approved", async () => {
  await using fake = await setup({ approved: false }, { startAt: "approve" });
  const { screen, become, done } = fake;
  await expect.element(screen.getByRole("button", { name: "Turn on" })).toBeVisible();
  // The server reports this while the mode is on, whatever the person answered before.
  await become({ approved: true });
  await expect.element(screen.getByRole("heading", { name: "Accessibility" })).toBeVisible();
  expect(done).not.toContain("approve");
  await using later = await setup({ approved: true });
  expect(later.screen.getByRole("button", { name: "Turn on" }).elements()).toEqual([]);
});

it("says what a skipped step costs and offers it again at the end", async () => {
  await using fake = await setup({ recording: true });
  const { screen } = fake;
  await expect
    .element(screen.getByText("If you skip this, agents cannot read windows, click or type."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Skip" }).click();
  await expect.element(screen.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await screen.getByRole("button", { name: "Skip" }).click();
  await expect.element(screen.getByRole("heading", { name: "Done for now" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Set up Notifications" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Open in a new chat" }).elements()).toEqual([]);
  await screen.getByRole("button", { name: "Set up Accessibility" }).click();
  await expect.element(screen.getByRole("heading", { name: "Accessibility" })).toBeVisible();
});

it("draws the page of the running macOS version", async () => {
  for (const [systemVersion, drawing] of [
    ["26.4", /the page Accessibility .*switch next to Fox/],
    ["27.2", /the page Device Control and Data Access .*switch next to Fox/],
    ["27.3", /the page System & App Protection Override .*plus button.*Override System/],
  ] as const) {
    await using fake = await setup({ systemVersion });
    await expect.element(fake.screen.getByRole("img", { name: drawing })).toBeVisible();
  }
});

it("brings up the usual troubles by itself when the switch does not count", async () => {
  await using fake = await setup({}, { troubleAfterMs: 0 });
  const { screen, done } = fake;
  expect(screen.getByRole("button", { name: "Restart Fox" }).elements()).toEqual([]);
  await screen.getByRole("button", { name: "Allow screen control" }).click();
  await expect
    .element(screen.getByRole("heading", { name: "Fox is not in the list" }))
    .toBeVisible();
  // macOS asks once, so the button now leads to the list.
  await screen.getByRole("button", { name: "Open System Settings" }).click();
  expect(done).toContain("settings accessibility");
  await screen.getByRole("button", { name: "Show Fox in Finder" }).first().click();
  expect(done).toContain("finder accessibility");
  await screen.getByRole("button", { name: "Restart Fox" }).click();
  expect(done).toContain("restart accessibility");
});

it("comes back to the same step after a restart and then blames an older copy", async () => {
  const otherCopies = ["/Users/sam/Downloads/Fox.app"];
  await using fake = await setup(
    { accessibility: true, computer: { otherCopies } },
    { startAt: "screen_recording", restarted: true },
  );
  const { screen } = fake;
  await expect
    .element(screen.getByRole("heading", { name: "Screen & System Audio Recording" }))
    .toBeVisible();
  await expect
    .element(screen.getByText(/has started again and is still not allowed/))
    .toBeVisible();
  await expect.element(screen.getByText(/Downloads\/Fox\.app/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Restart Fox" }).elements()).toEqual([]);
});

it("moves Fox out of its disk image before it asks for anything", async () => {
  await using fake = await setup(
    { computer: { location: "disk-image" } },
    {},
    { run: async () => false },
  );
  const { screen } = fake;
  await expect.element(screen.getByText(/^Fox runs from the disk image/)).toBeVisible();
  await screen.getByRole("button", { name: "Move to Applications" }).click();
  await expect.element(screen.getByText(/could not move itself/)).toBeVisible();
  await screen.getByRole("button", { name: "Go on without moving" }).click();
  await expect.element(screen.getByRole("heading", { name: "Accessibility" })).toBeVisible();
});

it("tells the person of a managed Mac whom to ask", async () => {
  await using fake = await setup({ computer: { managed: true } });
  await fake.screen.getByRole("button", { name: "Allow screen control" }).click();
  await fake.screen.getByRole("button", { name: "It does not turn green" }).click();
  await expect
    .element(fake.screen.getByText(/only your administrator can allow Fox/))
    .toBeVisible();
});

it("leads to the list when the microphone was refused once", async () => {
  await using fake = await setup(
    { accessibility: true, recording: true, computer: { microphone: "denied" } },
    { dictation: true },
  );
  await expect
    .element(fake.screen.getByText(/^The answer was no once, and macOS does not ask again/))
    .toBeVisible();
  await fake.screen.getByRole("button", { name: "Open System Settings" }).click();
  expect(fake.done).toContain("open-microphone-settings");
});

it("tries the notification again when the person comes back from System Settings", async () => {
  const answers = [false, true];
  await using fake = await setup(
    { accessibility: true, recording: true },
    {},
    { tryNotifications: async () => answers.shift() ?? true },
  );
  const { screen } = fake;
  await screen.getByRole("button", { name: "Send a test notification" }).click();
  await expect.element(screen.getByText(/macOS did not show it/)).toBeVisible();
  await act(() => window.dispatchEvent(new Event("focus")));
  await expect.element(screen.getByText("Allowed", { exact: true })).toBeVisible();
});

it("takes the person's word for a notification that the system does not report", async () => {
  await using fake = await setup(
    { accessibility: true, recording: true },
    {},
    { tryNotifications: async () => false },
  );
  const { screen, done } = fake;
  await screen.getByRole("button", { name: "Send a test notification" }).click();
  await screen.getByRole("button", { name: "I saw it" }).click();
  expect(done).toContain("notifications on");
  await expect.element(screen.getByText("Allowed", { exact: true })).toBeVisible();
});

it("names what the move replaces and asks before it ends running chats", async () => {
  await using fake = await setup(
    {
      computer: { location: "disk-image", replaces: { kind: "replaceable", version: "0.1.17" } },
    },
    { runningChats: 2 },
  );
  const { screen, done } = fake;
  await expect.element(screen.getByText(/Fox 0\.1\.17 .* goes to the Trash/)).toBeVisible();
  await screen.getByRole("button", { name: "Move to Applications" }).click();
  await expect.element(screen.getByText(/^2 chats are running/)).toBeVisible();
  expect(done).not.toContain("move-to-applications");
  await screen.getByRole("button", { name: "Cancel" }).click();
  await screen.getByRole("button", { name: "Move to Applications" }).click();
  await screen.getByRole("button", { name: "Stop them and restart" }).click();
  expect(done).toContain("move-to-applications");
});

it("offers no move over an app that Fox must not replace", async () => {
  for (const [kind, text] of [
    ["newer", /newer Fox \(9\.0\.0\)/],
    ["running", /Fox 9\.0\.0 .* is open/],
    ["other-app", /another app with the same name/],
  ] as const) {
    await using fake = await setup({
      computer: { location: "disk-image", replaces: { kind, version: "9.0.0" } },
    });
    await expect.element(fake.screen.getByText(text)).toBeVisible();
    expect(fake.screen.getByRole("button", { name: "Move to Applications" }).elements()).toEqual(
      [],
    );
  }
});

it("looks for older copies again when the troubles open", async () => {
  await using fake = await setup();
  const { screen, done } = fake;
  await screen.getByRole("button", { name: "Allow screen control" }).click();
  expect(done).not.toContain("look-again");
  await screen.getByRole("button", { name: "It does not turn green" }).click();
  await vi.waitFor(() => expect(done).toContain("look-again"));
});

it("leads through the Linux steps without anything from macOS", async () => {
  await using fake = await setup({
    platform: "linux",
    accessibility: true,
    recording: true,
    input: false,
  });
  const { screen, done } = fake;
  await expect
    .element(screen.getByRole("heading", { name: "Use the pointer and keyboard" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Ask for permission" }).click();
  await screen.getByRole("button", { name: "Ask for permission" }).click();
  expect(done.filter((call) => call === "ask input")).toHaveLength(2);
  expect(screen.container.textContent).not.toMatch(/macOS|Finder|System Settings|Mac\b/);
});
