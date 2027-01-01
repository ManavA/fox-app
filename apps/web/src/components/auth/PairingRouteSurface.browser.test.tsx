import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { HostedPairingRequest } from "../../hostedPairing";

const state = vi.hoisted(() => ({
  connect: vi.fn(),
  submit: vi.fn(),
  join: vi.fn(() => Promise.resolve("https://computer.fox-link.invalid")),
  request: {
    host: "backend.example.com",
    token: "one-time",
    label: "",
  } as HostedPairingRequest | null,
}));

vi.mock("../../connection/computerTunnel", () => ({
  joinOverRelay: () => state.join(),
  cancelJoin: () => Promise.resolve(),
  computerName: () => Promise.resolve("Studio"),
}));

vi.mock("../../connection/onboarding", () => ({ connectPairing: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.connect }));
vi.mock("../../environments/primary", () => ({
  peekPairingTokenFromUrl: () => null,
  stripPairingTokenFromUrl: () => undefined,
  submitServerAuthCredential: state.submit,
}));
vi.mock(import("../../hostedPairing"), async (importOriginal) => ({
  ...(await importOriginal()),
  takeHostedPairingRequest: () => state.request,
  lostHostedPairingRequest: () => state.request === null,
}));

import { JoinRefused } from "@t3tools/shared/foxLink/browserLink";

import { HostedPairingRouteSurface, PairingRouteSurface } from "./PairingRouteSurface";

it("sends a link's pairing token only after the user confirms the backend", async () => {
  state.connect.mockReset();
  state.connect.mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(<HostedPairingRouteSurface />);

  await expect.element(screen.getByText("https://backend.example.com")).toBeVisible();
  expect(state.connect).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Add backend" }).click();
  await vi.waitFor(() =>
    expect(state.connect).toHaveBeenCalledExactlyOnceWith({
      host: "backend.example.com",
      pairingCode: "one-time",
    }),
  );
});

it("signs in over the relay only after the person has seen whose computer answered", async () => {
  state.connect.mockReset();
  state.connect.mockResolvedValue(AsyncResult.success(undefined));
  state.request = {
    host: "relay.example.com",
    token: "one-time",
    label: "",
    invitation: {
      relay: "https://relay.example.com",
      secret: "secret",
      door: "door",
      computer: "id",
    },
  };
  await using screen = await render(<HostedPairingRouteSurface />);
  await screen.getByRole("button", { name: "Connect" }).click();
  await expect.element(screen.getByText("Use Studio?")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Use Studio?" })).toHaveFocus();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("This computer answered. Continue only if it is yours.");
  expect(state.connect).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Continue" }).click();
  await vi.waitFor(() =>
    expect(state.connect).toHaveBeenCalledExactlyOnceWith({
      host: "https://computer.fox-link.invalid",
      pairingCode: "one-time",
    }),
  );
});

it("says that a code was used, and offers no second try with it", async () => {
  state.join.mockRejectedValueOnce(new JoinRefused("used"));
  await using screen = await render(<HostedPairingRouteSurface />);
  await screen.getByRole("button", { name: "Connect" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This code was already used or withdrawn. Make a new code on the computer and scan it.",
    );
  await expect.element(screen.getByRole("heading", { name: "Pairing failed" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "Try again" }).query()).toBeNull();
});

it("asks for a new scan after a reload", async () => {
  state.request = null;
  await using screen = await render(<HostedPairingRouteSurface />);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This page was loaded again, so the code is gone. Scan the code again.");
});

it("takes the token out of a whole pairing link typed into the field", async () => {
  state.submit.mockReset();
  state.submit.mockResolvedValue(undefined);
  const paired = vi.fn();
  await using screen = await render(
    <PairingRouteSurface
      auth={{
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "fox",
      }}
      onAuthenticated={paired}
    />,
  );
  await screen.getByRole("textbox").fill("https://fox.example.com/pair#token=ABC123");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(state.submit).toHaveBeenCalledExactlyOnceWith("ABC123"));
  await vi.waitFor(() => expect(paired).toHaveBeenCalledOnce());
});
