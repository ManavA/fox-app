import { msg, useMessages } from "gt-react";
import type { DiagnosticLines } from "@t3tools/client-runtime/work-log/thread-diagnostics";

const errorLabel = msg("Error");
const warningLabel = msg("Warning");

export function useCommandDiagnosticLabels() {
  const messages = useMessages();
  const error = messages(errorLabel);
  const warning = messages(warningLabel);
  return { error, warning };
}

export function drawCommandDiagnosticRows(
  host: HTMLElement,
  diagnostics: DiagnosticLines | undefined,
  labels: ReturnType<typeof useCommandDiagnosticLabels>,
) {
  const root = host.shadowRoot;
  if (!root) return;
  for (const row of root.querySelectorAll("[data-command-diagnostic]")) {
    row.removeAttribute("data-command-diagnostic");
    if (row.hasAttribute("data-column-number")) row.removeAttribute("aria-description");
  }
  if (!diagnostics?.size) return;
  for (const row of root.querySelectorAll("[data-line], [data-column-number]")) {
    if (
      row.getAttribute("data-line-type") === "change-deletion" ||
      row.closest("[data-code][data-deletions]")
    ) {
      continue;
    }
    const severity = diagnostics.get(
      Number(row.getAttribute("data-line") ?? row.getAttribute("data-column-number")),
    );
    if (severity) {
      row.setAttribute("data-command-diagnostic", severity);
      if (row.hasAttribute("data-column-number"))
        row.setAttribute("aria-description", labels[severity]);
    }
  }
}
