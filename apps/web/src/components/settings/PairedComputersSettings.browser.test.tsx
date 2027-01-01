import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PairedComputer, PairingRelay, PairingStep } from "@t3tools/contracts/pairing";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { peerLinkEnvironment, useLinksFollowPairing } from "../../state/peerLinks";
import { render } from "../../../test/render";
import { PeerLinkRoute } from "./LinkedEnvironmentsSettings";
import { PairedComputerRow, PairingSteps } from "./PairedComputersSettings";
import { PairingRelayRows, usesRelay } from "./PairingRelaySettings";

const mini = {
  environmentId: EnvironmentId.make("mini"),
  label: "Mac mini",
  os: "darwin",
  version: "0.4.0",
} as const;
const later = DateTime.makeUnsafe("2099-01-01T00:00:00Z");
const confirming = {
  step: "confirm",
  other: mini,
  digits: "0417",
  showedCode: false,
  asked: null,
  confirmed: false,
  replaces: false,
  linked: false,
  expiresAt: later,
} as const;

const steps = (
  step: PairingStep,
  done: Array<unknown> = [],
  computers: ReadonlyArray<PairedComputer> = [],
) => (
  <PairingSteps
    step={step}
    computers={computers}
    nearby={[{ computer: mini, address: "192.168.1.5:37730" }]}
    problem={null}
    busy={false}
    onShowCode={() => done.push("show")}
    onJoin={(input) => done.push(input)}
    onConfirm={(access) => done.push(access)}
    onCancel={() => done.push("cancel")}
    onClose={() => done.push("close")}
  />
);

it("shows a code, or takes one for a computer it found", async () => {
  const done: Array<unknown> = [];
  await using screen = await render(steps({ step: "idle" }, done));
  await screen.getByRole("button", { name: "Show a code" }).click();
  await screen.getByRole("button", { name: "Enter a code" }).click();
  // Any device can announce a name, so nothing is chosen for the person.
  await expect.element(screen.getByRole("radio", { name: /Mac mini/ })).not.toBeChecked();
  await screen.getByRole("textbox", { name: "Code" }).fill("k7qf-2m9x-r4td");
  await expect.element(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  await screen.getByRole("radio", { name: /Mac mini/ }).click();
  await screen.getByRole("button", { name: "Next" }).click();
  expect(done).toEqual(["show", { code: "k7qf-2m9x-r4td", address: "192.168.1.5:37730" }]);

  await screen.rerender(
    steps({
      step: "code",
      code: "K7QF2M9XR4TD",
      addresses: ["192.168.1.2:37730"],
      expiresAt: later,
    }),
  );
  await expect.element(screen.getByText("K7QF-2M9X-R4TD")).toBeVisible();
  await expect.element(screen.getByText("192.168.1.2:37730")).toBeVisible();
});

it("takes a typed address when no computer was found", async () => {
  const done: Array<unknown> = [];
  await using screen = await render(
    <PairingSteps
      step={{ step: "idle" }}
      nearby={[]}
      problem="The code is wrong."
      busy={false}
      onShowCode={() => {}}
      onJoin={(input) => done.push(input)}
      onConfirm={() => {}}
      onCancel={() => {}}
      onClose={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Enter a code" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("The code is wrong.");
  await screen.getByRole("textbox", { name: "Code" }).fill("K7QF2M9XR4TD");
  await screen.getByRole("textbox", { name: "Address" }).fill("100.64.0.2");
  await screen.getByRole("button", { name: "Next" }).click();
  expect(done).toEqual([{ code: "K7QF2M9XR4TD", address: "100.64.0.2" }]);
});

it("says on which computer to go on, until when, and with whom it paired", async () => {
  const expiresAt = DateTime.makeUnsafe(new Date(2026, 0, 1, 14, 32));
  await using screen = await render(
    steps({ step: "code", code: "K7QF2M9XR4TD", addresses: [], expiresAt }),
  );
  await expect.element(screen.getByText(/works once, until (14|02|2):32/)).toBeVisible();
  const status = screen.getByRole("status");
  await screen.rerender(steps({ ...confirming, showedCode: true }));
  await expect.element(status).toHaveTextContent("Confirm on Mac mini first.");
  await screen.rerender(steps({ ...confirming, confirmed: true }));
  await expect.element(status).toHaveTextContent("Now confirm on Mac mini.");
  await screen.rerender(
    steps({ ...confirming, showedCode: true, asked: "memory", confirmed: true }),
  );
  await expect.element(status).toHaveTextContent("Waiting for Mac mini…");
  const paired = { step: "paired", environmentId: mini.environmentId } as const;
  await screen.rerender(steps(paired));
  await expect.element(screen.getByRole("heading", { name: "Paired", exact: true })).toBeVisible();
  await screen.rerender(steps(paired, [], [mini as unknown as PairedComputer]));
  await expect.element(screen.getByRole("heading", { name: "Paired with Mac mini" })).toBeVisible();
});

it("asks for memory only unless the person picks more, and says what workers send", async () => {
  const done: Array<unknown> = [];
  await using screen = await render(steps(confirming, done));
  await expect.element(screen.getByText("0417")).toBeVisible();
  await expect.element(screen.getByText("macOS · Fox 0.4.0")).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: /Memory only/ })).toBeChecked();
  await expect.element(screen.getByText(/also change and delete the shared notes/)).toBeVisible();
  await expect.element(screen.getByText(/this computer gets them too/)).toBeVisible();
  await expect.element(screen.getByText(/code and task text/i)).not.toBeInTheDocument();
  await screen.getByRole("radio", { name: /Memory and workers/ }).click();
  await expect.element(screen.getByText(/code and task text/i)).toBeVisible();
  await expect
    .element(screen.getByText(/Mac mini can also answer what its own workers here ask for/))
    .toBeVisible();
  await screen.getByRole("button", { name: "Pair", exact: true }).click();
  expect(done).toEqual(["workers"]);
});

