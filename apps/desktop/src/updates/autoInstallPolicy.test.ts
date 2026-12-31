import { expect, it } from "vite-plus/test";

import { evaluateAutoInstall, getAutoInstallPostponeUntil } from "./autoInstallPolicy.ts";

function localTime(hour: number, day = 17): number {
  // oxlint-disable-next-line effecttsgo/global-date -- Match the installation window's local time.
  return new Date(2026, 4, day, hour).getTime();
}
const start = localTime(12);
const minute = 60_000;
const hour = 60 * minute;
const update = { now: start, availableAt: start, version: "2.1.0" };

it("installs while away after ten minutes only when work is known to be inactive", () => {
  const input = { ...update, now: start + 10 * minute, idleSince: start };
  expect(evaluateAutoInstall(input).action).toBe("wait");
  expect(evaluateAutoInstall({ ...input, runningWork: true }).action).toBe("wait");
  expect(evaluateAutoInstall({ ...input, now: input.now - 1, runningWork: false }).action).toBe(
    "wait",
  );
  expect(evaluateAutoInstall({ ...input, runningWork: false }).action).toBe("install");
});

it("installs on an approved quit with either preference", () => {
  const input = { ...update, runningWork: true, preference: "quit" as const };
  expect(evaluateAutoInstall(input).action).toBe("wait");
  expect(evaluateAutoInstall({ ...input, quitting: true }).action).toBe("install");
  expect(evaluateAutoInstall({ ...input, preference: "away", quitting: true }).action).toBe(
    "install",
  );
});

it("limits postponement to 24 hours and then gives a ten-minute countdown", () => {
  expect(getAutoInstallPostponeUntil("hour", start, start)).toBe(start + hour);
  expect(getAutoInstallPostponeUntil("tonight", start, start)).toBe(start + 10 * hour);
  expect(getAutoInstallPostponeUntil("hour", start + 23.5 * hour, start)).toBe(start + 24 * hour);
  const input = { ...update, postponeUntil: start + 24 * hour, quitting: true };
  expect(evaluateAutoInstall(input)).toEqual({ action: "wait", nextCheckAt: start + 24 * hour });
  expect(evaluateAutoInstall({ ...input, quitting: false, now: start + 24 * hour })).toEqual({
    action: "countdown",
    installAt: start + 24 * hour + 10 * minute,
  });
});

it("finishes a required update within an hour even when work is active and postponed", () => {
  const input = {
    ...update,
    requiredAt: start,
    runningWork: true,
    postponeUntil: start + 24 * hour,
  };
  expect(evaluateAutoInstall(input)).toEqual({
    action: "wait",
    nextCheckAt: start + 50 * minute,
  });
  expect(evaluateAutoInstall({ ...input, now: start + 59 * minute })).toEqual({
    action: "countdown",
    installAt: start + hour,
  });
  expect(evaluateAutoInstall({ ...input, now: start + hour })).toEqual({ action: "install" });
});

it("bounds a late countdown by 26 hours and keeps an earlier countdown across checks", () => {
  const input = { ...update, now: start + 25 * hour + 59 * minute, runningWork: true };
  expect(evaluateAutoInstall(input)).toEqual({ action: "wait", nextCheckAt: start + 26 * hour });
  expect(evaluateAutoInstall({ ...input, runningWork: false }).action).toBe("install");
  expect(evaluateAutoInstall({ ...input, now: start + 26 * hour })).toEqual({ action: "install" });

  const postponed = { ...update, postponeUntil: start + hour, runningWork: true };
  expect(evaluateAutoInstall({ ...postponed, now: start + 2 * hour })).toEqual({
    action: "wait",
    nextCheckAt: start + 3 * hour,
  });
  expect(evaluateAutoInstall({ ...postponed, now: start + 3 * hour })).toEqual({
    action: "install",
  });
  expect(
    evaluateAutoInstall({
      ...postponed,
      now: start + hour + minute,
      countdownAt: start + hour + 10 * minute,
    }),
  ).toEqual({ action: "countdown", installAt: start + hour + 10 * minute });
});

it("honors managed restrictions even when a required update is overdue", () => {
  const now = localTime(16);
  const input = { ...update, now, requiredAt: start, quitting: true };
  expect(evaluateAutoInstall({ ...input, managed: { off: true } })).toEqual({ action: "wait" });
  expect(evaluateAutoInstall({ ...input, managed: { holdVersion: "2.0.0" } })).toEqual({
    action: "wait",
  });

  const managed = { holdVersion: "2.1.0", window: { startHour: 22, endHour: 6 } };
  const opensAt = localTime(22);
  expect(evaluateAutoInstall({ ...input, managed })).toEqual({
    action: "wait",
    nextCheckAt: opensAt,
  });
  expect(evaluateAutoInstall({ ...input, now: opensAt, managed })).toEqual({ action: "install" });
  expect(evaluateAutoInstall({ ...input, now: localTime(3, 18), managed })).toEqual({
    action: "install",
  });
});
