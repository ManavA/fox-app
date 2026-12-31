import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import { msg } from "gt-react";

type Support = ExecutionEnvironmentCapabilities["terminalHost"];

const REASONS: Record<Exclude<NonNullable<Support>, "available">, string> = {
  windows: msg("Not available on Windows."),
  "old-linux": msg("Needs Linux 6.5 or later."),
  restricted: msg(
    "Not available because Fox itself runs restricted here, for example in a container.",
  ),
  missing: msg("This installation of Fox does not include the program that keeps terminals."),
};
const OLDER_SERVER = msg("Update Fox on this computer to use this.");
const SEVERAL = msg("Not available on the selected computers.");

/** Whether the terminal host runs on any of these machines, why not, and on which it does not. */
export function terminalHostUse(
  machines: ReadonlyArray<{ readonly label: string; readonly support: Support }>,
) {
  const reasons = new Set<string>();
  const without: string[] = [];
  for (const { label, support } of machines) {
    if (support === "available") continue;
    reasons.add(support === undefined ? OLDER_SERVER : REASONS[support]);
    without.push(label);
  }
  const canUse = without.length < machines.length;
  const [reason] = reasons;
  return { canUse, without, reason: canUse ? undefined : reasons.size > 1 ? SEVERAL : reason };
}
