import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";
import { readClaudeFoxConfiguration } from "./claudeFoxConfiguration.ts";

it.effect("distinguishes native Claude Fox registrations from plugin opt-outs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configDir = yield* fs.makeTempDirectoryScoped();
    const cwd = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(configDir, "settings.json"),
      '{"enabledPlugins":{"foxdb@foxdb":false,"fox-dev@fox-dev":true}}',
    );
    yield* fs.makeDirectory(path.join(cwd, ".claude"));
    yield* fs.makeDirectory(path.join(cwd, ".git"));
    yield* fs.writeFileString(
      path.join(cwd, ".claude", "settings.local.json"),
      '{"enabledPlugins":{"fox-dev@fox-dev":false}}',
    );
    expect(yield* readClaudeFoxConfiguration({ configDir, cwd, listed: false })).toEqual({
      foxdb: true,
      foxdbDisabled: true,
      foxDev: true,
      foxDevDisabled: true,
      skillPacks: [],
    });
    expect(
      (yield* readClaudeFoxConfiguration({ configDir, cwd, listed: true })).foxdbDisabled,
    ).toBe(false);
    yield* fs.writeFileString(
      path.join(cwd, ".mcp.json"),
      '{"mcpServers":{"foxdb":{"command":"fox","args":["mcp"]}}}',
    );
    expect(
      (yield* readClaudeFoxConfiguration({ configDir, cwd, listed: false })).foxdbDisabled,
    ).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
