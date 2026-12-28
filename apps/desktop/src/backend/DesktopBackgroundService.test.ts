import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopBackgroundService from "./DesktopBackgroundService.ts";

const KEEP = 0;
const STOP = 1;
const CANCEL = 2;

const run = <A, E>(
  input: {
    readonly answer?: number;
    readonly action?: "ask" | "keep" | "stop";
    readonly computerControl?: boolean;
    readonly permissionCard?: boolean;
    readonly platform?: NodeJS.Platform;
  },
  body: (seen: {
    readonly commands: string[];
    readonly questions: Ref.Ref<number>;
  }) => Effect.Effect<
    A,
    E,
    DesktopBackgroundService.DesktopBackgroundService | DesktopAppSettings.DesktopAppSettings
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-background-service-" });
    yield* fs.makeDirectory(`${home}/userdata`, { recursive: true });
    if (input.computerControl) {
      yield* fs.writeFileString(`${home}/userdata/settings.json`, '{"enableComputerControl":true}');
    }
    if (input.permissionCard) {
      yield* fs.writeFileString(`${home}/userdata/permission-card-open`, "1");
    }
    const commands: string[] = [];
    const questions = yield* Ref.make(0);
    const layer = Layer.effect(
      DesktopBackgroundService.DesktopBackgroundService,
      DesktopBackgroundService.makeWith({
        endpoint: Effect.succeed({
          port: 45_123,
          bindHost: "127.0.0.1",
          httpBaseUrl: new URL("http://127.0.0.1:45123"),
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
        }),
        hostScope: Effect.succeed("scope"),
        ask: () =>
          Ref.update(questions, (count) => count + 1).pipe(Effect.as(input.answer ?? CANCEL)),
        showError: (title) => Effect.die(title),
        showApp: Effect.void,
      }),
    ).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          DesktopEnvironment.layer({
            dirname: "/app/apps/desktop/dist",
            homeDirectory: home,
            platform: input.platform ?? "darwin",
            processArch: "arm64",
            appVersion: "1.2.3",
            appPath: "/app",
            isPackaged: true,
            resourcesPath: "/app/resources",
            runningUnderArm64Translation: false,
          }).pipe(
            Layer.provide(
              Layer.mergeAll(Path.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
            ),
            Layer.orDie,
          ),
          DesktopAppSettings.layerTest({
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            quitAction: input.action ?? "ask",
          }),
          Layer.effect(
            DesktopState.DesktopState,
            Effect.tap(DesktopState.DesktopState, (state) => Ref.set(state.backendReady, true)),
          ).pipe(Layer.provide(DesktopState.layer)),
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make((command) =>
              Effect.sync(() => {
                if (command._tag !== "StandardCommand") throw new Error("unexpected pipeline");
                commands.push(command.args.slice(1, 3).join(" "));
                return ChildProcessSpawner.makeHandle({
                  pid: ChildProcessSpawner.ProcessId(1),
                  stdout: Stream.make(new TextEncoder().encode('{"outcome":"installed"}\n')),
                  stderr: Stream.empty,
                  all: Stream.empty,
                  stdin: Sink.drain,
                  getInputFd: () => Sink.drain,
                  getOutputFd: () => Stream.empty,
                  exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
                  exitStatus: Effect.succeed({
                    _tag: "Exited",
                    code: ChildProcessSpawner.ExitCode(0),
                  }),
                  isRunning: Effect.succeed(false),
                  kill: () => Effect.void,
                  unref: Effect.succeed(Effect.void),
                });
              }),
            ),
          ),
        ),
      ),
    );
    return yield* body({ commands, questions }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(NodeServices.layer));

const quit = Effect.gen(function* () {
  const service = yield* DesktopBackgroundService.DesktopBackgroundService;
  const quits = yield* service.confirmQuit;
  if (quits) yield* service.finishQuit;
  return quits;
});

const savedAction = Effect.gen(function* () {
  return (yield* (yield* DesktopAppSettings.DesktopAppSettings).get).quitAction;
});

describe("quitting", () => {
  it.effect("asks once, then keeps working through the service", () =>
    run({ answer: KEEP }, ({ commands, questions }) =>
      Effect.gen(function* () {
        assert.isTrue(yield* quit);
        assert.deepEqual(commands, ["service app"]);
        assert.equal(yield* savedAction, "keep");
        assert.isTrue(yield* quit);
        assert.equal(yield* Ref.get(questions), 1);
      }),
    ),
  );

  it.effect("removes the service when everything has to stop", () =>
    run({ answer: STOP }, ({ commands }) =>
      Effect.gen(function* () {
        const service = yield* DesktopBackgroundService.DesktopBackgroundService;
        yield* Ref.set(service.joined, true);
        assert.isTrue(yield* quit);
        assert.deepEqual(commands, ["service uninstall"]);
        assert.equal(yield* savedAction, "stop");
      }),
    ),
  );

  it.effect("stays open and changes nothing when the person cancels", () =>
    run({ answer: CANCEL }, ({ commands }) =>
      Effect.gen(function* () {
        assert.isFalse(yield* quit);
        assert.deepEqual(commands, []);
        assert.equal(yield* savedAction, "ask");
      }),
    ),
  );

  it.effect.each([
    { label: "with computer control on", computerControl: true },
    { label: "while the permission card restarts Fox", permissionCard: true },
    { label: "on Windows", platform: "win32" as const },
  ])("does not offer the service $label", (input) =>
    run(input, ({ commands, questions }) =>
      Effect.gen(function* () {
        assert.isTrue(yield* quit);
        assert.equal(yield* Ref.get(questions), 0);
        assert.deepEqual(commands, []);
      }),
    ),
  );
});
