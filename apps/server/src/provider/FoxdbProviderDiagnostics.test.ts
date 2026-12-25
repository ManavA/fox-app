import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";
import { diagnoseFoxProviders } from "./FoxdbProviderDiagnostics.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

it.effect("reports FoxDB twice only for an agent that loads its own copy beside the app's", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const claudeHome = path.join(home, ".claude");
    yield* fs.makeDirectory(claudeHome);
    yield* fs.writeFileString(
      path.join(claudeHome, "settings.json"),
      '{"enabledPlugins":{"foxdb@foxdb":true}}',
    );
    const diagnose = (enabled: boolean) =>
      diagnoseFoxProviders({
        settings: decodeSettings({
          mcpServers: {
            foxdb: { enabled, transport: { type: "stdio", command: "fox", args: ["mcp"] } },
          },
        }),
        projectId: ProjectId.make("project"),
        thread: null,
        cwd: home,
        hasFox: true,
      }).pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Environment, {
          CLAUDE_CONFIG_DIR: claudeHome,
          CODEX_HOME: path.join(home, ".codex"),
        }),
      );

    expect(yield* diagnose(true)).toMatchObject({ claudeMcp: "duplicate", codexMcp: "configured" });
    expect(yield* diagnose(false)).toMatchObject({ claudeMcp: "configured", codexMcp: "disabled" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
