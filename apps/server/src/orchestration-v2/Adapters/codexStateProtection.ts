import { SESSION_BIN_DIRECTORY } from "@t3tools/shared/foxCommand";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** What a command of an agent reads in the state folder. All else there is hidden from it. */
const READABLE = [
  "attachments",
  "browser-artifacts",
  "fox-skills",
  "saved-skills",
  SESSION_BIN_DIRECTORY,
  "device/bin",
];
/** Hidden also when they appear after the thread was loaded. */
const HIDDEN = [
  "connection-catalog.json",
  "debug",
  "logs",
  "secrets",
  "server-browser",
  "server-owner.sqlite",
  "server-runtime.json",
  "settings.json",
  "statev2.sqlite",
  "statev2.sqlite-shm",
  "statev2.sqlite-wal",
  "terminal-host",
];
const PRIVATE_IN_CODEX_HOME = ["auth.json", ".credentials.json"];
/** Folders of Fox whose children each belong to one agent. */
const AGENT_FOLDERS = ["worktrees", "scratch"];

export const CODEX_WORKSPACE_PROFILE = "fox-workspace";
export const CODEX_READ_ONLY_PROFILE = "fox-read-only";

/**
 * Keeps a limited Codex agent out of Fox's own files, also when its project contains them. Codex
 * merges `config` into the thread's; see docs/internals/21_state-folder.md.
 */
export const codexStateProtection = Effect.fn("codexStateProtection")(function* (input: {
  readonly baseDir: string;
  readonly stateDir: string;
  readonly codexHome?: string | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = (folder: string) =>
    fs.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));
  const baseDir = yield* real(input.baseDir);
  const stateDir = yield* real(input.stateDir);
  const codexHome = input.codexHome === undefined ? undefined : yield* real(input.codexHome);

  const isWithin = (folder: string, root: string) => {
    const relative = path.relative(root, folder);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };

  const readable = READABLE.map((name) => path.join(stateDir, name));
  if (codexHome !== undefined && isWithin(codexHome, stateDir)) readable.push(codexHome);
  const hidden = new Set(HIDDEN.map((name) => path.join(stateDir, name)));
  // On Linux, Codex cannot make a folder readable again inside a hidden one.
  const hideOthers = (folder: string): Effect.Effect<void> =>
    fs.readDirectory(folder).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.flatMap(
        Effect.forEach((name) => {
          const entry = path.join(folder, name);
          if (readable.includes(entry)) return Effect.void;
          if (readable.some((open) => isWithin(open, entry))) return hideOthers(entry);
          return Effect.sync(() => hidden.add(entry));
        }),
      ),
      Effect.asVoid,
    );
  yield* hideOthers(stateDir);
  if (codexHome !== undefined && isWithin(codexHome, stateDir)) {
    for (const name of PRIVATE_IN_CODEX_HOME) hidden.add(path.join(codexHome, name));
  }

  /** Links on the way to Fox's files. Who can replace one decides where Fox looks next time. */
  const links: string[] = [];
  for (
    let entry = path.resolve(input.baseDir);
    path.dirname(entry) !== entry;
    entry = path.dirname(entry)
  ) {
    const place = path.join(yield* real(path.dirname(entry)), path.basename(entry));
    if ((yield* real(entry)) !== place) links.push(place);
  }

  const filesystem: Record<string, "read" | "deny"> = {
    [baseDir]: "read",
    ...Object.fromEntries([...hidden].map((entry) => [entry, "deny" as const])),
  };

  /**
   * Whether an agent may write in these folders and still not in Fox's files. `guardsInside` tells
   * that this Codex can protect a folder inside one that is writable.
   */
  const canWriteIn = Effect.fnUntraced(function* (
    folders: ReadonlyArray<string>,
    guardsInside: boolean,
  ) {
    for (const folder of folders) {
      const root = yield* real(folder);
      if (isWithin(root, baseDir)) {
        const inside = path.relative(baseDir, root).split(path.sep);
        if (!AGENT_FOLDERS.includes(inside[0]!) || inside.length < 2) return false;
      }
      // One level only: a command could rename a folder on the way.
      if (isWithin(baseDir, root) && !(guardsInside && path.dirname(baseDir) === root)) {
        return false;
      }
      if (links.some((link) => isWithin(link, root))) return false;
    }
    return true;
  });

  return {
    config: {
      [`permissions.${CODEX_WORKSPACE_PROFILE}` as const]: { extends: ":workspace", filesystem },
      [`permissions.${CODEX_READ_ONLY_PROFILE}` as const]: { extends: ":read-only", filesystem },
    } as const,
    canWriteIn,
  };
});
export type CodexStateProtection = Effect.Success<ReturnType<typeof codexStateProtection>>;