it("lets the computer with the code allow less, not more, once the other one asked", async () => {
  const done: Array<unknown> = [];
  const host = { ...confirming, showedCode: true };
  await using screen = await render(steps(host, done));
  await expect.element(screen.getByRole("button", { name: "Pair", exact: true })).toBeDisabled();
  await screen.rerender(steps({ ...host, asked: "workers" }, done));
  await expect.element(screen.getByRole("radio", { name: /Memory and workers/ })).toBeChecked();
  await expect.element(screen.getByRole("radio", { name: /Full access/ })).not.toBeInTheDocument();
  await screen.getByRole("radio", { name: /Memory only/ }).click();
  await screen.getByRole("button", { name: "Pair", exact: true }).click();
  expect(done).toEqual(["memory"]);
});

it("lists a paired computer with its state, rights and removal", async () => {
  const done: Array<unknown> = [];
  const computer: PairedComputer = {
    ...mini,
    access: "memory",
    theirAccess: "memory",
    sendsWork: false,
    pairedAs: "Mac mini",
    status: "on",
    pairedAt: later,
    lastSeenAt: null,
  };
  const row = (next: PairedComputer) => (
    <PairedComputerRow
      computer={next}
      busy={false}
      onAccess={(access) => done.push(access)}
      onSendsWork={(sendsWork) => done.push(sendsWork)}
      onAnswersWork={(answersWork) => done.push({ answersWork })}
      onRemove={() => done.push("remove")}
    />
  );
  await using screen = await render(row(computer));
  await expect.element(screen.getByText(/On · macOS · Fox 0.4.0/)).toBeVisible();
  await screen.getByRole("combobox").click();
  await screen.getByRole("option", { name: "Full access" }).click();
  await expect.element(screen.getByText(/It takes no workers/)).toBeVisible();
  await screen.getByRole("switch", { name: "My work may go there" }).click();
  await screen.getByRole("button", { name: "Remove" }).click();
  expect(done).toEqual(["full-access", true, "remove"]);
  await screen.rerender(row({ ...computer, label: "Studio", theirAccess: "workers" }));
  await expect.element(screen.getByText("You paired it as Mac mini.")).toBeVisible();
  await expect.element(screen.getByText(/lets this computer start workers/)).toBeVisible();
  // With memory alone there are no workers to answer for, and an older server has no switch.
  const answers = screen.getByRole("switch", {
    name: "Mac mini may answer for the workers it starts here",
  });
  await screen.rerender(row({ ...computer, answersWork: false }));
  await expect.element(answers).not.toBeInTheDocument();
  await screen.rerender(row({ ...computer, access: "workers" }));
  await expect.element(answers).not.toBeInTheDocument();
  await screen.rerender(row({ ...computer, access: "workers", answersWork: true }));
  await expect.element(answers).toBeChecked();
  await answers.click();
  expect(done.at(-1)).toEqual({ answersWork: false });
  await screen.rerender(row({ ...computer, status: "removed" }));
  await expect.element(screen.getByText(/no longer knows this computer/)).toBeVisible();
});

