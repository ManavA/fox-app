interface FamilyVersion {
  readonly id: string;
  readonly wins: readonly string[];
  readonly uses: number;
}

export function selectFamilyParent<T extends FamilyVersion>(
  versions: readonly T[],
  tasks: readonly string[],
): T | undefined {
  const eligible = new Set(tasks);
  const priority = (version: T) =>
    (1 + version.wins.filter((id) => eligible.has(id)).length) / (1 + version.uses);
  return versions.toSorted((a, b) => priority(b) - priority(a))[0];
}

export function familyMembers(versions: readonly FamilyVersion[]) {
  const ranked = versions.toSorted((a, b) => b.wins.length - a.wins.length || a.uses - b.uses);
  const covered = new Set<string>();
  const retained: string[] = [];
  for (const version of ranked) {
    if (retained.length === 8) break;
    if (version.wins.every((task) => covered.has(task))) continue;
    retained.push(version.id);
    for (const task of version.wins) covered.add(task);
  }
  return retained;
}

function changedRule(base: string[], updated: string[]) {
  let start = 0;
  while (start < base.length && start < updated.length && base[start] === updated[start]) start++;
  let end = base.length;
  let replacementEnd = updated.length;
  while (end > start && replacementEnd > start && base[end - 1] === updated[replacementEnd - 1]) {
    end--;
    replacementEnd--;
  }
  if (start === end && start === replacementEnd) return;
  if (end - start > 1 || replacementEnd - start > 1) return;
  return { start, end, replacement: updated.slice(start, replacementEnd) };
}

export const changesOneRule = (before: string, after: string) =>
  changedRule(before.trim().split(/\r?\n/u), after.trim().split(/\r?\n/u)) !== undefined;

/** What a person reads before they accept a change. */
export function changedLines(before: string, after: string) {
  const lines = (text: string) => text.split(/\r?\n/u).map((line) => line.trim());
  const only = (text: string, other: string) => {
    const known = new Set(lines(other));
    return lines(text)
      .filter((line) => line !== "" && !known.has(line))
      .join("\n");
  };
  return { removed: only(before, after), added: only(after, before) };
}

export function mergeRules(base: string, left: string, right: string) {
  const rules = base.split(/\r?\n/u);
  const changes = [
    changedRule(rules, left.split(/\r?\n/u)),
    changedRule(rules, right.split(/\r?\n/u)),
  ];
  const [first, second] = changes;
  if (!first || !second || first.start === second.start) return;
  for (const { start, end, replacement } of [first, second].sort((a, b) => b.start - a.start)) {
    rules.splice(start, end - start, ...replacement);
  }
  return rules.join("\n");
}
