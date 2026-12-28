/** Puts `restored` back where it was in `before`, among whatever `current` still holds or gained. */
export function restoreOrder<T>(
  before: readonly T[],
  current: readonly T[],
  restored: readonly T[],
): T[] {
  const kept = before.filter((entry) => current.includes(entry) || restored.includes(entry));
  return [...kept, ...current.filter((entry) => !before.includes(entry))];
}
