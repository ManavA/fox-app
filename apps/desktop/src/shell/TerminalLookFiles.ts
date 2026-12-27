import type { TerminalLook } from "@t3tools/contracts/terminalLook";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readGhosttyLook, type GhosttyConfigFile } from "@t3tools/shared/terminalLook";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const MAX_CONFIG_BYTES = 256 * 1024;

const make = Effect.fn("desktop.terminalLook.make")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  const readText = Effect.fn("desktop.terminalLook.readText")(
    function* (filePath: string) {
      const info = yield* fileSystem.stat(filePath);
      if (info.type !== "File" || Number(info.size) > MAX_CONFIG_BYTES) return null;
      return yield* fileSystem.readFileString(filePath);
    },
    Effect.orElseSucceed(() => null),
  );
  const readFirst = Effect.fn("desktop.terminalLook.readFirst")(function* (
    paths: ReadonlyArray<string>,
  ) {
    for (const filePath of paths) {
      const text = yield* readText(filePath);
      if (text !== null) return text;
    }
    return null;
  });

  const expandHome = (filePath: string) =>
    filePath.startsWith("~/") ? path.join(home, filePath.slice(2)) : filePath;
  const configHome = path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "ghostty");
  const supportHome = path.join(home, "Library", "Application Support", "com.mitchellh.ghostty");
  const dataDirectories = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":");
  const resources = [
    ...(env.GHOSTTY_RESOURCES_DIR ? [env.GHOSTTY_RESOURCES_DIR] : []),
    ...(platform === "darwin"
      ? ["/Applications", path.join(home, "Applications")].map((applications) =>
          path.join(applications, "Ghostty.app", "Contents", "Resources", "ghostty"),
        )
      : [path.join(home, ".local", "share"), ...dataDirectories, "/snap/ghostty/current/share"].map(
          (directory) => path.join(directory, "ghostty"),
        )),
  ];

  const parse = (configs: ReadonlyArray<GhosttyConfigFile>) =>
    Effect.promise(() =>
      readGhosttyLook(
        configs,
        {
          read: async (filePath, from) => {
            const resolved = path.resolve(path.dirname(from), expandHome(filePath));
            const text = await runPromise(readText(resolved));
            return text === null ? null : { path: resolved, text };
          },
          readTheme: (name) => {
            const theme = expandHome(name);
            if (path.isAbsolute(theme)) return runPromise(readText(theme));
            if (path.basename(theme) !== theme) return Promise.resolve(null);
            return runPromise(
              readFirst([configHome, ...resources].map((root) => path.join(root, "themes", theme))),
            );
          },
        },
        // Ghostty draws a point as one pixel on macOS and at 96 DPI elsewhere.
        platform === "darwin" ? 1 : 96 / 72,
      ),
    );

  const readInstalled = Effect.gen(function* () {
    const configs: GhosttyConfigFile[] = [];
    for (const directory of platform === "darwin" ? [configHome, supportHome] : [configHome]) {
      for (const name of ["config", "config.ghostty"]) {
        const filePath = path.join(directory, name);
        const text = yield* readText(filePath);
        if (text !== null && text.trim() !== "") configs.push({ path: filePath, text });
      }
    }
    return configs.length === 0 ? null : yield* parse(configs);
  });
  return { parse, readInstalled };
});

/** The look of the Ghostty on this computer, or null when it has no config file. */
export const readInstalledGhosttyLook: Effect.Effect<
  TerminalLook | null,
  never,
  FileSystem.FileSystem | Path.Path
> = make().pipe(Effect.flatMap((files) => files.readInstalled));

/** The look of a Ghostty config the person picked, with the files and themes it names. */
export const readPickedGhosttyLook = (config: GhosttyConfigFile) =>
  make().pipe(Effect.flatMap((files) => files.parse([config])));
