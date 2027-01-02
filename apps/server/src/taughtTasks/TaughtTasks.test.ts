import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopComputerCommand,
  DesktopComputerEvent,
} from "@t3tools/contracts/computerControl";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import type { SavedSkillSaveInput, SkillImprovementEntry } from "@t3tools/contracts/savedSkills";
import type { TaughtTasksState } from "@t3tools/contracts/taughtTasks";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { stepWords } from "@t3tools/shared/taughtTaskWords";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";
import * as TestClock from "effect/testing/TestClock";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ComputerControl from "../computerControl/ComputerControl.ts";
import * as ComputerHelper from "../computerControl/ComputerHelper.ts";
import * as DesktopComputerChannel from "../computerControl/DesktopComputerChannel.ts";
import * as TaskRecorder from "../computerControl/TaskRecorder.ts";
import * as ServerConfig from "../config.ts";
import {
  listSavedSkills,
  savedSkillFolder,
  writeSavedSkill,
} from "../savedSkills/savedSkillFiles.ts";
import * as SavedSkills from "../savedSkills/SavedSkills.ts";
import * as SkillLearning from "../savedSkills/SkillLearning.ts";
import { samples } from "./sampleTasks.testkit.ts";
import * as Ws from "../ws.ts";
import { listMemoryWork } from "../background/memoryWork.ts";
import * as TaughtTasks from "./TaughtTasks.ts";
import { type Change, handsFor, person, type TestApp } from "./TestApp.testkit.ts";

type Tag = keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES;
const pickRpcs = <const Tags extends ReadonlyArray<Tag>>(tags: Tags) =>
  WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<Tag, Tags[number]> => !(tags as ReadonlyArray<string>).includes(tag),
    ),
  );
const watchRpcs = pickRpcs([WS_METHODS.taughtTasksSubscribe]);
const skillTextRpcs = pickRpcs([WS_METHODS.savedSkillsList, WS_METHODS.skillLearningView]);

/** A device with these permissions, through the request handler of the server. */
const clientWith = (
  tasks: TaughtTasks.TaughtTasks["Service"],
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) =>
  RpcTest.makeClient(watchRpcs).pipe(
    Effect.provide(
      Ws.layerTaughtTasksWsRpc({
        sessionId: AuthSessionId.make("phone"),
        subject: "phone",
        method: "bearer-access-token",
        scopes: [...scopes],
      }).pipe(
        Layer.provide(Layer.succeed(TaughtTasks.TaughtTasks, tasks)),
        Layer.merge(RpcAuthorization.layer([...scopes])),
      ),
    ),
  );
const seenBy = (client: Effect.Success<ReturnType<typeof clientWith>>) =>
  client[WS_METHODS.taughtTasksSubscribe]({}).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

const sample = (name: string) => samples.find((sample) => sample.name.includes(name))!;

