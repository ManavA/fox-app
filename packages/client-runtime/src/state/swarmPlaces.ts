import type { SwarmPlace, SwarmWorker } from "@t3tools/contracts/swarm";
import { msg, type M } from "gt-i18n";

const GIGABYTE = 1024 ** 3;

function placeText({ label, state, detail, used, limit, memoryFree }: SwarmPlace, m: M): string {
  switch (state) {
    case "chosen":
    case "passed":
    case "full":
      if (used === undefined || limit === undefined) return label;
      return memoryFree === undefined
        ? m(msg`${{ label }}: ${{ used }} of ${{ limit }} places used`)
        : m(
            msg`${{ label }}: ${{ used }} of ${{ limit }} places used, ${{
              memory: Math.floor(memoryFree / GIGABYTE),
            }} GB free`,
          );
    case "memory":
      return m(msg`${{ label }}: not enough memory`);
    case "system":
      return m(msg`${{ label }}: the worker needs another system`);
    case "unreachable":
      return m(msg`${{ label }}: off or not reachable`);
    case "no_project":
      return m(msg`${{ label }}: no project with this Git repository`);
    case "closed":
      return m(msg`${{ label }}: takes no work from this computer`);
    case "update":
      return m(msg`${{ label }}: update Fox on ${{ computer: detail ?? label }}`);
    case "other":
      return detail === undefined ? label : `${label}: ${detail}`;
  }
}

/**
 * Where a worker runs, or why it still waits. `details` tells what Fox found on each computer.
 * Null when Fox had no choice to make.
 */
export function swarmPlaceText(
  { state, places = [] }: Pick<SwarmWorker, "state" | "places">,
  m: M,
): { readonly where: string; readonly details: string | null } | null {
  if (places.length === 0) return null;
  const found = places.map((place) => placeText(place, m)).join(". ");
  if (state === "queued") return { where: m(msg`Waiting. ${{ reasons: found }}`), details: null };
  const chosen = places.find((place) => place.state === "chosen");
  return chosen === undefined ? null : { where: chosen.label, details: found };
}