it("says when it cannot reach a computer that is on, and opens the macOS page", async () => {
  const opened: Array<string> = [];
  const row = (more: Partial<PairedComputer>, onOpenLocalNetwork?: () => void) => (
    <PairedComputerRow
      computer={{
        ...mini,
        access: "workers",
        theirAccess: "workers",
        sendsWork: true,
        pairedAs: "Mac mini",
        status: "on",
        pairedAt: later,
        lastSeenAt: null,
        ...more,
      }}
      busy={false}
      onAccess={() => {}}
      onSendsWork={() => {}}
      onAnswersWork={() => {}}
      onRemove={() => {}}
      onOpenLocalNetwork={onOpenLocalNetwork}
    />
  );
  const button = { name: "Open System Settings" };
  await using screen = await render(row({ oneWay: true }, () => opened.push("page")));
  await expect.element(screen.getByText(/On · macOS/)).toBeVisible();
  await expect.element(screen.getByText(/this computer cannot reach it/)).toBeVisible();
  await expect.element(screen.getByRole("button", button)).not.toBeInTheDocument();
  await screen.rerender(row({ localNetworkBlocked: true }, () => opened.push("page")));
  await expect.element(screen.getByText(/macOS seems to block Fox/)).toBeVisible();
  await screen.getByRole("button", button).click();
  expect(opened).toEqual(["page"]);
  await screen.rerender(row({ localNetworkBlocked: true }));
  await expect.element(screen.getByText(/macOS seems to block Fox/)).toBeVisible();
  await expect.element(screen.getByRole("button", button)).not.toBeInTheDocument();
});

it("explains the macOS question before Fox looks for computers", async () => {
  const done: Array<string> = [];
  const dialog = (mac: boolean, blocked = false) => (
    <PairingSteps
      step={{ step: "idle" }}
      nearby={[]}
      problem={blocked ? "macOS seems to block Fox." : null}
      mac={mac}
      onOpenLocalNetwork={blocked ? () => done.push("page") : undefined}
      busy={false}
      onEnterCode={() => done.push("look")}
      onShowCode={() => {}}
      onJoin={() => {}}
      onConfirm={() => {}}
      onCancel={() => {}}
      onClose={() => {}}
    />
  );
  await using screen = await render(dialog(false));
  const question = screen.getByText(/macOS may then ask/);
  await expect.element(question).not.toBeInTheDocument();
  await screen.rerender(dialog(true));
  await expect.element(question).toBeVisible();
  expect(done).toEqual([]);
  await screen.getByRole("button", { name: "Enter a code" }).click();
  await screen.rerender(dialog(true, true));
  await screen.getByRole("button", { name: "Open System Settings" }).click();
  expect(done).toEqual(["look", "page"]);
});

