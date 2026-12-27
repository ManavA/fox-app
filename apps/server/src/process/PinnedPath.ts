const pinned = new WeakMap<
  NodeJS.ProcessEnv,
  { readonly delimiter: string; readonly directories: ReadonlyArray<string> }
>();

/** Puts `directory` first on PATH, now and after each `restorePinnedPath`. */
export function pinPath(env: NodeJS.ProcessEnv, directory: string, delimiter = ":"): void {
  const others = pinned.get(env)?.directories.filter((entry) => entry !== directory) ?? [];
  pinned.set(env, { delimiter, directories: [directory, ...others] });
  restorePinnedPath(env);
}

/** Call after replacing PATH with a login shell's: that one lacks the pinned folders. */
export function restorePinnedPath(env: NodeJS.ProcessEnv): void {
  const pins = pinned.get(env);
  if (pins === undefined) return;
  const others = (env.PATH ?? "")
    .split(pins.delimiter)
    .filter((entry) => entry !== "" && !pins.directories.includes(entry));
  env.PATH = [...pins.directories, ...others].join(pins.delimiter);
}
