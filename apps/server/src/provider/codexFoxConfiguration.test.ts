import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";
import { readCodexFoxConfiguration } from "./codexFoxConfiguration.ts";

it.effect("reads Fox MCP and plugin switches from Codex's selected profile", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDirectory = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(homeDirectory, "config.toml"),
      `
profile = "work"

[mcp_servers.foxdb]
command = "fox"
args = ["mcp"]

[plugins."fox-dev@fox-dev"]
enabled = false

[profiles.work.mcp_servers.foxdb]
enabled = false

[profiles.work.plugins."fox-dev@fox-dev"]
enabled = true
`,
    );
    expect(yield* readCodexFoxConfiguration({ homeDirectory })).toEqual({
      foxdb: true,
      foxdbDisabled: true,
      foxDev: true,
      foxDevDisabled: false,
    });
    yield* fs.writeFileString(
      path.join(homeDirectory, "personal.config.toml"),
      '[plugins."fox-dev@fox-dev"]\nenabled = true',
    );
    expect(yield* readCodexFoxConfiguration({ homeDirectory, profile: "personal" })).toEqual({
      foxdb: true,
      foxdbDisabled: false,
      foxDev: true,
      foxDevDisabled: false,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