it("keeps the relay off until opted in and puts the invite word in Advanced", async () => {
  const done: Array<unknown> = [];
  const rows = (
    relay: Partial<PairingRelay>,
    problem: string | null = null,
    phonesOnly = false,
  ) => (
    <PairingRelayRows
      phonesOnly={phonesOnly}
      relay={{
        on: true,
        address: "https://relay.example",
        hasWord: false,
        state: "connected",
        until: null,
        ...relay,
      }}
      problem={problem}
      onChange={(input) => done.push(input)}
    />
  );
  await using screen = await render(rows({ on: false, state: "off" }));
  const word = screen.getByLabelText("Invite word");
  await expect.element(word).not.toBeInTheDocument();
  const reach = screen.getByRole("switch", { name: "Reach my computers from anywhere" });
  await expect.element(reach).not.toBeChecked();
  await expect
    .element(screen.getByText(/which devices connect, when, their IP addresses/))
    .toBeVisible();
  await reach.click();
  expect(done.splice(0)).toEqual([{ on: true }]);

  await screen.rerender(rows({ state: "off" }, null, true));
  await expect.element(word).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Advanced" }).click();
  await expect.element(word).toBeVisible();
  await expect.element(screen.getByText(/^Ready\./)).toBeVisible();
  await screen.rerender(rows({ state: "alone", hasWord: true }, null, true));
  await expect.element(word).not.toBeInTheDocument();
  await expect.element(screen.getByText(/No phone or browser/)).toBeVisible();

  await screen.rerender(rows({ state: "word_needed" }));
  await word.fill(" a long word ");
  await userEvent.keyboard("{Enter}");
  const [saved] = done.splice(0) as Array<{ word: Redacted.Redacted }>;
  expect(Redacted.value(saved!.word)).toBe("a long word");

  await screen.rerender(rows({ state: "paused", until: later }));
  await expect.element(word).not.toBeInTheDocument();
  await expect.element(screen.getByText(/paused until/)).toBeVisible();

  await screen.rerender(rows({}, "Enter an address that starts with https://."));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  const relayAddress = screen.getByLabelText("Relay address");
  await relayAddress.fill("https://other.example");
  await userEvent.keyboard("{Enter}");
  expect(done).toEqual([{ address: "https://other.example" }]);
});

it("shows the relay to one computer alone only where a phone could use it", () => {
  const off = { on: false, address: "", hasWord: false, state: "off", until: null } as const;
  expect(usesRelay(0, off)).toBe(false);
  expect(usesRelay(0, { ...off, browserPage: true })).toBe(true);
  expect(usesRelay(1, off)).toBe(true);
  expect(usesRelay(0, { ...off, on: true }), "it can still be turned off").toBe(true);
});

it("names a paired computer without its address, and marks a link that others can read", async () => {
  const link = (url: string) => (
    <PeerLinkRoute
      link={{
        environmentId: mini.environmentId,
        label: "Mac mini",
        urls: [url],
        access: "auto-accept-edits",
        status: "reachable",
        linkedAt: later,
        expiresAt: later,
        lastReachedAt: null,
        lastError: null,
      }}
      className=""
    />
  );
  const screen = await render(link("https://p-0123abcd.fox-pair.invalid"));
  await expect.element(screen.getByText("Paired computer")).toBeVisible();
  expect(screen.container.textContent).not.toContain("invalid");
  await screen.rerender(link("http://192.168.1.5:3773"));
  await expect.element(screen.getByText("Not encrypted. Pair again.")).toBeVisible();
  await screen.rerender(link("http://box.tailnet.ts.net:3773"));
  expect(screen.container.textContent).toBe("http://box.tailnet.ts.net:3773");
});

it("reads the links again after a computer was paired or removed", async () => {
  const here = EnvironmentId.make("here");
  const links = peerLinkEnvironment.list({ environmentId: here, input: {} });
  const refreshed: Array<unknown> = [];
  const registry = Object.assign(AtomRegistry.make(), {
    refresh: (atom: unknown) => void refreshed.push(atom),
  });
  function Follow({ computers }: { readonly computers: Array<PairedComputer> | undefined }) {
    useLinksFollowPairing(here, computers);
    return null;
  }
  const follow = (computers: Array<PairedComputer> | undefined) => (
    <RegistryContext value={registry}>
      <Follow computers={computers} />
    </RegistryContext>
  );
  await using screen = await render(follow(undefined));
  await screen.rerender(follow([]));
  expect(refreshed).toEqual([]);
  const computer: PairedComputer = {
    ...mini,
    access: "workers",
    theirAccess: "workers",
    sendsWork: true,
    pairedAs: "Mac mini",
    status: "on",
    pairedAt: later,
    lastSeenAt: null,
  };
  await screen.rerender(follow([computer]));
  expect(refreshed.filter((atom) => atom === links)).toHaveLength(1);
  await screen.rerender(follow([{ ...computer }]));
  expect(refreshed.filter((atom) => atom === links)).toHaveLength(1);
  await screen.rerender(follow([]));
  expect(refreshed.filter((atom) => atom === links)).toHaveLength(2);
});
