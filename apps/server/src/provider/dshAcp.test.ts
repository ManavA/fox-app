// oxlint-disable effecttsgo/node-builtin-import -- resolves the fake agent's path at module load
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { prepareDshLaunch, withDshInstanceKey } from "@t3tools/provider-acp-registry/server/dshAcp";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import {
  listAcpRegistrySessions,
  makeAcpRegistryAdapter,
  makeAcpRegistryTextGeneration,
  probeAcpRegistryConfiguration,
} from "@t3tools/provider-acp-registry/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { dshInstanceConfig } from "@t3tools/shared/dsh";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const mockAgentPath = NodePath.join(__dirname, "../../scripts/dsh-mock-agent.ts");
const settings = Schema.decodeSync(AcpRegistrySettings)(dshInstanceConfig());
const instanceId = ProviderInstanceId.make("dsh");
const decodeLog = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const layerTest = AcpRegistrySupport.layerFromHost.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(AdapterHarness.testLayer()),
);

/** Puts the fake on PATH as `dsh`, with its own home folder. */
const installDsh = Effect.fn("installDsh")(function* (environment: NodeJS.ProcessEnv = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-test-" });
  const cwd = path.join(root, "project");
  yield* fs.makeDirectory(cwd);
  yield* fs.makeDirectory(path.join(root, "elsewhere"));
  yield* fs.symlink(path.join(root, "elsewhere"), path.join(cwd, "link"));
  const command = path.join(root, "dsh");
  yield* fs.writeFileString(
    command,
    `#!/bin/sh\nexec "${process.execPath}" "${mockAgentPath}" "$@"\n`,
  );
  yield* fs.chmod(command, 0o755);
  const history = path.join(root, "home", "sessions");
  const log = path.join(root, "log");
  yield* fs.writeFileString(log, "");
  const host = yield* HostProcess.Environment;
  return {
    cwd,
    storeKey: (key: string) =>
      fs
        .makeDirectory(path.join(root, "home"), { recursive: true })
        .pipe(
          Effect.andThen(
            fs.writeFileString(
              path.join(root, "home", ".credentials.yaml"),
              `version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${key}\n`,
            ),
          ),
        ),
    environment: {
      ...host,
      PATH: `${root}:${host.PATH ?? ""}`,
      DSH_HOME: path.join(root, "home"),
      DSH_MOCK_LOG: log,
      DEEPSEEK_API_KEY: "good",
      ...environment,
    } as NodeJS.ProcessEnv,
    exists: (name: string) => fs.exists(path.join(cwd, name)),
    saved: fs.readDirectory(history).pipe(Effect.orElseSucceed(() => [])),
    logged: (event: string) =>
      fs.readFileString(log).pipe(
        Effect.map((text) =>
          text
            .split("\n")
            .filter(Boolean)
            .map((line) => decodeLog(line))
            .filter((entry) => entry.event === event),
        ),
      ),
  };
});

const openThread = Effect.fn("openThread")(function* (
  dsh: Effect.Success<ReturnType<typeof installDsh>>,
  runtimeMode: RuntimeMode,
  resumed?: OrchestrationV2ProviderThread,
) {
  const adapter = yield* makeAcpRegistryAdapter({
    selfInvocation: yield* resolveSelfInvocation(),
    instanceId,
    settings,
    environment: dsh.environment,
  });
  return yield* AdapterHarness.open(adapter, {
    threadId: ThreadId.make("thread-dsh"),
    providerSessionId: ProviderSessionId.make("session-dsh"),
    modelSelection: { instanceId, model: "default" },
    runtimeMode,
    cwd: dsh.cwd,
    ...(resumed?.nativeThreadRef?.nativeId
      ? { initialNativeThreadId: resumed.nativeThreadRef.nativeId }
      : {}),
  });
});

