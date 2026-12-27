import type {
  ComputerControlStatus,
  ComputerPermissionId,
  DesktopComputerSetup,
} from "@t3tools/contracts/computerControl";

export const COMPUTER_SETUP_STEPS = [
  "approve",
  "accessibility",
  "screen_recording",
  "input",
  "microphone",
  "notifications",
  "test",
] as const;
export type ComputerSetupStep = (typeof COMPUTER_SETUP_STEPS)[number];

export interface ComputerSetupState {
  readonly status: Pick<ComputerControlStatus, "approved" | "permissions" | "platform">;
  readonly computer: Pick<DesktopComputerSetup, "microphone"> | null;
  /** The person chose a place for dictation, so Fox needs the microphone. */
  readonly dictation: boolean;
  /** A test notification was seen. Fox's own setting says nothing about the system. */
  readonly notified: boolean;
  readonly tested: boolean;
}

const PERMISSIONS: ReadonlySet<ComputerSetupStep> = new Set([
  "accessibility",
  "screen_recording",
  "input",
]);
export const isPermissionStep = (step: ComputerSetupStep): step is ComputerPermissionId =>
  PERMISSIONS.has(step);

export function isComputerSetupStepDone(step: ComputerSetupStep, state: ComputerSetupState) {
  switch (step) {
    case "approve":
      return state.status.approved;
    case "microphone":
      return state.computer?.microphone === "granted";
    case "notifications":
      return state.notified;
    case "test":
      return state.tested;
    default:
      return state.status.permissions.some(({ id, granted }) => id === step && granted);
  }
}

/** The steps for this computer in the order a person meets them. */
export function computerSetupSteps({
  status,
  dictation,
}: Pick<ComputerSetupState, "status" | "dictation">): ReadonlyArray<ComputerSetupStep> {
  return [
    "approve",
    ...status.permissions.map(({ id }) => id),
    // Only macOS keeps its own list of apps that may listen.
    ...(dictation && status.platform === "darwin" ? (["microphone"] as const) : []),
    "notifications",
    "test",
  ];
}

/** Reading a window's title needs what agents need for it. */
const canTest = (state: ComputerSetupState) =>
  state.status.approved &&
  state.status.permissions.some(({ id, granted }) => id === "accessibility" && granted);

/** The first step after `after` that is left to do, or null at the end. */
export function nextComputerSetupStep(
  state: ComputerSetupState,
  after?: ComputerSetupStep,
): ComputerSetupStep | null {
  const steps = computerSetupSteps(state);
  const from = after === undefined ? 0 : steps.indexOf(after) + 1;
  return (
    steps
      .slice(from)
      .find(
        (step) => !isComputerSetupStepDone(step, state) && (step !== "test" || canTest(state)),
      ) ?? null
  );
}

export const mustMoveFox = (computer: Pick<DesktopComputerSetup, "location"> | null) =>
  computer !== null &&
  (computer.location === "disk-image" ||
    computer.location === "temporary" ||
    computer.location === "downloads");

export type ComputerSetupTrouble = "managed" | "old-copy" | "not-listed" | "restart";

/** What usually keeps a switch from counting, the likeliest first. */
export function computerSetupTroubles({
  computer,
  restarted,
}: {
  readonly computer: Pick<DesktopComputerSetup, "managed" | "otherCopies"> | null;
  /** Fox has started again since this step was opened. */
  readonly restarted: boolean;
}): ReadonlyArray<ComputerSetupTrouble> {
  const managed = computer?.managed ? (["managed"] as const) : [];
  // The switch is on and a new process still may not: it belongs to another copy or signature.
  if (restarted) return [...managed, "old-copy", "not-listed"];
  return computer && computer.otherCopies.length > 0
    ? [...managed, "old-copy", "not-listed", "restart"]
    : [...managed, "not-listed", "restart", "old-copy"];
}
