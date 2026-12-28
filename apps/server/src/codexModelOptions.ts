import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  getModelSelectionBooleanOptionValue,
  getModelSelectionStringOptionValue,
} from "@t3tools/shared/model";

export const DEFAULT_CODEX_SERVICE_TIER = "default";

export function getCodexServiceTierOptionValue(
  modelSelection: ModelSelection | null | undefined,
): string | undefined {
  return (
    getModelSelectionStringOptionValue(modelSelection, "serviceTier") ??
    (getModelSelectionBooleanOptionValue(modelSelection, "fastMode") === true ? "fast" : undefined)
  );
}

export function codexTerminalModelArgs(
  selection: ModelSelection | undefined,
  effort = getModelSelectionStringOptionValue(selection, "reasoningEffort") ?? "medium",
): string[] {
  return [
    "--model",
    selection?.model ?? DEFAULT_MODEL,
    "-c",
    `model_reasoning_effort=${JSON.stringify(effort)}`,
    "-c",
    `service_tier=${JSON.stringify(getCodexServiceTierOptionValue(selection) ?? DEFAULT_CODEX_SERVICE_TIER)}`,
  ];
}
