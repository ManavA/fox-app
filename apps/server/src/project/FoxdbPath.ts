const firstDirectories = new WeakMap<NodeJS.ProcessEnv, string>();

/** Puts `directory` first on PATH, now and after each `restoreFoxdbPath`. */
export function pinFoxdbPath(env: NodeJS.ProcessEnv, directory: string): void {
  firstDirectories.set(env, directory);
  restoreFoxdbPath(env);
}

/** Call after replacing PATH with a login shell's: that one lacks the pinned folder. */
export function restoreFoxdbPath(env: NodeJS.ProcessEnv): void {
  const first = firstDirectories.get(env);
  if (first === undefined) return;
  const others = (env.PATH ?? "").split(":").filter((entry) => entry !== "" && entry !== first);
  env.PATH = [first, ...others].join(":");
}
