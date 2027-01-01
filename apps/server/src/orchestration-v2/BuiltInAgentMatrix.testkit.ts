import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";

export const supervised = "approval-required";
const edits = "auto-accept-edits";
const auto = "auto";
export const full = "full-access";
const unavailable = undefined;

// Each row describes the fake snapshot and the policy delivered to the adapter.
// Keep the expected cells explicit so the fallback is tested independently of the advertisement.
type MatrixRow = {
  readonly driver: string;
  readonly variant?: string;
  readonly advertised: ReadonlyArray<RuntimeMode> | undefined;
  readonly resolved: Record<RuntimeMode, RuntimeMode | undefined>;
};
const allModes: MatrixRow["resolved"] = {
  [supervised]: supervised,
  [edits]: edits,
  [auto]: auto,
  [full]: full,
};
export const builtInAgentMatrix: ReadonlyArray<MatrixRow> = [
  { driver: "codex", advertised: undefined, resolved: allModes },
  { driver: "claudeAgent", advertised: undefined, resolved: allModes },
  {
    driver: "cursor",
    advertised: [auto, full],
    resolved: { [supervised]: unavailable, [edits]: unavailable, [auto]: auto, [full]: full },
  },
  {
    driver: "fx",
    advertised: [supervised, auto, full],
    resolved: { [supervised]: supervised, [edits]: supervised, [auto]: auto, [full]: full },
  },
  { driver: "opencode", advertised: [supervised, edits, auto, full], resolved: allModes },
  { driver: "githubCopilot", advertised: [supervised, edits, auto, full], resolved: allModes },
  {
    driver: "antigravity",
    advertised: [supervised, edits, full],
    resolved: { [supervised]: supervised, [edits]: edits, [auto]: supervised, [full]: full },
  },
  {
    driver: "kiro",
    advertised: [supervised, full],
    resolved: { [supervised]: supervised, [edits]: supervised, [auto]: supervised, [full]: full },
  },
  {
    driver: "pi",
    advertised: [supervised, edits, full],
    resolved: { [supervised]: supervised, [edits]: edits, [auto]: supervised, [full]: full },
  },
  {
    driver: "muse",
    advertised: [supervised, auto, full],
    resolved: { [supervised]: supervised, [edits]: supervised, [auto]: auto, [full]: full },
  },
  {
    driver: "acpRegistry",
    advertised: [full],
    resolved: {
      [supervised]: unavailable,
      [edits]: unavailable,
      [auto]: unavailable,
      [full]: full,
    },
  },
  {
    driver: "acpRegistry",
    variant: "dsh",
    advertised: [supervised, edits, full],
    resolved: { [supervised]: supervised, [edits]: edits, [auto]: supervised, [full]: full },
  },
  {
    driver: "fx",
    variant: "without-native-full-access",
    advertised: [supervised, auto],
    resolved: { [supervised]: supervised, [edits]: supervised, [auto]: auto, [full]: supervised },
  },
];

export const matrixInstanceId = (row: MatrixRow) =>
  ProviderInstanceId.make(`matrix-${row.driver}${row.variant ? `-${row.variant}` : ""}`);
