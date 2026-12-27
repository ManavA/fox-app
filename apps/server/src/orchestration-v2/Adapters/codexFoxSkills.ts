import * as Effect from "effect/Effect";

/**
 * Tells a Codex process which folders with Fox and saved skills to use. It has one list for all its
 * threads, so the latest thread decides. Codex before 0.176 has no such list.
 */
export const makeCodexFoxSkills = <E>(
  setRoots: (extraRoots: ReadonlyArray<string>) => Effect.Effect<unknown, E>,
) => {
  let current: ReadonlyArray<string> = [];
  return (folders: ReadonlyArray<string>) =>
    folders.length === current.length && folders.every((folder, index) => folder === current[index])
      ? Effect.void
      : setRoots(folders).pipe(
          Effect.andThen(Effect.sync(() => (current = folders))),
          Effect.timeout("5 seconds"),
          Effect.catch(() => Effect.logWarning("Codex did not take the change to Fox skills.")),
          Effect.asVoid,
        );
};
