import type { ProjectImportResult } from "./useProjectImport";

/** One line for all projects that failed for the same reason. */
export function importFailures(
  failed: ReadonlyArray<ProjectImportResult>,
  errorText: (cause: unknown) => string | null,
) {
  const lines = new Map<
    string,
    { titles: Array<string>; chatsOnly: boolean; reason: string | null }
  >();
  for (const { title, cause, created = false } of failed) {
    const reason = (cause == null ? null : errorText(cause))?.trim() || null;
    const key = `${created}:${reason ?? ""}`;
    const line = lines.get(key);
    if (line) line.titles.push(title);
    else lines.set(key, { titles: [title], chatsOnly: created, reason });
  }
  return [...lines.values()].map(({ titles, chatsOnly, reason }) => ({
    projects: titles.join(", "),
    chatsOnly,
    reason,
  }));
}
