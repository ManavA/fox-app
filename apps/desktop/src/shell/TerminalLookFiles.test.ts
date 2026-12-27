import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readInstalledGhosttyLook } from "./TerminalLookFiles.ts";

const withHome = (platform: NodeJS.Platform, files: Record<string, string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fox-terminal-look-" });
    for (const [name, text] of Object.entries(files)) {
      const filePath = path.join(home, name);
      yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
      yield* fileSystem.writeFileString(filePath, text);
    }
    return yield* readInstalledGhosttyLook.pipe(
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { XDG_DATA_DIRS: path.join(home, "share") }),
    );
  });

describe("readInstalledGhosttyLook", () => {
  it.layer(NodeServices.layer)("files", (it) => {
    it.effect("finds nothing without a config file", () =>
      Effect.gen(function* () {
        expect(yield* withHome("linux", { ".config/ghostty/config": "\n" })).toBeNull();
      }),
    );

    it.effect("reads relative includes and an installed theme", () =>
      Effect.gen(function* () {
        const look = yield* withHome("linux", {
          ".config/ghostty/config.ghostty": "theme = Night\nconfig-file = parts/font",
          ".config/ghostty/parts/font": "font-size = 12",
          "share/ghostty/themes/Night": "background = #101010",
        });
        expect(look).toMatchObject({ name: "Night", fontSize: 16, missing: [] });
        expect(look!.dark!.background).toBe("#101010");
      }),
    );

    it.effect("lets the macOS settings folder override ~/.config", () =>
      Effect.gen(function* () {
        const look = yield* withHome("darwin", {
          ".config/ghostty/config": "background = #111111\nfont-size = 13",
          "Library/Application Support/com.mitchellh.ghostty/config": "background = #222222",
        });
        expect(look).toMatchObject({ dark: { background: "#222222" }, fontSize: 13 });
      }),
    );
  });
});
