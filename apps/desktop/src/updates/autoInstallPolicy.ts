const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const COUNTDOWN = 10 * MINUTE;
const POSTPONE_LIMIT = 24 * HOUR;
const INSTALL_LIMIT = 26 * HOUR;

export interface AutoInstallInput {
  readonly now: number;
  readonly availableAt: number;
  readonly version: string;
  readonly requiredAt?: number | undefined;
  readonly installBy?: number | undefined;
  readonly preference?: "away" | "quit" | undefined;
  readonly idleSince?: number | undefined;
  readonly runningWork?: boolean | undefined;
  readonly quitting?: boolean | undefined;
  readonly postponeUntil?: number | undefined;
  readonly countdownAt?: number | undefined;
  readonly managed?:
    | {
        readonly off?: boolean | undefined;
        readonly holdVersion?: string | undefined;
        readonly window?: { readonly startHour: number; readonly endHour: number } | undefined;
      }
    | undefined;
}

export type AutoInstallDecision =
  | { readonly action: "wait"; readonly nextCheckAt?: number }
  | { readonly action: "countdown"; readonly installAt: number }
  | { readonly action: "install" };

export function evaluateAutoInstall(input: AutoInstallInput): AutoInstallDecision {
  const { now, idleSince, managed } = input;
  if (
    managed?.off ||
    (managed?.holdVersion !== undefined && managed.holdVersion !== input.version)
  ) {
    return { action: "wait" };
  }
  if (managed?.window !== undefined) {
    const nextCheckAt = nextWindowOpening(now, managed.window);
    if (nextCheckAt !== undefined) return { action: "wait", nextCheckAt };
  }
  const requiredDeadline =
    input.requiredAt === undefined
      ? Infinity
      : Math.min(input.requiredAt + HOUR, input.installBy ?? Infinity);
  const postponeUntil =
    input.postponeUntil === undefined
      ? undefined
      : Math.min(input.postponeUntil, input.availableAt + POSTPONE_LIMIT);
  const startCountdownAt =
    input.requiredAt === undefined
      ? (postponeUntil ?? input.availableAt + POSTPONE_LIMIT)
      : requiredDeadline - COUNTDOWN;
  const deadline = Math.min(
    input.availableAt + INSTALL_LIMIT,
    requiredDeadline,
    startCountdownAt + 2 * HOUR,
  );
  if (now >= deadline) return { action: "install" };
  if (postponeUntil !== undefined && now < Math.min(postponeUntil, startCountdownAt)) {
    return { action: "wait", nextCheckAt: Math.min(postponeUntil, startCountdownAt) };
  }
  if (input.quitting) return { action: "install" };
  if (input.countdownAt !== undefined || now >= startCountdownAt) {
    const installAt = Math.min(input.countdownAt ?? startCountdownAt + COUNTDOWN, deadline);
    if (now < installAt) return { action: "countdown", installAt };
    return input.runningWork === false
      ? { action: "install" }
      : { action: "wait", nextCheckAt: deadline };
  }
  if (input.preference !== "quit" && input.runningWork === false && idleSince !== undefined) {
    const awayAt = idleSince + COUNTDOWN;
    if (now >= awayAt) return { action: "install" };
    return { action: "wait", nextCheckAt: Math.min(awayAt, startCountdownAt) };
  }
  return { action: "wait", nextCheckAt: startCountdownAt };
}

export function getAutoInstallPostponeUntil(
  choice: "hour" | "tonight",
  now: number,
  availableAt: number,
): number {
  // oxlint-disable-next-line effecttsgo/global-date -- Use local time across daylight saving changes.
  const tonight = new Date(now);
  tonight.setHours(22, 0, 0, 0);
  const requested =
    choice === "tonight" && tonight.getTime() > now ? tonight.getTime() : now + HOUR;
  return Math.min(requested, availableAt + POSTPONE_LIMIT);
}

function nextWindowOpening(
  now: number,
  { startHour, endHour }: { readonly startHour: number; readonly endHour: number },
): number | undefined {
  // oxlint-disable-next-line effecttsgo/global-date -- Use local time across daylight saving changes.
  const opening = new Date(now);
  const hour = opening.getHours();
  const inWindow =
    startHour <= endHour
      ? hour >= startHour && hour < endHour
      : hour >= startHour || hour < endHour;
  if (inWindow) return undefined;
  opening.setHours(startHour, 0, 0, 0);
  if (opening.getTime() <= now) opening.setDate(opening.getDate() + 1);
  return opening.getTime();
}
