import type { CheckCallersResult } from "@t3tools/contracts/project";

export const emptyFoxCheck = (status: CheckCallersResult["status"]): CheckCallersResult => ({
  status,
  callers: [],
  omitted: 0,
});

export function parseFoxCheck(
  code: number | null,
  stdout: string,
  stderr: string,
): CheckCallersResult {
  const [summary, ...lines] = stdout.split(/\r?\n/u);
  if (
    code === 0 &&
    /^fox check: ok; (?:the diff changes no function signature|the changed definitions have no certain callers|all \d+ certain callers of the changed definitions are in the diff)$/u.test(
      summary ?? "",
    )
  ) {
    return emptyFoxCheck("clean");
  }
  if (
    code === 1 &&
    /^fox: (?:project not indexed;|no store yet\b|.+ is a linked worktree; fox indexes .+ only, so run fox check there)/u.test(
      stderr,
    )
  ) {
    return emptyFoxCheck("unindexed");
  }
  const counts =
    /^fox check: (\d+) of (\d+) certain callers of the changed definitions are not in the diff$/u.exec(
      summary ?? "",
    );
  const missed = Number(counts?.[1]);
  const certain = Number(counts?.[2]);
  if (
    code !== 3 ||
    !Number.isSafeInteger(missed) ||
    !Number.isSafeInteger(certain) ||
    missed < 1 ||
    missed > certain
  ) {
    return emptyFoxCheck("error");
  }

  const callers: CheckCallersResult["callers"][number][] = [];
  let omitted = 0;
  for (const text of lines) {
    if (text.startsWith("guessed callers not in the diff")) break;
    if (text === "" || text.startsWith("changed: ")) continue;
    const cap = /^  \+(\d+) more$/u.exec(text);
    if (cap) {
      if (omitted > 0) return emptyFoxCheck("error");
      omitted = Number(cap[1]);
      continue;
    }
    const row = /^  (.+):(\d+) (.+?) calls (.+)$/u.exec(text);
    const line = Number(row?.[2]);
    if (!row?.[1] || !row[3] || !row[4] || !Number.isSafeInteger(line) || line < 1 || omitted > 0) {
      return emptyFoxCheck("error");
    }
    callers.push({
      path: row[1],
      line,
      caller: row[3].replace(/ c:[\da-f]+$/u, ""),
      target: row[4],
    });
  }
  if (callers.length === 0 || callers.length + omitted !== missed) return emptyFoxCheck("error");
  return { status: "misses", callers, omitted };
}
