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
  expect(evaluateAutoInstall({ ...input, now: input.now - 1, runningWork: false })).toEqual({
    action: "countdown",
    installAt: start + 10 * minute,
    away: true,
  });
  expect(
    evaluateAutoInstall({ ...input, now: start + 4 * minute, runningWork: false }).action,
  ).toBe("wait");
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

it("counts down to a required update within an hour, and still waits for running work", () => {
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
  expect(evaluateAutoInstall({ ...input, now: start + 50 * minute })).toEqual({
    action: "countdown",
    installAt: start + hour,
  });
  const over = { ...input, now: start + hour, countdownAt: start + hour };
  expect(evaluateAutoInstall(over)).toEqual({ action: "wait" });
  expect(evaluateAutoInstall({ ...over, runningWork: false })).toEqual({ action: "install" });
});

it("gives a missed deadline the whole countdown and never ends running work", () => {
  const late = { ...update, now: start + 40 * hour, runningWork: false };
  expect(evaluateAutoInstall(late)).toEqual({
    action: "countdown",
    installAt: start + 40 * hour + 10 * minute,
  });
  const over = { ...late, countdownAt: late.now };
  expect(evaluateAutoInstall(over)).toEqual({ action: "install" });
  expect(evaluateAutoInstall({ ...over, runningWork: true })).toEqual({ action: "wait" });
  expect(evaluateAutoInstall({ ...over, runningWork: undefined })).toEqual({ action: "wait" });
  expect(evaluateAutoInstall({ ...late, requiredAt: start, installBy: start + minute })).toEqual({
    action: "countdown",
    installAt: late.now + 10 * minute,
  });

  const postponed = { ...update, postponeUntil: start + hour, runningWork: true };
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
