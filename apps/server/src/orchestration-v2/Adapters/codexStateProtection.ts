import { SESSION_BIN_DIRECTORY } from "@t3tools/shared/foxCommand";
import { foxFilesGuard } from "@t3tools/provider-core/server/foxFiles";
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
  const { baseDir, real, isWithin, canWriteIn } = yield* foxFilesGuard(input.baseDir);
  const stateDir = yield* real(input.stateDir);
  const codexHome = input.codexHome === undefined ? undefined : yield* real(input.codexHome);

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

  const filesystem: Record<string, "read" | "deny"> = {
    [baseDir]: "read",
    ...Object.fromEntries([...hidden].map((entry) => [entry, "deny" as const])),
  };

  return {
    config: {
      [`permissions.${CODEX_WORKSPACE_PROFILE}` as const]: { extends: ":workspace", filesystem },
      [`permissions.${CODEX_READ_ONLY_PROFILE}` as const]: { extends: ":read-only", filesystem },
    } as const,
    canWriteIn,
  };
});
export type CodexStateProtection = Effect.Success<ReturnType<typeof codexStateProtection>>;

/** The read-only profile as arguments of `codex exec`. A `--sandbox` flag would win over it. */
export const codexReadOnlyProfileArgs = ({ config }: Pick<CodexStateProtection, "config">) => {
  const { extends: base, filesystem } = config[`permissions.${CODEX_READ_ONLY_PROFILE}`];
  const rules = Object.entries(filesystem).map(
    ([entry, access]) => `${JSON.stringify(entry)}="${access}"`,
  );
  return [
    "--config",
    `permissions.${CODEX_READ_ONLY_PROFILE}={extends="${base}",filesystem={${rules.join(",")}}}`,
    "--config",
    `default_permissions="${CODEX_READ_ONLY_PROFILE}"`,
  ];
};