const setup = Effect.fn("setup")(function* (
  app: TestApp,
  change: Change = {},
  sign = true,
  home?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = home ?? (yield* fs.makeTempDirectoryScoped());
  const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(root, path.join(root, "state"))),
  );
  const recorded = yield* PubSub.unbounded<unknown>();
  const events = yield* PubSub.unbounded<DesktopComputerEvent>();
  const commands: Array<DesktopComputerCommand> = [];
  const asked: Array<string> = [];
  const left: Array<unknown> = [];
  let occupied = false;
  const hands = handsFor(app, change);
  const layer = TaughtTasks.layer.pipe(
    Layer.provideMerge(TaskRecorder.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "darwin"),
        Layer.succeed(HostProcess.HomeDirectory, root),
        Layer.succeed(SavedSkills.SavedSkills, {
          save: ({ projectId, skill }: SavedSkillSaveInput) =>
            writeSavedSkill(stateDir, projectId, skill).pipe(
              Effect.as({ _tag: "Saved" as const }),
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
              Effect.orDie,
            ),
          remove: () => Effect.void,
        } as never),
        Layer.succeed(ComputerControl.ComputerControl, {
          supported: Effect.succeed(true),
          occupy: () =>
            Effect.andThen(
              Effect.sync(() => {
                occupied = true;
              }),
              Effect.addFinalizer(() =>
                Effect.sync(() => {
                  occupied = false;
                }),
              ),
            ),
          turnEnded: () => Effect.void,
          run: (_: unknown, method: string, params: unknown) => {
            const input = params as { app: string; window?: string; steps: ReadonlyArray<object> };
            return (
              method === "map"
                ? Effect.map(hands.map(input.app, input.window), (map) => ({ ...map }))
                : Effect.as(hands.act(input, input.steps[0] as Record<string, unknown>), {})
            ).pipe(Effect.orDie);
          },
        } as never),
        Layer.succeed(ComputerHelper.ComputerHelper, {
          recorded,
          call: (method: string) =>
            Effect.sync(() => {
              asked.push(method);
              return method === "record_stop" ? { items: left } : {};
            }),
        } as never),
        Layer.succeed(DesktopComputerChannel.DesktopComputerChannel, {
          available: true,
          events,
          send: (command: DesktopComputerCommand) =>
            Effect.suspend(() => {
              commands.push(command);
              return sign && command.type === "showRecording"
                ? Effect.asVoid(PubSub.publish(events, { type: "recordingShown" }))
                : Effect.void;
            }),
        } as never),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(root, path.join(root, "state"))),
  );
  const context = yield* Layer.build(layer);
  const tasks = yield* Effect.provide(TaughtTasks.TaughtTasks, context);
  // Steps wait on the clock, and the clock of a test stands still by itself.
  const until = (test: (state: TaughtTasksState) => boolean) =>
    tasks
      .states(true, true)
      .pipe(
        Stream.filter(test),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.raceFirst(Effect.forever(TestClock.adjust("50 millis"))),
      );
  return {
    tasks,
    until,
    commands,
    asked,
    left,
    events,
    recorded,
    fs,
    stateDir,
    isOccupied: () => occupied,
    folder: (name: string) => path.join(savedSkillFolder(path, stateDir, null), "skills", name),
  };
});

type World = Effect.Success<ReturnType<typeof setup>>;

const show = Effect.fn("show")(function* (
  { tasks, recorded, left }: World,
  wanted: (typeof samples)[number],
) {
  const teacher = person(wanted.make({}));
  wanted.show(teacher);
  yield* tasks.record("start");
  // The last step comes with the answer to Stop.
  yield* PubSub.publishAll(recorded, teacher.items.slice(0, -1));
  left.push(...teacher.items.slice(-1));
});

const teach = Effect.fn("teach")(function* (world: World, wanted: (typeof samples)[number]) {
  const { tasks, until } = world;
  yield* show(world, wanted);
  yield* tasks.record("stop");
  const { draft } = yield* until(({ draft }) => draft !== null);
  return draft!;
});

const layer = NodeServices.layer;