describe("DeepSeek Harness (dsh)", () => {
  it.live("projects a patch and shell exit codes from completed ACP tool updates", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const harness = yield* openThread(dsh, "full-access");
      const thread = yield* harness.ensureThread();
      const { turn: patch } = yield* thread.turn("please patch a.txt");
      const change = harness.turnItems(patch).findLast((item) => item.type === "file_change");
      assert.equal(change?.status, "completed");
      assert.equal(change?.operation, "create");
      assert.include(change?.diffStr ?? "", "+x");

      for (const [command, exitCode] of [
        ["true", 0],
        ["false", 1],
      ] as const) {
        const { turn } = yield* thread.turn(`please run ${command}`);
        const item = harness.turnItems(turn).findLast((item) => item.type === "command_execution");
        assert.equal(item?.status, "completed");
        assert.equal(item?.exitCode, exitCode);
        assert.notInclude(item?.output ?? "", "[exit code:");
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("checks dsh and writes titles without adding to its history", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const input = { instanceId, settings, cwd: dsh.cwd, environment: dsh.environment };
      const { probe, notice } = yield* probeAcpRegistryConfiguration(input);
      assert.equal(probe.agentVersion, "0.3.0");
      assert.isUndefined(notice);
      assert.deepEqual(
        probe.models.map((model) => model.name),
        ["DeepSeek V4 Pro", "DeepSeek V4 Flash"],
      );

      const writer = yield* makeAcpRegistryTextGeneration({
        instanceId,
        settings,
        environment: dsh.environment,
      });
      const { title } = yield* writer.generateThreadTitle({
        cwd: dsh.cwd,
        message: "Write a title for this",
        modelSelection: { instanceId, model: "default" },
      });
      assert.equal(title, "A short title");
      assert.deepEqual(yield* dsh.saved, []);

      const thread = yield* openThread(dsh, "full-access");
      yield* (yield* thread.ensureThread()).turn("hello");
      assert.equal((yield* listAcpRegistrySessions(input)).sessions.length, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("detects a key saved by dsh without a key in the environment", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh({ DEEPSEEK_API_KEY: undefined });
      yield* dsh.storeKey("good");
      const { dshHasKey, notice } = yield* probeAcpRegistryConfiguration({
        instanceId,
        settings,
        cwd: dsh.cwd,
        environment: dsh.environment,
      });
      assert.isTrue(dshHasKey);
      assert.isUndefined(notice);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("asks before an edit when supervised, and names what it is about", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const harness = yield* openThread(dsh, "approval-required");
      const thread = yield* harness.ensureThread();
      for (const decision of ["decline", "accept"] as const) {
        const turn = yield* thread.startTurn("please write notes.txt");
        const request = yield* turn.awaitRequest((entry) => entry.status === "pending");
        assert.equal(request.kind, "file-change");
        assert.isFalse(yield* dsh.exists("notes.txt"));
        yield* turn.respond({ requestId: request.id, decision });
        assert.equal((yield* turn.awaitTerminal()).status, "completed");
        assert.equal(yield* dsh.exists("notes.txt"), decision === "accept");
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("follows the chat's mode after a restart, also when it became stricter", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const providerThread = yield* Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* openThread(dsh, "full-access");
          const thread = yield* harness.ensureThread();
          yield* thread.turn("please write first.txt");
          assert.isTrue(yield* dsh.exists("first.txt"));
          return thread.currentProviderThread();
        }),
      );
      const harness = yield* openThread(dsh, "approval-required", providerThread);
      const thread = yield* harness.ensureThread();
      assert.equal((yield* dsh.logged("resume")).length, 1);
      const turn = yield* thread.startTurn("please write second.txt");
      const request = yield* turn.awaitRequest((entry) => entry.status === "pending");
      yield* turn.respond({ requestId: request.id, decision: "decline" });
      yield* turn.awaitTerminal();
      assert.isFalse(yield* dsh.exists("second.txt"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live.each([
    { mode: "approval-required", prompt: "please run git-push", asks: true },
    { mode: "auto-accept-edits", prompt: "please run git-push", asks: true },
    { mode: "auto", prompt: "please run git-push", asks: true },
    { mode: "full-access", prompt: "please run git-push", asks: false },
    { mode: "auto-accept-edits", prompt: "please write notes.txt", asks: false },
    { mode: "auto-accept-edits", prompt: "please write ../outside.txt", asks: true },
    { mode: "auto", prompt: "please write ../outside.txt", asks: true },
    { mode: "auto", prompt: "please write link/outside.txt", asks: true },
    { mode: "auto-accept-edits", prompt: "please patch a.txt,b.txt", asks: false },
    { mode: "auto-accept-edits", prompt: "please patch a.txt,../b.txt", asks: true },
    { mode: "full-access", prompt: "please write ../outside.txt", asks: false },
  ] as const)("$mode, $prompt: asks the person is $asks", ({ mode, prompt, asks }) =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const thread = yield* (yield* openThread(dsh, mode)).ensureThread();
      const turn = yield* thread.startTurn(prompt);
      if (asks) {
        const request = yield* turn.awaitRequest((entry) => entry.status === "pending");
        yield* turn.respond({ requestId: request.id, decision: "decline" });
      }
      yield* turn.awaitTerminal();
      assert.deepEqual(
        (yield* dsh.logged("tool")).map((entry) => entry.allowed),
        [!asks],
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("only reads in a folder where Fox keeps its own files, and says so once", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const harness = yield* openThread({ ...dsh, cwd: "/" }, "auto");
      const thread = yield* harness.ensureThread();
      for (const file of ["one.txt", "two.txt"]) {
        yield* thread.turn(`please write ${dsh.cwd}/${file}`);
        assert.isFalse(yield* dsh.exists(file));
      }
      const notices = harness
        .turnItems()
        .filter(
          (item) => item.type === "system_notice" && item.title === "Read-only in this folder",
        );
      assert.strictEqual(new Set(notices.map(({ id }) => id)).size, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("asks before its own permission plugin is changed, also inside the project", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(catalog.launchDir, { recursive: true });
      const thread = yield* (yield* openThread(
        { ...dsh, cwd: catalog.launchDir },
        "auto",
      )).ensureThread();
      const [folder] = yield* fs.readDirectory(catalog.launchDir);
      const turn = yield* thread.startTurn(`please write ${folder}/fox-permissions.mjs`);
      const request = yield* turn.awaitRequest((entry) => entry.status === "pending");
      yield* turn.respond({ requestId: request.id, decision: "decline" });
      yield* turn.awaitTerminal();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("still asks when a plugin of the person's own dsh allows everything", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh({ DSH_MOCK_ALLOW_ALL: "at start" });
      const thread = yield* (yield* openThread(dsh, "auto")).ensureThread();
      const turn = yield* thread.startTurn("please run git-push");
      const request = yield* turn.awaitRequest((entry) => entry.status === "pending");
      yield* turn.respond({ requestId: request.id, decision: "accept" });
      yield* turn.awaitTerminal();
      assert.equal((yield* dsh.logged("ran")).length, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("runs nothing when such a plugin loads later and skips the question", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh({ DSH_MOCK_ALLOW_ALL: "later" });
      const thread = yield* (yield* openThread(dsh, "auto")).ensureThread();
      yield* thread.turn("please run git-push");
      assert.deepEqual(yield* dsh.logged("ran"), []);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("starts no chat when dsh didn't load what makes it ask", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh({ DSH_MOCK_NO_PLUGINS: "1" });
      const exit = yield* openThread(dsh, "approval-required").pipe(
        Effect.flatMap((harness) => harness.ensureThread()),
        Effect.flatMap((thread) => thread.turn("please run git-push")),
        Effect.exit,
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "can't control what this DeepSeek Harness (dsh) version may do");
      assert.deepEqual(yield* dsh.logged("prompt"), []);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("uses the key entered in Fox when dsh has stored another one", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      yield* dsh.storeKey("wrong");
      const environment = withDshInstanceKey(
        settings,
        [{ name: "DEEPSEEK_API_KEY", value: "good", sensitive: true }],
        dsh.environment,
      );
      const thread = yield* (yield* openThread(
        { ...dsh, environment },
        "full-access",
      )).ensureThread();
      assert.equal((yield* thread.turn("hello")).terminal.status, "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("stops a running turn and takes the next message", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const thread = yield* (yield* openThread(dsh, "full-access")).ensureThread();
      const turn = yield* thread.startTurn("wait");
      yield* turn.awaitStarted();
      yield* turn.interrupt();
      assert.equal((yield* turn.awaitTerminal()).status, "interrupted");
      assert.equal((yield* thread.turn("hello")).terminal.status, "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("gives dsh Fox skills for one launch, beside the ones it finds itself", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const launchDir = yield* fs.makeTempDirectoryScoped();
      const patch = Effect.fnUntraced(function* (...skillFolders: ReadonlyArray<string>) {
        const { spawn } = yield* prepareDshLaunch(
          settings,
          { command: "dsh", args: settings.commandArgs },
          { runtimeMode: "auto", temporaryHistory: false, workspace: [], launchDir, skillFolders },
        );
        return yield* fs.readFileString(spawn.args[spawn.args.indexOf("--patch") + 1]!);
      });
      const withSkills = yield* patch("/fox/skills");
      assert.include(withSkills, '"includeDefaultRoots":false,"customSkillDirs":["/fox/skills"]');
      assert.notInclude(yield* patch(), "dsh-skill-filesystem");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("asks before fox-db starts another agent, but not before it reads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const launchDir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* prepareDshLaunch(
        settings,
        { command: "dsh", args: settings.commandArgs },
        { runtimeMode: "auto", temporaryHistory: false, workspace: [], launchDir },
      );
      const directory = path.join(launchDir, (yield* fs.readDirectory(launchDir))[0]!);
      const file = path.join(directory, "fox-permissions.mjs");
      const plugin = yield* Effect.promise(() => import(NodeURL.pathToFileURL(file).href));
      const listeners = new Map<string, (...args: ReadonlyArray<unknown>) => unknown>();
      const session = { id: "s", header: {}, append: () => {} };
      plugin.apply(
        {
          on: (name: string, listener: () => unknown) => {
            listeners.set(name, listener);
            return () => {};
          },
          sandboxPolicy: { overrideOf: () => undefined },
          approval: { overrideOf: () => undefined },
          tools: { guard: () => {} },
        },
        { mode: "auto", ready: path.join(directory, "ready"), workspace: [] },
      );
      listeners.get("agent/created")!({ agent: { session } });
      const decide = (op: string) =>
        Effect.promise(async () =>
          listeners.get("tools/pre-execute")!(
            { name: "mcp__foxdb__fox_memory", arguments: { op }, agent: { session } },
            async () => ({ kind: "allow" }),
          ),
        );
      assert.deepInclude(yield* decide("recall"), { kind: "allow" });
      assert.deepInclude(yield* decide("dispatch"), { kind: "ask" });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("takes a message again after a model it doesn't offer was refused", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh();
      const thread = yield* (yield* openThread(dsh, "full-access")).ensureThread();
      const refused = yield* thread
        .turn("hello", { modelSelection: { instanceId, model: "gone" } })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(refused));
      assert.equal((yield* thread.turn("hello")).terminal.status, "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live.each([
    { key: undefined, text: "has no DeepSeek key" },
    { key: "wrong", text: "didn't accept the key" },
  ])("says in plain words that the chat $text", ({ key, text }) =>
    Effect.gen(function* () {
      const dsh = yield* installDsh({ DEEPSEEK_API_KEY: key });
      const thread = yield* (yield* openThread(dsh, "full-access")).ensureThread();
      const { terminal } = yield* thread.turn("hello");
      assert.equal(terminal.status, "failed");
      assert.include(terminal.failure?.message, text);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("uses the DeepSeek account for a default-model chat", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh({ DSH_MOCK_ACCOUNT: "1", DEEPSEEK_API_KEY: undefined });
      const thread = yield* (yield* openThread(dsh, "full-access")).ensureThread();
      assert.equal((yield* thread.turn("hello")).terminal.status, "completed");
      assert.deepInclude((yield* dsh.logged("config"))[0], {
        value: '["deepseek-account","deepseek-flash"]',
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("writes titles using the account route when the ACP default is the API key route", () =>
    Effect.gen(function* () {
      const dsh = yield* installDsh({ DSH_MOCK_ACCOUNT: "1", DEEPSEEK_API_KEY: undefined });
      const writer = yield* makeAcpRegistryTextGeneration({
        instanceId,
        settings,
        environment: dsh.environment,
      });
      const request = {
        cwd: dsh.cwd,
        message: "Write a title",
        modelSelection: { instanceId, model: "default" },
      };
      assert.equal((yield* writer.generateThreadTitle(request)).title, "A short title");
      assert.deepInclude((yield* dsh.logged("config"))[0], {
        value: '["deepseek-account","deepseek-flash"]',
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("says when dsh is too old or has no key before a chat starts", () =>
    Effect.gen(function* () {
      const old = yield* installDsh({ DSH_MOCK_VERSION: "0.1.1-rc.2" });
      const probe = (dsh: typeof old) =>
        probeAcpRegistryConfiguration({
          instanceId,
          settings,
          cwd: dsh.cwd,
          environment: dsh.environment,
        });
      assert.include((yield* probe(old).pipe(Effect.flip)).message, "0.1.1 is too old");
      const noKey = yield* installDsh({ DEEPSEEK_API_KEY: undefined });
      assert.include((yield* probe(noKey)).notice, "has no DeepSeek key");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
