import * as Effect from "effect/Effect";

/**
 * Tells a Codex process which folder with Fox skills to use, or none. It has one list for all its
 * threads, so the latest thread decides. Codex before 0.176 has no such list.
 */
export const makeCodexFoxSkills = <E>(
  setRoots: (extraRoots: ReadonlyArray<string>) => Effect.Effect<unknown, E>,
) => {
  let current: string | undefined;
  return (folder: string | undefined) =>
    folder === current
      ? Effect.void
      : setRoots(folder === undefined ? [] : [folder]).pipe(
          Effect.andThen(Effect.sync(() => (current = folder))),
          Effect.timeout("5 seconds"),
          Effect.catch(() => Effect.logWarning("Codex did not take the change to Fox skills.")),
          Effect.asVoid,
        );
};
