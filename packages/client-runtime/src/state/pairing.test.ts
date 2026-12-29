import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PairedComputer } from "@t3tools/contracts/pairing";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { pairedComputerStatus, pairingFailureText } from "./pairing.ts";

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
