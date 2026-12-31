import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  connect: vi.fn(),
  request: { host: "backend.example.com", token: "one-time", label: "" } as object,
}));

vi.mock("../../connection/computerTunnel", () => ({
  joinOverRelay: () => Promise.resolve("https://computer.fox-link.invalid"),
  computerName: () => Promise.resolve("Studio"),
}));

vi.mock("../../connection/onboarding", () => ({ connectPairing: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.connect }));
vi.mock("../../environments/primary", () => ({
  peekPairingTokenFromUrl: () => null,
  stripPairingTokenFromUrl: () => undefined,
  submitServerAuthCredential: () => Promise.resolve(),
}));
vi.mock("../../hostedPairing", () => ({
  takeHostedPairingRequest: () => state.request,
}));

import { HostedPairingRouteSurface } from "./PairingRouteSurface";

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
    invitation: { relay: "https://relay.example.com", secret: "secret" },
  };
  await using screen = await render(<HostedPairingRouteSurface />);
  await screen.getByRole("button", { name: "Connect" }).click();
  await expect.element(screen.getByText("Use Studio?")).toBeVisible();
  expect(state.connect).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Continue" }).click();
  await vi.waitFor(() =>
    expect(state.connect).toHaveBeenCalledExactlyOnceWith({
      host: "https://computer.fox-link.invalid",
      pairingCode: "one-time",
    }),
  );
});
