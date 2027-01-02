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
    readonly computerInUse?: boolean;
    readonly permissionCard?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly opensAgain?: boolean;
    readonly poweringOff?: boolean;
    readonly freeUsualPort?: number | undefined;
  },
  body: (seen: {
    readonly commands: string[];
    readonly ports: string[];
    readonly questions: Ref.Ref<number>;
    readonly details: string[];
    readonly errors: string[];
    readonly endsTerminals: Effect.Effect<boolean>;
    readonly staysStopped: Effect.Effect<boolean>;
  }) => Effect.Effect<
    A,
    E,
    DesktopBackgroundService.DesktopBackgroundService | DesktopAppSettings.DesktopAppSettings
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-background-service-" });
    yield* fs.makeDirectory(`${home}/userdata/terminal-host`, { recursive: true });
    if (input.computerControl) {
      yield* fs.writeFileString(`${home}/userdata/settings.json`, '{"enableComputerControl":true}');
    }
    if (input.permissionCard) {
      yield* fs.writeFileString(`${home}/userdata/permission-card-open`, "1");
    }
    const commands: string[] = [];
    const ports: string[] = [];
    const details: string[] = [];
    const errors: string[] = [];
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
        freeUsualPort: Effect.succeed(input.freeUsualPort),
        hostScope: Effect.succeed("scope"),
        poweringOff: Effect.succeed(input.poweringOff === true),
        computerInUse: Effect.succeed(input.computerInUse === true),
        ask: (options) =>
          Effect.sync(() => details.push(options.detail ?? "")).pipe(
            Effect.andThen(Ref.update(questions, (count) => count + 1)),
            Effect.as(input.answer ?? CANCEL),
          ),
        showError: (title) =>
          Effect.sync(() => {
            errors.push(title);
          }),
        showRunningWork: Effect.sync(() => {
          details.push("running work");
        }),
        showApp: Effect.sync(() => {
          details.push("window");
        }),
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
            Effect.tap(DesktopState.DesktopState, (state) =>
              Effect.andThen(
                Ref.set(state.backendReady, true),
                Ref.set(state.quitClosedWindows, input.opensAgain !== true),
              ),
            ),
          ).pipe(Layer.provide(DesktopState.layer)),
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make((command) =>
              Effect.sync(() => {
                if (command._tag !== "StandardCommand") throw new Error("unexpected pipeline");
                commands.push(command.args.slice(1, 3).join(" "));
                ports.push(String(command.args[command.args.indexOf("--port") + 1]));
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
    return yield* body({
      commands,
      ports,
      questions,
      details,
      errors,
      endsTerminals: fs.exists(`${home}/userdata/terminal-host/end-terminals`).pipe(Effect.orDie),
      staysStopped: fs.exists(`${home}/userdata/stopped-work`).pipe(Effect.orDie),
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(NodeServices.layer));

const quit = Effect.gen(function* () {
  const service = yield* DesktopBackgroundService.DesktopBackgroundService;
  const quits = yield* service.confirmQuit(Effect.succeed({ working: false }));
  if (quits) yield* Effect.andThen(service.prepareQuit, service.finishQuit);
  return quits;
});

const savedAction = Effect.gen(function* () {
  return (yield* (yield* DesktopAppSettings.DesktopAppSettings).get).quitAction;
});

describe("quitting", () => {
  it.effect.each([
    ["Stop everything", { answer: STOP }, false, true],
    ["Stop everything with the background service", { answer: STOP }, true, true],
    ["the remembered choice", { action: "stop" }, false, true],
    ["a restart of the computer", { action: "stop", poweringOff: true }, false, false],
    ["a restart of Fox", { action: "stop", opensAgain: true }, false, false],
    ["the permission card", { action: "stop", permissionCard: true }, false, false],
    ["Keep working", { answer: KEEP }, true, false],
  ] as const)("says whether the work stays stopped after %s", ([, input, joined, expected]) =>
    run(input, ({ staysStopped }) =>
      Effect.gen(function* () {
        const service = yield* DesktopBackgroundService.DesktopBackgroundService;
        yield* Ref.set(service.joined, joined);
        assert.isTrue(yield* quit);
        assert.equal(yield* staysStopped, expected);
      }),
    ),
  );

  it.effect("asks once, then keeps working through the service", () =>
    run({ answer: KEEP }, ({ commands, questions }) =>
      Effect.gen(function* () {
        assert.isTrue(yield* quit);
        assert.deepEqual(commands, ["service app"]);
        assert.equal(yield* savedAction, "keep");
        const service = yield* DesktopBackgroundService.DesktopBackgroundService;
        yield* Ref.set(service.joined, true);
        assert.isTrue(yield* quit);
        assert.equal(yield* Ref.get(questions), 1);
      }),
    ),
  );

  it.effect.each([undefined, 3773])(
    "gives the service the port that paired devices know when it is free: %s",
    (freeUsualPort) =>
      run({ answer: KEEP, freeUsualPort }, ({ ports }) =>
        Effect.gen(function* () {
          const service = yield* DesktopBackgroundService.DesktopBackgroundService;
          assert.isTrue(yield* quit);
          assert.deepEqual(ports, [String(freeUsualPort ?? 45_123)]);
          // While the window is open it keeps the port that the window uses.
          yield* service.reconcile({ check: true });
          assert.equal(ports.at(-1), "45123");
        }),
      ),
  );

  it.effect.each([true, false])(
    "waits for the first handoff before quitting with working=%s",
    (working) =>
      run({ action: "keep" }, ({ commands, errors }) =>
        Effect.gen(function* () {
          const service = yield* DesktopBackgroundService.DesktopBackgroundService;
          const activity = Effect.succeed({ working, commandRunning: working });
          assert.isFalse(yield* service.confirmQuit(activity));
          assert.deepEqual(commands, []);
          assert.lengthOf(errors, 1);
        }),
      ),
  );

  it.effect.each([true, false])(
    "describes command restart only when running: %s",
    (commandRunning) =>
      run({}, ({ details }) =>
        Effect.gen(function* () {
          const service = yield* DesktopBackgroundService.DesktopBackgroundService;
          yield* service.confirmQuit(Effect.succeed({ working: true, commandRunning }));
          assert.equal(details[0], "window");
          assert.equal(details[1]?.includes("starts again"), commandRunning);
        }),
      ),
  );

  it.effect("opens running work from the quit question and keeps the app open", () =>
    run({ answer: 3 }, ({ details }) =>
      Effect.gen(function* () {
        const service = yield* DesktopBackgroundService.DesktopBackgroundService;
        assert.isFalse(yield* service.confirmQuit(Effect.succeed({ working: true })));
        assert.equal(details.at(-1), "running work");
      }),
    ),
  );

  it.effect("hands over once the Keep working setting is selected and the backend is idle", () =>
    run({}, () =>
      Effect.gen(function* () {
        const service = yield* DesktopBackgroundService.DesktopBackgroundService;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const switches = yield* Ref.make(0);
        const handoff = (working: boolean) =>
          service.handoffWhenIdle(Effect.succeed({ working, commandRunning: false }), {
            toService: Ref.update(switches, (count) => count + 1),
            toApp: Effect.die("unexpected move"),
          });
        yield* handoff(false);
        yield* settings.setQuitAction("keep");
        yield* handoff(true);
        assert.equal(yield* Ref.get(switches), 0);
        yield* handoff(false);
        assert.equal(yield* Ref.get(switches), 1);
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

  it.effect("goes back to the app's own server for computer control once nothing runs", () =>
    run({ action: "keep", computerControl: true }, () =>
      Effect.gen(function* () {
        const service = yield* DesktopBackgroundService.DesktopBackgroundService;
        assert.isFalse(yield* service.wanted);
        const moves = yield* Ref.make<ReadonlyArray<string>>([]);
        const move = (working: boolean) =>
          service.handoffWhenIdle(Effect.succeed({ working }), {
            toService: Ref.update(moves, (all) => [...all, "service"]),
            toApp: Ref.update(moves, (all) => [...all, "app"]),
          });
        yield* move(false);
        assert.deepEqual(yield* Ref.get(moves), []);
        yield* Ref.set(service.joined, true);
        yield* move(true);
        assert.deepEqual(yield* Ref.get(moves), []);
        yield* move(false);
        assert.deepEqual(yield* Ref.get(moves), ["app"]);
      }),
    ),
  );

  it.effect("keeps working after quitting with computer control on, and says that it ends", () =>
    run({ answer: KEEP, computerControl: true }, ({ commands, details }) =>
      Effect.gen(function* () {
        assert.isTrue(yield* quit);
        assert.include(details[0], "no longer control this computer");
        assert.deepEqual(commands, ["service app"]);
      }),
    ),
  );

  it.effect.each([
    { action: "keep" as const, answer: 0, quits: true, commands: ["service app"] },
    { action: "keep" as const, answer: 1, quits: false, commands: [] },
    { action: "stop" as const, answer: 1, quits: false, commands: [] },
  ])(
    "asks before it takes the computer from an agent: $action, answer $answer",
    ({ action, answer, quits, commands }) =>
      run({ action, answer, computerControl: true, computerInUse: true }, (seen) =>
        Effect.gen(function* () {
          assert.equal(yield* quit, quits);
          assert.equal(yield* Ref.get(seen.questions), 1);
          assert.equal(seen.details[0], "window");
          assert.include(seen.details[1], "no longer control this computer");
          assert.deepEqual(seen.commands, commands);
          assert.equal(yield* savedAction, action);
        }),
      ),
  );

  it.effect.each([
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

  it.effect.each([
    { label: "keep working", answer: KEEP, ends: false },
    { label: "stop everything", answer: STOP, ends: true },
    { label: "a stop chosen before", action: "stop" as const, ends: true },
    { label: "a restart of Fox", action: "stop" as const, opensAgain: true, ends: false },
    { label: "the permission card", permissionCard: true, ends: false },
  ])("ends the shells of its own server or not: $label", ({ ends, ...input }) =>
    run(input, ({ endsTerminals }) =>
      Effect.gen(function* () {
        assert.isTrue(yield* quit);
        assert.equal(yield* endsTerminals, ends);
      }),
    ),
  );
});