it.effect("records only with its sign on the screen and with agents kept away", () =>
  Effect.gen(function* () {
    const world = yield* setup(sample("reminder").make({}));
    const draft = yield* teach(world, sample("reminder"));
    expect(draft.items).toHaveLength(5);
    expect(world.commands.map(({ type }) => type)).toEqual(["showRecording", "hideRecording"]);
    expect(world.isOccupied()).toBe(false);

    const hidden = yield* setup(sample("reminder").make({}), {}, false);
    const start = yield* Effect.forkChild(Effect.flip(hidden.tasks.record("start")));
    yield* TestClock.adjust("6 seconds");
    expect((yield* Fiber.join(start)).code).toBe("no_indicator");
    expect(hidden.asked).toEqual([]);
    expect(hidden.isOccupied()).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps what a person types while teaching from a device that may only watch", () =>
  Effect.gen(function* () {
    const { tasks, recorded, until } = yield* setup(sample("reminder").make({}));
    const watched = tasks.states(false, false).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
    const teacher = person(sample("reminder").make({}));
    sample("reminder").show(teacher);
    yield* tasks.record("start");
    yield* PubSub.publishAll(recorded, teacher.items);
    const steps = teacher.items.length;
    const { recording } = yield* until(({ recording }) => recording?.steps === steps);
    expect(recording?.last).not.toBeNull();
    expect((yield* watched).recording).toEqual({ paused: false, steps, last: null });
    yield* tasks.record("stop");
    yield* until(({ draft }) => draft !== null);
    expect((yield* watched).draft).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("the request handler shows a run without its typed text to who may only watch", () =>
  Effect.gen(function* () {
    const world = yield* setup(sample("reminder").make({}));
    const { tasks, until } = world;
    const watcher = yield* clientWith(tasks, [AuthOrchestrationReadScope]);
    const helper = yield* clientWith(tasks, [
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ]);
    const teacher = person(sample("reminder").make({}));
    sample("reminder").show(teacher);
    yield* tasks.record("start");
    yield* PubSub.publishAll(world.recorded, teacher.items);
    yield* until(({ recording }) => recording?.steps === teacher.items.length);
    expect((yield* seenBy(helper)).recording?.last).not.toBeNull();
    expect((yield* seenBy(watcher)).recording?.last).toBeNull();
    yield* tasks.record("stop");
    const { draft } = yield* until(({ draft }) => draft !== null);
    expect((yield* seenBy(helper)).draft).not.toBeNull();

    const run = yield* tasks.run({
      task: { draft: draft! },
      values: [{ field: "Subject", value: "Private words" }],
      stepwise: true,
    });
    const shown: Array<string | undefined> = [];
    let typed = 0;
    for (let done = 0; done < draft!.items.length; done += 1) {
      const { run: now } = yield* until(({ run }) => run?.status === "next" && run.done === done);
      const watched = yield* seenBy(watcher);
      expect(watched.draft).toBeNull();
      expect(watched.run).toMatchObject({ id: run.id, status: "next", done });
      expect(JSON.stringify(watched.run)).not.toMatch(/Private words|ada@example/u);
      expect((yield* seenBy(helper)).run?.words).toBe(now?.words);
      if (now?.words?.includes("Private words")) typed += 1;
      shown.push(watched.run?.words);
      yield* tasks.answer({ run: run.id, answer: "continue" });
      if (done === draft!.items.length - 1) {
        yield* until(({ run }) => run?.status === "asks");
        expect((yield* seenBy(watcher)).run).not.toHaveProperty("message");
      }
    }
    expect(typed).toBeGreaterThan(0);
    expect(shown).toContain("Types text in Post");
    expect(shown.at(-1)).toBe('Click "Send" in Post');
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("the request handler lists saved tasks without typed text to who may only watch", () =>
  Effect.gen(function* () {
    const world = yield* setup(sample("reminder").make({}));
    const { tasks } = world;
    const draft = yield* teach(world, sample("reminder"));
    yield* tasks.save({
      projectId: null,
      name: "remind",
      description: "Sends a reminder",
      task: {
        ...draft,
        fields: draft.fields.map((field) => ({ ...field, value: "Private value" })),
        items: draft.items.map((item) =>
          item.do === "set" ? { ...item, text: "Private words" } : item,
        ),
      },
      replaces: null,
    });
    const helper = yield* clientWith(tasks, [
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ]);
    expect(JSON.stringify((yield* seenBy(helper)).tasks)).toContain("Private words");

    const watcher = yield* clientWith(tasks, [AuthOrchestrationReadScope]);
    const [saved] = (yield* seenBy(watcher)).tasks;
    expect(saved).toMatchObject({ name: "remind", description: "Sends a reminder" });
    expect(JSON.stringify(saved)).not.toMatch(/Private|ada@example|Untitled message/u);
    const words = saved!.task.items.map((item) => (item.do === "each" ? "" : stepWords(item)));
    expect(words).toHaveLength(draft.items.length);
    expect(words).toContain("Types text in Post");
    expect(words.at(-1)).toBe('Click "Send" in Post');
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("the request handler hides typed text in documents of taught tasks, and only there", () =>
  Effect.gen(function* () {
    const world = yield* setup(sample("reminder").make({}));
    const { tasks, stateDir, fs } = world;
    const draft = yield* teach(world, sample("reminder"));
    const task = {
      ...draft,
      items: draft.items.map((item) =>
        item.do === "set" ? { ...item, text: "Private words" } : item,
      ),
    };
    for (const name of ["remind", "remind-edited", "remind-broken"])
      yield* tasks.save({ projectId: null, name, description: "Reminds", task, replaces: null });
    const edited = `${world.folder("remind-edited")}/SKILL.md`;
    yield* fs.writeFileString(edited, `${yield* fs.readFileString(edited)}\nAnd be kind.\n`);
    yield* fs.writeFileString(`${world.folder("remind-broken")}/task.json`, "{");
    const written = {
      name: "by-hand",
      description: "Written by a person",
      instructions: 'Write "Private words" in the subject.',
    };
    yield* writeSavedSkill(stateDir, null, written);
    const projectId = ProjectId.make("project");
    yield* tasks.save({ projectId, name: "remind", description: "Reminds", task, replaces: null });

    const entry = (name: string): SkillImprovementEntry => ({
      id: "1",
      projectId,
      name,
      evidence: [],
      baseline: 0,
      candidate: 0,
      added: 'Write "Private words"',
      removed: 'Write "Private words"',
      summary: "Private words",
      status: "ready",
    });
    const view = { mode: "ask" as const, entries: [entry("remind"), entry("by-hand")] };
    const services = Layer.mergeAll(
      Layer.succeed(TaughtTasks.TaughtTasks, tasks),
      Layer.succeed(SavedSkills.SavedSkills, {
        list: listSavedSkills(stateDir).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, yield* Path.Path),
        ),
      } as never),
      Layer.succeed(SkillLearning.SkillLearning, { view: Effect.succeed(view) } as never),
    );
    const skillTexts = (scopes: ReadonlyArray<AuthEnvironmentScope>) =>
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(skillTextRpcs);
        return {
          skills: yield* client[WS_METHODS.savedSkillsList]({}),
          entries: (yield* client[WS_METHODS.skillLearningView]({})).entries,
        };
      }).pipe(
        Effect.provide(
          Ws.layerSkillTextWsRpc(scopes).pipe(
            Layer.provide(services),
            Layer.merge(RpcAuthorization.layer([...scopes])),
          ),
        ),
      );

    const full = yield* skillTexts([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    expect(full.skills).toHaveLength(5);
    for (const { instructions } of full.skills) expect(instructions).toContain("Private words");
    expect(full.entries).toEqual(view.entries);

    const watched = yield* skillTexts([AuthOrchestrationReadScope]);
    expect(watched.skills.map(({ name }) => name)).toEqual(full.skills.map(({ name }) => name));
    const taught = watched.skills.filter(({ name }) => name !== "by-hand");
    expect(JSON.stringify(taught)).not.toMatch(/Private words|ada@example|Untitled message/u);
    for (const { name, instructions } of taught) {
      if (name === "remind") {
        expect(instructions).toContain("tool `computer_task` and `task`: `remind`");
        expect(instructions).toContain("Types text in Post");
      } else expect(instructions).toMatch(/^This document of a taught task was changed.*\.$/u);
    }
    expect(watched.skills.find(({ name }) => name === "by-hand")).toEqual({
      projectId: null,
      ...written,
    });
    expect(JSON.stringify(watched.entries[0])).not.toContain("Private words");
    expect(watched.entries[1]).toEqual(view.entries[1]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "keeps what was recorded when the helper goes away or Stop is pressed in the menu bar",
  () =>
    Effect.gen(function* () {
      const teacher = person(sample("export").make({}));
      sample("export").show(teacher);
      for (const end of ["helper", "sign"] as const) {
        const { tasks, recorded, events, until, isOccupied } = yield* setup(
          sample("export").make({}),
        );
        yield* tasks.record("start");
        yield* PubSub.publishAll(recorded, teacher.items);
        yield* end === "helper"
          ? PubSub.publish(recorded, ComputerHelper.LOST)
          : PubSub.publish(events, { type: "recording", action: "stop" });
        const { draft } = yield* until(({ draft }) => draft !== null);
        expect(draft?.items).toHaveLength(5);
        expect(isOccupied()).toBe(false);
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("saves a skill that agents can read and Fox can play, and learns from a run", () =>
  Effect.gen(function* () {
    const change = { renamed: true };
    const app = sample("fill a form").make(change);
    const world = yield* setup(app, change);
    const { tasks, until, fs } = world;
    const task = yield* teach(world, sample("fill a form"));
    yield* tasks.save({
      projectId: null,
      name: "enter-orders",
      description: "Enters orders",
      task,
      replaces: null,
    });
    const text = yield* fs.readFileString(`${world.folder("enter-orders")}/SKILL.md`);
    expect(text).toContain("tool `computer_task` and `task`: `enter-orders`");
    expect(text).toContain('1. For each row of "Orders"');

    const run = yield* tasks.run({
      task: { projectId: null, name: "enter-orders" },
      values: [],
      stepwise: false,
    });
    const { run: waiting } = yield* until(({ run }) => run?.status === "find");
    const create = waiting!.candidates!.find(({ name }) => name === "Create")!;
    expect((yield* Effect.flip(tasks.answer({ run: run.id, answer: "continue" }))).code).toBe(
      "invalid",
    );
    yield* tasks.answer({ run: run.id, answer: { use: create.id } });
    yield* until(({ run }) => run?.status === "done");
    expect(app.result()).toHaveLength(5);
    const saved = yield* fs.readFileString(`${world.folder("enter-orders")}/task.json`);
    expect(saved).toContain('"also":["Create"]');
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "gives a waiting step to a person, and only the chat that started a run may follow it",
  () =>
    Effect.gen(function* () {
      const app = sample("reminder").make({});
      const world = yield* setup(app);
      const { tasks, until } = world;
      const draft = yield* teach(world, sample("reminder"));
      const threadId = ThreadId.make("chat");
      const run = yield* tasks.run(
        {
          task: { draft },
          values: [{ field: "Subject", value: "Second reminder" }],
          stepwise: false,
        },
        {
          threadId,
          title: "Chat",
          instanceId: ProviderInstanceId.make("codex"),
          latestUserAuthoredMessageAt: null,
        },
      );
      yield* until(({ run }) => run?.status === "asks");
      expect(app.result()).toEqual([]);
      expect((yield* tasks.settled(run.id, threadId)).words).toBe(
        'Click "Send" in Untitled message',
      );
      expect((yield* Effect.flip(tasks.settled(run.id, ThreadId.make("other")))).code).toBe(
        "not_found",
      );
      yield* tasks.answer({ run: run.id, answer: "continue" });
      yield* until(({ run }) => run?.status === "done");
      expect(app.result()).toEqual(["ada@example.com: Second reminder"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("tries a task one step at a time and stops where the person stops", () =>
  Effect.gen(function* () {
    const app = sample("reminder").make({});
    const world = yield* setup(app);
    const { tasks, until } = world;
    const draft = yield* teach(world, sample("reminder"));
    const run = yield* tasks.run({ task: { draft }, values: [], stepwise: true });
    for (const done of [0, 1, 2]) {
      yield* until(({ run }) => run?.status === "next" && run.done === done);
      yield* tasks.answer({ run: run.id, answer: "continue" });
    }
    yield* until(({ run }) => run?.status === "next" && run.done === 3);
    yield* tasks.answer({ run: run.id, answer: "stop" });
    expect((yield* until(({ run }) => run?.status === "stopped")).run?.done).toBe(3);
    expect(app.result()).toEqual([]);
    expect((yield* tasks.run({ task: { draft }, values: [], stepwise: true })).status).toBe(
      "running",
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps unsaved steps and a recording that a restart of Fox ends", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const start = setup(sample("reminder").make({}), {}, true, root);
    const draftOf = ({ until }: World) =>
      Effect.map(
        until(() => true),
        ({ draft }) => draft,
      );
    const taught = yield* Effect.flatMap(start, (world) => teach(world, sample("reminder"))).pipe(
      Effect.scoped,
    );
    yield* Effect.gen(function* () {
      const world = yield* start;
      expect(yield* draftOf(world)).toEqual(taught);
      yield* world.tasks.record("discard");
    }).pipe(Effect.scoped);
    yield* Effect.gen(function* () {
      const world = yield* start;
      expect(yield* draftOf(world)).toBeNull();
      yield* show(world, sample("reminder"));
    }).pipe(Effect.scoped);
    expect(yield* Effect.flatMap(start, draftOf).pipe(Effect.scoped)).toEqual(taught);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a recording, its unsaved steps and a run count as work that a restart would lose", () =>
  Effect.gen(function* () {
    const world = yield* setup(sample("reminder").make({}));
    const { tasks, until } = world;
    const titles = Effect.map(listMemoryWork, (work) => work.map(({ title }) => title));
    expect(yield* titles).toEqual([]);
    yield* tasks.record("start");
    expect(yield* titles).toEqual(["Recording of a task"]);
    yield* tasks.record("discard");
    expect(yield* titles).toEqual([]);

    const draft = yield* teach(world, sample("reminder"));
    expect(yield* titles).toEqual(["Unsaved task"]);
    const run = yield* tasks.run({ task: { draft }, values: [], stepwise: true });
    yield* until(({ run }) => run?.status === "next");
    expect(yield* titles).toEqual(["Trial of a task", "Unsaved task"]);
    yield* tasks.answer({ run: run.id, answer: "stop" });
    expect(yield* titles).toEqual(["Unsaved task"]);
    yield* TestClock.adjust("25 hours");
    expect(yield* titles).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
