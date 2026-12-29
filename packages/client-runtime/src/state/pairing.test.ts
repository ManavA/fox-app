import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PAIR_HOST_SUFFIX, type PairedComputer } from "@t3tools/contracts/pairing";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import {
  linksAsPaired,
  pairedComputerProblems,
  pairedComputerStatus,
  pairingFailureText,
} from "./pairing.ts";

const computer: PairedComputer = {
  environmentId: EnvironmentId.make("mini"),
  label: "Mac mini",
  os: "darwin",
  version: "1",
  access: "memory",
  theirAccess: "memory",
  sendsWork: false,
  pairedAs: "Mac mini",
  status: "off",
  pairedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
  lastSeenAt: DateTime.makeUnsafe("2026-01-01T09:00:00Z"),
};

it("says how long a computer has been off, in any time zone", () => {
  expect(pairedComputerStatus(computer, mSource, "2026-01-01T12:00")).toBe("Off. Last seen 3h ago");
});

it("counts the tries left and names the computer to update", () => {
  const text = (failure: Parameters<typeof pairingFailureText>[0]) =>
    pairingFailureText(failure, mSource);
  expect(text({ reason: "wrong_code", triesLeft: 3 })).toBe("The code is wrong. 3 tries left.");
  expect(text({ reason: "wrong_code", triesLeft: 1 })).toBe("The code is wrong. One try left.");
  expect(text({ reason: "needs_update", older: "Mac mini" })).toBe(
    "Update Fox on Mac mini, then pair again.",
  );
});

it("shows a paired computer's link on or off as the pair says, and leaves other links", () => {
  const link = (id: string, url: string, status: PeerLinkSummary["status"]): PeerLinkSummary => ({
    environmentId: EnvironmentId.make(id),
    label: id,
    urls: [url],
    access: "full-access",
    linkedAt: computer.pairedAt,
    expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00Z"),
    lastReachedAt: null,
    lastError: null,
    status,
  });
  const pair = `https://p-x${PAIR_HOST_SUFFIX}`;
  const shown = (status: PairedComputer["status"], links: ReadonlyArray<PeerLinkSummary>) =>
    linksAsPaired(links, [{ ...computer, status }]).map((entry) => entry.status);
  expect(shown("on", [link("mini", pair, "unreachable")])).toEqual(["reachable"]);
  expect(shown("off", [link("mini", pair, "reachable")])).toEqual(["unreachable"]);
  expect(shown("on", [link("mini", pair, "expired")])).toEqual(["expired"]);
  expect(
    shown("on", [
      link("mini", "https://mini.example", "unreachable"),
      link("box", pair, "unreachable"),
    ]),
  ).toEqual(["unreachable", "unreachable"]);
});

it("says when only the other direction works, and when macOS seems to be why", () => {
  const problems = (more: Partial<PairedComputer>) =>
    pairedComputerProblems({ ...computer, ...more }, mSource);
  const macOS =
    "macOS seems to block Fox from your local network. Allow Fox in System Settings, Privacy & Security, Local Network.";
  expect(problems({})).toEqual([]);
  expect(problems({ oneWay: true, localNetworkBlocked: true })).toEqual([
    "Mac mini reaches this computer, but this computer cannot reach it. No work can go there from here.",
    macOS,
  ]);
  expect(problems({ localNetworkBlocked: true })).toEqual([macOS]);
  expect(pairingFailureText({ reason: "local_network" }, mSource)).toBe(macOS);
});
