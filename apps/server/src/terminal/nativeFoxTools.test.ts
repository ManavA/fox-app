import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";
import { mergeNativeClaudeArgs, prepareNativeFoxTools } from "./nativeFoxTools.ts";

it.layer(NodeServices.layer)("native Fox tools", (it) => {
  it.effect("loads an exact-session reporter in OpenCode's older terminal client", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const patch = path.join(directory, "native");
      const launch = yield* prepareNativeFoxTools(
        "opencode",
        {},
        {
          OPENCODE_CONFIG_CONTENT: '{"plugin":["existing"]}',
        },
        patch,
        false,
        { cwd: directory, path: path.join(directory, "session") },
      );
      expect(launch.env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
      const config = launch.env.OPENCODE_TUI_CONFIG;
      expect(config).toBe(patch);
      expect(JSON.parse(yield* fs.readFileString(patch))).toMatchObject({
        plugin: [expect.stringMatching(/^file:.*native\.mjs$/u)],
      });
      const module = yield* fs.readFileString(`${patch}.mjs`);
      const url = `data:text/javascript,${encodeURIComponent(module)}`;
      const { default: reporter } = yield* Effect.promise(() => import(/* @vite-ignore */ url));
      let route = { name: "session", params: { sessionID: "ses_first" } };
      let onFrame = () => {};
      yield* Effect.promise(() =>
        reporter.tui({
          route: {
            get current() {
              return route;
            },
          },
          state: { session: { get: () => ({ directory }) } },
          renderer: {
            addPostProcessFn: (callback: () => void) => {
              onFrame = callback;
            },
            removePostProcessFn: () => {},
          },
          lifecycle: { onDispose: () => {} },
        }),
      );

      const report = path.join(directory, "session");
      expect(yield* fs.readFileString(report)).toBe("ses_first");
      route = { name: "session", params: { sessionID: "ses_second" } };
      onFrame();
      expect(yield* fs.readFileString(report)).toBe("ses_second");
      route = { name: "home", params: { sessionID: "" } };
      onFrame();
      expect(yield* fs.exists(report)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("scopes skill rules and fallback instructions to the native launch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const tools = {
        skills: { plugin: directory, plain: directory },
        disabledSkills: ["mp-to-spec"],
        skillInstruction: "Use Fox skills first.",
      };
      const claude = yield* prepareNativeFoxTools("claude", tools, {}, directory);
      expect(claude.args).toContain('{"skillOverrides":{"mp-to-spec":"off"}}');
      expect(claude.args).toContain(tools.skillInstruction);
      expect(
        mergeNativeClaudeArgs(
          ["--settings", '{"fastMode":true}', "--append-system-prompt", "Existing prompt."],
          claude.args,
        ),
      ).toEqual([
        "--settings",
        '{"fastMode":true,"skillOverrides":{"mp-to-spec":"off"}}',
        "--append-system-prompt",
        "Existing prompt.\n\nUse Fox skills first.",
        "--plugin-dir",
        directory,
      ]);
      const codex = yield* prepareNativeFoxTools("codex", tools, {}, directory);
      expect(codex.args).toContain('skills.config=[{name="mp-to-spec",enabled=false}]');
      expect(yield* fs.readDirectory(directory)).toEqual([]);
    }).pipe(Effect.scoped),
  );
  it.effect("passes bundled tools to the program without writing its settings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const tools = { command: "fox", skills: { plugin: directory, plain: directory } };
      const claude = yield* prepareNativeFoxTools("claude", tools, {}, directory);
      expect(claude.args.slice(0, 2)).toEqual(["--plugin-dir", directory]);
      expect(JSON.parse(claude.args[3]!)).toEqual({
        mcpServers: { foxdb: { command: "fox", args: ["mcp"], env: { FOXDB_NO_GLOBAL: "1" } } },
      });
      const codex = yield* prepareNativeFoxTools("codex", tools, {}, directory);
      expect(codex.args).toContain('mcp_servers.foxdb.command="fox"');
      const openCode = yield* prepareNativeFoxTools(
        "opencode",
        tools,
        { OPENCODE_CONFIG_CONTENT: '{"model":"test"}' },
        directory,
      );
      expect(JSON.parse(openCode.env.OPENCODE_CONFIG_CONTENT!)).toMatchObject({
        model: "test",
        mcp: { foxdb: { type: "local", command: ["fox", "mcp"] } },
      });

      const off = yield* prepareNativeFoxTools("claude", {}, {}, directory);
      expect(off).toEqual({ args: [], env: {} });
      expect(yield* fs.readDirectory(directory)).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
