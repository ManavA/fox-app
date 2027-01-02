const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const AUTO_INSTALL_COUNTDOWN = 10 * MINUTE;
/** After the first countdown ran out over running work, in the gap that Fox then waited for. */
export const GAP_COUNTDOWN = MINUTE;
/** After this long an update is mandatory: nobody can postpone it any more. */
const MANDATORY_AFTER = 24 * HOUR;
/** How long after that it still waits for running work. */
const WORK_LIMIT = HOUR;
/** A clock that shows more than this since an offer was wrong at the offer or is wrong now. */
const LONGEST_OFFER = 366 * 24 * HOUR;
/** How often a failed download or install of a mandatory update is tried again at first. */
export const MANDATORY_RETRY = HOUR;
/** How long the last part of an away wait shows as a countdown, for a person who only reads. */
export const AWAY_NOTICE = 5 * MINUTE;

export interface AutoInstallInput {
  readonly now: number;
  readonly availableAt: number;
  readonly version: string;
  readonly requiredAt?: number | undefined;
  readonly installBy?: number | undefined;
  readonly preference?: "away" | "quit" | undefined;
  readonly idleSince?: number | undefined;
  /** Undefined when Fox could not find out, which counts as running. */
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
  /** `away` counts the time without input, so it ends when the person is back. */
  | { readonly action: "countdown"; readonly installAt: number; readonly away?: true }
  /** `endsWork` is for work that outlasted its hour after the day. */
  | { readonly action: "install"; readonly endsWork?: true };

interface Offer {
  readonly availableAt: number;
  /** The time since the offer, as far as Fox knows it. It never gets shorter. */
  readonly waited: number;
}

/** `watched` is the time since the last look, if Fox ran and the computer was awake. */
export function measureOffer(offer: Offer, now: number, watched: number | undefined): Offer {
  const known = offer.waited + Math.max(0, watched ?? 0);
  const byClock = now - offer.availableAt;
  const waited = byClock <= LONGEST_OFFER ? Math.max(known, byClock) : known;
  return { availableAt: now - waited, waited };
}

type Managed = AutoInstallInput["managed"];

const isHeldByPolicy = (managed: Managed, version: string) =>
  managed?.off === true || (managed?.holdVersion !== undefined && managed.holdVersion !== version);

export function isMandatory({
  now,
  availableAt,
  version,
  managed,
}: Pick<AutoInstallInput, "now" | "availableAt" | "version" | "managed">): boolean {
  return (
    now >= availableAt + MANDATORY_AFTER &&
    !isHeldByPolicy(managed, version) &&
    (managed?.window === undefined || nextWindowOpening(now, managed.window) === undefined)
  );
}

/** When a mandatory update stops waiting for running work. */
export const endsWorkAt = (availableAt: number) => availableAt + MANDATORY_AFTER + WORK_LIMIT;

export function evaluateAutoInstall(input: AutoInstallInput): AutoInstallDecision {
  const { now, idleSince, managed } = input;
  if (isHeldByPolicy(managed, input.version)) return { action: "wait" };
  if (managed?.window !== undefined) {
    const nextCheckAt = nextWindowOpening(now, managed.window);
    if (nextCheckAt !== undefined) return { action: "wait", nextCheckAt };
  }
  const requiredDeadline =
    input.requiredAt === undefined
      ? Infinity
      : Math.min(input.requiredAt + HOUR, input.installBy ?? Infinity);
  const mandatoryAt = input.availableAt + MANDATORY_AFTER;
  const postponeUntil =
    input.postponeUntil === undefined ? undefined : Math.min(input.postponeUntil, mandatoryAt);
  const startCountdownAt =
    input.requiredAt === undefined
      ? (postponeUntil ?? mandatoryAt)
      : Math.min(requiredDeadline - AUTO_INSTALL_COUNTDOWN, mandatoryAt);
  if (postponeUntil !== undefined && now < Math.min(postponeUntil, startCountdownAt)) {
    return { action: "wait", nextCheckAt: Math.min(postponeUntil, startCountdownAt) };
  }
  if (input.quitting) return { action: "install" };
  // A deadline that passed while nobody could see it still gives the whole countdown.
  if (input.countdownAt !== undefined || now >= startCountdownAt) {
    const installAt = input.countdownAt ?? now + AUTO_INSTALL_COUNTDOWN;
    if (now < installAt) return { action: "countdown", installAt };
    if (now >= endsWorkAt(input.availableAt)) return { action: "install", endsWork: true };
    return { action: input.runningWork === false ? "install" : "wait" };
  }
  if (input.preference !== "quit" && input.runningWork === false && idleSince !== undefined) {
    const awayAt = idleSince + AUTO_INSTALL_COUNTDOWN;
    if (now >= awayAt) return { action: "install" };
    return now >= awayAt - AWAY_NOTICE
      ? { action: "countdown", installAt: awayAt, away: true }
      : { action: "wait", nextCheckAt: Math.min(awayAt, startCountdownAt) };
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
  return Math.min(requested, availableAt + MANDATORY_AFTER);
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
