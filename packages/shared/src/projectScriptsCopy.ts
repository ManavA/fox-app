import type { ProjectScript } from "@t3tools/contracts/project";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** @public */
export function projectScriptMenuLabel(script: ProjectScript, resolve: M = mSource): string {
  const name = script.name;
  if (script.runOnWorktreeCreate && script.runOnSettle) {
    return resolve(msg`${{ name }} (setup, when done)`);
  }
  if (script.runOnWorktreeCreate) return resolve(msg`${{ name }} (setup)`);
  if (script.runOnSettle) return resolve(msg`${{ name }} (when done)`);
  return name;
}
