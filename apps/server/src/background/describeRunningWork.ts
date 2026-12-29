import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";

/** The blockers as a short English list, for logs, command output and older clients. */
export const describeRunningWork = (blockers: ReadonlyArray<RunningWork>) => {
  const named = blockers.filter(({ title }) => title !== "").map(({ title }) => `"${title}"`);
  if (named.length === 0) return "work Fox cannot name";
  const more = blockers.length - 3;
  return `${named.slice(0, 3).join(", ")}${named.length > 3 ? ` and ${more} more` : ""}`;
};
