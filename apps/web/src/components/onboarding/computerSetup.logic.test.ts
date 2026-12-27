import type { ComputerControlStatus } from "@t3tools/contracts/computerControl";
import { expect, it } from "vite-plus/test";

import {
  type ComputerSetupState,
  computerSetupSteps,
  computerSetupTroubles,
  mustMoveFox,
  nextComputerSetupStep,
} from "./computerSetup.logic";

const state = (
  change: Partial<Omit<ComputerSetupState, "status">> & {
    approved?: boolean;
    accessibility?: boolean;
    recording?: boolean;
  } = {},
): ComputerSetupState => ({
  computer: { microphone: "not-determined" },
  dictation: false,
  notifications: false,
  tested: false,
  ...change,
  status: {
    platform: "darwin",
    approved: change.approved ?? false,
    permissions: [
      { id: "accessibility", granted: change.accessibility ?? false },
      { id: "screen_recording", granted: change.recording ?? false },
    ],
  },
});

it("asks for one thing after the other and leaves out what is allowed", () => {
  expect(nextComputerSetupStep(state())).toBe("approve");
  expect(nextComputerSetupStep(state({ approved: true }))).toBe("accessibility");
  expect(nextComputerSetupStep(state({ approved: true, accessibility: true }))).toBe(
    "screen_recording",
  );
  const allowed = { approved: true, accessibility: true, recording: true };
  expect(nextComputerSetupStep(state({ ...allowed, notifications: true }))).toBe("test");
  expect(nextComputerSetupStep(state({ ...allowed, notifications: true, tested: true }))).toBe(
    null,
  );
});

it("goes on after a skipped step and does not run a test that must fail", () => {
  const skippedControl = state({ approved: true, recording: true });
  expect(nextComputerSetupStep(skippedControl, "accessibility")).toBe("notifications");
  expect(nextComputerSetupStep(skippedControl, "notifications")).toBeNull();
});

it("asks for the microphone only when dictation is chosen, on macOS only", () => {
  expect(computerSetupSteps(state())).not.toContain("microphone");
  const dictating = state({ dictation: true });
  expect(computerSetupSteps(dictating)).toContain("microphone");
  const linux: ComputerControlStatus = {
    ...dictating.status,
    platform: "linux",
    availability: "ready",
    controller: null,
  };
  expect(computerSetupSteps({ ...dictating, status: linux })).not.toContain("microphone");
});

it("names the likeliest trouble first", () => {
  const computer = { managed: false, otherCopies: [] };
  expect(computerSetupTroubles({ computer, restarted: false })[0]).toBe("not-listed");
  // A restart did not help, so another one is not offered.
  expect(computerSetupTroubles({ computer, restarted: true })).toEqual(["old-copy", "not-listed"]);
  expect(
    computerSetupTroubles({
      computer: { managed: true, otherCopies: ["/Users/sam/Downloads/Fox.app"] },
      restarted: false,
    }),
  ).toEqual(["managed", "old-copy", "not-listed", "restart"]);
});

it("moves Fox away from places that macOS forgets", () => {
  expect(mustMoveFox({ location: "disk-image" })).toBe(true);
  expect(mustMoveFox({ location: "temporary" })).toBe(true);
  expect(mustMoveFox({ location: "applications" })).toBe(false);
  expect(mustMoveFox({ location: "elsewhere" })).toBe(false);
  expect(mustMoveFox(null)).toBe(false);
});
