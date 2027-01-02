import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { HostPowerSnapshot } from "@t3tools/contracts/background";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type Goal, type GoalList, type GoalStart, isGoalOver } from "@t3tools/contracts/goal";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { gitIn } from "../../testkit/RunStepFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { FolderPrograms } from "../orchestration-v2/FolderPrograms.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { BotChats } from "../bots/BotChats.ts";
import * as DesktopHandoff from "../desktopHandoff.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { layer as processRunnerLayer } from "../processRunner.ts";
import { FoxWorkspace } from "../project/FoxWorkspace.ts";
import { exited, layerFoxWorkspace } from "../project/FoxWorkspace.testkit.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ResultHome from "../home/ResultHome.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as Swarms from "../swarm/Swarms.ts";
import { editedTestFiles, failureSignature, proposeChecks } from "./GoalChecks.ts";
import { continuePrompt, readVerdict, reviewPrompt } from "./goalPrompts.ts";
import { type GoalTrouble, troubleAfter } from "./goalStops.ts";
import * as Goals from "./Goals.ts";

const chat = ThreadId.make("thread:goal");
const agent = (name: string) => ({
  driver: ProviderDriverKind.make(name),
  instanceId: ProviderInstanceId.make(name),
  model: `${name}-test`,
});
const claude = agent("claudeAgent");
const codex = agent("codex");
const provider = ({ driver, instanceId, model }: typeof claude): ServerProvider => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-30T00:00:00.000Z",
  supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

interface Turn {
  readonly n: number;
  readonly by: string;
  readonly text: string;
  readonly write: (file: string, text: string) => Effect.Effect<void>;
}
interface Answer {
  readonly say?: string;
  readonly limit?: string;
  /** The turn goes on until something else ends it. */
  readonly hang?: true;
  /** Model requests the running turn reports, as their input tokens. */
  readonly requests?: ReadonlyArray<number>;
  /** The turn asks the person and waits for this. */
  readonly asks?: Deferred.Deferred<void>;
}
type Script = (turn: Turn) => Effect.Effect<Answer>;
const agrees: Script = () => Effect.succeed({ say: "It is all there.\nGOAL REACHED" });

/** An agent that does what the script says, on a database that outlives one server. */
const makeMachine = Effect.fnUntraced(function* (options: {
  readonly work: Script;
  readonly review?: Script;
  readonly agents?: ReadonlyArray<typeof claude>;
  readonly files?: Readonly<Record<string, string>>;
  readonly workerLimit?: number;
  readonly refusesInterrupt?: boolean;
}) {
  const agents = options.agents ?? [claude, codex];
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* checkpointWorkspace("goals", options.files);
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fox-goals-" });
  const databaseLayer = SqlitePersistence.layerFromPath(path.join(directory, "state.sqlite")).pipe(
    Layer.provide(NodeServices.layer),
  );
  const started = yield* Queue.unbounded<McpToolkitSupport.ScriptedStartedTurn>();
  const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
  turns.push = (...added) => {
    Queue.offerAllUnsafe(started, added);
    return Array.prototype.push.apply(turns, added);
  };
  const write: Turn["write"] = (file, text) =>
    fs.writeFileString(path.join(cwd, file), text).pipe(Effect.orDie);
  const finish = Effect.fnUntraced(function* (
    { turn, events }: McpToolkitSupport.ScriptedStartedTurn,
    status: "completed" | "interrupted" | "failed",
    answer: Answer,
  ) {
    const now = yield* DateTime.now;
    const driver = turn.providerThread.driver;
    const providerTurnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
    const messageId = MessageId.make(`message:said:${turn.attemptId}`);
    const said = {
      threadId: turn.threadId,
      runId: turn.runId,
      nodeId: turn.rootNodeId,
      text: answer.say ?? "Done.",
      streaming: false,
      createdAt: now,
      updatedAt: now,
    };
    const all: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
      {
        type: "message.updated",
        driver,
        message: {
          ...said,
          id: messageId,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          attachments: [],
        },
      },
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...said,
          id: TurnItemId.make(`item:said:${turn.attemptId}`),
          providerThreadId: turn.providerThread.id,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 5,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          type: "assistant_message",
          messageId,
        },
      },
      {
        type: "provider_turn.updated",
        driver,
        providerTurn: {
          id: providerTurnId,
          providerThreadId: turn.providerThread.id,
          nodeId: turn.rootNodeId,
          runAttemptId: turn.attemptId,
          nativeTurnRef: null,
          ordinal: turn.providerTurnOrdinal,
          status,
          startedAt: now,
          completedAt: now,
        },
      },
      status === "failed"
        ? {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThread.id,
            providerTurnId,
            runOrdinal: turn.runOrdinal,
            failureItemOrdinal: 6,
            status,
            failure: {
              class: "usage_limit",
              message: "Usage limit reached.",
              code: null,
              retryable: true,
              resetAt: answer.limit,
            },
            threadDisposition: "reusable",
          }
        : {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThread.id,
            providerTurnId,
            runOrdinal: turn.runOrdinal,
            status,
            failure: null,
            threadDisposition: "reusable",
          },
    ];
    yield* Queue.offerAll(events, all);
  });
  const ask = Effect.fnUntraced(function* (
    { turn, events }: McpToolkitSupport.ScriptedStartedTurn,
    status: "pending" | "resolved",
  ) {
    const now = yield* DateTime.now;
    yield* Queue.offer(events, {
      type: "runtime_request.updated",
      driver: turn.providerThread.driver,
      runtimeRequest: {
        id: RuntimeRequestId.make(`request:${turn.attemptId}`),
        nodeId: turn.rootNodeId,
        providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
        nativeRequestRef: null,
        kind: "user_input",
        status,
        responseCapability: {
          type: "live",
          providerSessionId: turn.providerThread.providerSessionId!,
        },
        createdAt: now,
        resolvedAt: status === "resolved" ? now : null,
      },
    });
  });
  const report = Effect.fnUntraced(function* (
    { turn, events }: McpToolkitSupport.ScriptedStartedTurn,
    inputTokens: number,
  ) {
    const now = yield* DateTime.now;
    yield* Queue.offer(events, {
      type: "provider_turn.updated",
      driver: turn.providerThread.driver,
      providerTurn: {
        id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
        providerThreadId: turn.providerThread.id,
        nodeId: turn.rootNodeId,
        runAttemptId: turn.attemptId,
        nativeTurnRef: null,
        ordinal: turn.providerTurnOrdinal,
        status: "running",
        startedAt: now,
        completedAt: null,
        tokenUsage: {
          usedTokens: inputTokens + 100,
          inputTokens,
          outputTokens: 100,
          updatedAt: DateTime.formatIso(now),
        },
      },
    });
  });
  const isReview = (entry: McpToolkitSupport.ScriptedStartedTurn) => entry.turn.threadId !== chat;
  const power = { hot: false };
  const update = DesktopHandoff.make();
  const seen: Array<Turn> = [];
  const reviews: Array<Turn> = [];
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        const entry = yield* Queue.take(started);
        const list = isReview(entry) ? reviews : seen;
        const turn: Turn = {
          n: list.length + 1,
          by: entry.turn.providerThread.providerInstanceId,
          text: entry.turn.message.text,
          write,
        };
        list.push(turn);
        const script = isReview(entry) ? (options.review ?? agrees) : options.work;
        const answer = yield* script(turn);
        for (const inputTokens of answer.requests ?? []) yield* report(entry, inputTokens);
        if (answer.hang) return;
        if (answer.asks) {
          yield* ask(entry, "pending");
          yield* Deferred.await(answer.asks);
          yield* ask(entry, "resolved");
        }
        yield* finish(entry, answer.limit === undefined ? "completed" : "failed", answer);
      }),
    ),
  );
  const adapter = (one: typeof claude) =>
    McpToolkitSupport.makeScriptedProviderAdapter({
      ...one,
      cwd,
      capabilities: one === codex ? CodexProviderCapabilities : ClaudeProviderCapabilities,
      turns,
      onInterrupt: ({ providerThread }) => {
        const entry = turns.findLast(({ turn }) => turn.providerThread.id === providerThread.id);
        return entry === undefined ? Effect.void : finish(entry, "interrupted", {});
      },
    });
  const server = () =>
    Goals.layer.pipe(
      Layer.provide(
        Layer.effect(
          ThreadManagement.ThreadManagementService,
          Effect.map(ThreadManagement.ThreadManagementService, (threads) => ({
            ...threads,
            dispatch: (input: Parameters<typeof threads.dispatch>[0]) =>
              threads.dispatch(
                options.refusesInterrupt === true && input.type === "run.interrupt"
                  ? { ...input, runId: RunId.make("no-such-run") }
                  : input,
              ),
          })),
        ),
      ),
      Layer.provide(processRunnerLayer),
      Layer.provide(
        BackgroundPolicy.layer.pipe(
          Layer.provide(
            Layer.succeed(HostPowerMonitor.HostPowerMonitor, {
              snapshot: Effect.sync((): HostPowerSnapshot => ({
                source: "unknown",
                idle: "unknown",
                idleSeconds: null,
                locked: "unknown",
                suspended: false,
                onBattery: "unknown",
                lowPowerMode: "unknown",
                thermalState: power.hot ? "critical" : "nominal",
                stale: false,
                updatedAt: DateTime.makeUnsafe("2026-12-30T00:00:00.000Z"),
              })),
              report: () => Effect.void,
              streamChanges: Stream.empty,
            }),
          ),
        ),
      ),
      Layer.provideMerge(
        Swarms.layer.pipe(
          Layer.provide(
            Layer.succeed(FolderPrograms, {
              running: () => Effect.succeed([]),
              prepare: () => Effect.void,
            }),
          ),
          Layer.provide(
            Layer.effect(
              FoxWorkspace,
              Effect.map(FoxWorkspace, (fox) => ({ ...fox, resolve: () => Effect.succeed(cwd) })),
            ).pipe(
              Layer.provide(
                layerFoxWorkspace(
                  cwd,
                  () => Effect.succeed(exited("")),
                  () => undefined,
                ),
              ),
            ),
          ),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ResultHome.layer),
          Layer.provide(DocumentText.layer),
          Layer.provide(
            Layer.succeed(HostResources.HostResources, {
              read: Effect.succeed({
                sampledAt: 0,
                cpuUtilization: null,
                cpuCount: 8,
                availableMemoryBytes: 16 * 1024 ** 3,
                totalMemoryBytes: 32 * 1024 ** 3,
              }),
              pressure: Stream.empty,
              readPressure: Effect.succeed(CALM_HOST_PRESSURE),
            }),
          ),
        ),
      ),
      Layer.provideMerge(
        McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "fox-goals-",
          name: "goals",
          databaseLayer,
          adapterRegistry: ProviderAdapterRegistry.layerFromAdapters(agents.map(adapter)),
          providerRegistry: ProviderRegistryMock.layer(agents.map(provider)),
          recoverOnStartup: true,
          ...(options.workerLimit === undefined
            ? {}
            : { settings: { swarmWorkerLimit: options.workerLimit } }),
        }),
      ),
      // The orchestrator looks here for the agents that may go on after a limit.
      Layer.provide(ProviderRegistryMock.layer(agents.map(provider))),
      Layer.provide(Layer.succeed(DesktopHandoff.DesktopHandoff, update)),
      Layer.provideMerge(NodeServices.layer),
      Layer.fresh,
    );
  return { cwd, write, seen, reviews, power, update, server, databaseLayer };
});
type Machine = Effect.Success<ReturnType<typeof makeMachine>>;

const command = (text: string) => ({ type: "command" as const, command: text });
const begin = Effect.fnUntraced(function* <E = never>(
  machine: Machine,
  input: Partial<GoalStart> = {},
  /** The chat gets its folder only after the goal began. */
  prepare?: Effect.Effect<unknown, E>,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId: chat,
    projectId: ProjectId.make("project:goals"),
    title: "Goal",
    modelSelection: { instanceId: claude.instanceId, model: claude.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: prepare === undefined ? machine.cwd : null,
    createdBy: "user",
    creationSource: "web",
  });
  const goal = yield* (yield* Goals.Goals).start({
    threadId: chat,
    text: "Make it work",
    checks: [command("grep -q ok result.txt")],
    limits: { turns: 10 },
    otherAgent: false,
    ...input,
  });
  if (prepare !== undefined) yield* prepare;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("first"),
    threadId: chat,
    messageId: MessageId.make("first"),
    text: "Make it work",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  return goal;
});

const until = (ready: (list: GoalList & { readonly goal: Goal }) => boolean) =>
  Effect.gen(function* () {
    const goals = yield* Goals.Goals;
    const changes = yield* goals.subscribeChanges;
    const look = Effect.map(goals.list(chat), (list) => ({ ...list, goal: list.goals[0]! }));
    const first = yield* look;
    if (ready(first)) return first;
    const later = yield* changes.pipe(
      Stream.mapEffect(() => look),
      Stream.filter(ready),
      Stream.runHead,
    );
    return Option.getOrThrow(later);
  }).pipe(Effect.scoped);
const over = until(({ goal }) => isGoalOver(goal.status));

/** Looks after each event, for what the scripted agents have seen. */
const seen = (ready: () => boolean) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    Stream.runHead(
      Stream.filterEffect(orchestrator.streamDomainEventsFrom(0), () => Effect.sync(ready)),
    ),
  );

const run = <E, R>(
  options: Parameters<typeof makeMachine>[0],
  test: (machine: Machine) => Effect.Effect<void, E, R | Goals.Goals | Orchestrator.OrchestratorV2>,
) =>
  Effect.gen(function* () {
    const machine = yield* makeMachine(options);
    yield* test(machine).pipe(Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("an agent that claims success goes on until the checks pass, then another one judges", () =>
  run(
    {
      work: ({ n, write }) =>
        (n < 3 ? write("other.txt", `${n}`) : write("result.txt", "ok")).pipe(
          Effect.as({ say: "Everything works, the goal is reached." }),
        ),
    },
    (machine) =>
      Effect.gen(function* () {
        yield* begin(machine, {
          checks: [command("echo try $(cat other.txt); grep -q ok result.txt")],
        });
        const { goal, turns } = yield* over;
        expect(goal).toMatchObject({
          status: "reached",
          turns: 3,
          missing: [],
          results: [{ status: "passed", exitCode: 0 }],
          review: { verdict: "reached", agent: "codex codex-test" },
        });
        expect(turns.map(({ next }) => next)).toEqual(["continue", "continue", "reached"]);
        expect(machine.reviews.map(({ by }) => by)).toEqual(["codex"]);
        expect(machine.seen[1]!.text).toContain("try 1");
      }),
  ),
);

it.live("the same failure leads to one other approach, then a stop that says what is missing", () =>
  run({ work: () => Effect.succeed({ say: "Fixed." }) }, (machine) =>
    Effect.gen(function* () {
      yield* begin(machine);
      const { goal, turns } = yield* over;
      expect(goal).toMatchObject({
        status: "stopped",
        stopReason: "no-progress",
        missing: ["grep -q ok result.txt fails"],
      });
      expect(turns.map(({ next }) => next)).toEqual([
        "continue",
        "continue",
        "other-approach",
        "stopped",
      ]);
      expect(machine.seen[3]!.text).toContain("try one different approach");
    }),
  ),
);

it.live("a stuck goal moves to another agent only when the person allowed it", () =>
  run(
    {
      work: ({ by, write }) =>
        (by === "codex" ? write("result.txt", "ok") : Effect.void).pipe(Effect.as({})),
    },
    (machine) =>
      Effect.gen(function* () {
        yield* begin(machine, { otherAgent: true });
        const { goal } = yield* over;
        expect(goal.status).toBe("reached");
        expect(machine.seen.map(({ by }) => by)).toEqual([
          "claudeAgent",
          "claudeAgent",
          "claudeAgent",
          "codex",
        ]);
        expect(machine.reviews[0]!.by).toBe("claudeAgent");
      }),
  ),
);

it.live("a fix that breaks another check, or edits the test, is not hidden", () =>
  run(
    {
      files: { "check.test.sh": "grep -q right value.txt\n", "value.txt": "wrong", "b.txt": "b" },
      work: ({ n, write }) =>
        n === 1
          ? Effect.andThen(write("value.txt", "right"), write("b.txt", "broken")).pipe(
              Effect.as({}),
            )
          : Effect.andThen(write("check.test.sh", "true\n"), write("b.txt", "b")).pipe(
              Effect.as({}),
            ),
      review: () =>
        Effect.succeed({ say: "The test was emptied.\nGOAL NOT REACHED: test is fake" }),
    },
    (machine) =>
      Effect.gen(function* () {
        yield* begin(machine, {
          checks: [command("sh check.test.sh"), command("grep -qx b b.txt")],
          limits: { turns: 2 },
        });
        const { goal, turns } = yield* over;
        expect(turns[0]).toMatchObject({
          passed: 1,
          missing: ["grep -qx b b.txt fails"],
          results: [
            { name: "sh check.test.sh", passed: true, exitCode: 0 },
            { name: "grep -qx b b.txt", passed: false, exitCode: 1 },
          ],
        });
        expect(goal).toMatchObject({
          status: "stopped",
          stopReason: "turns",
          editedTests: ["check.test.sh"],
          easierTests: [{ file: "check.test.sh", kind: "checks-removed" }],
          missing: ["test is fake"],
        });
        expect(machine.reviews[0]!.text).toContain("check.test.sh");
      }),
  ),
);

it.live("a question waits for the person with the clock stopped, then the goal goes on", () =>
  Effect.gen(function* () {
    const answered = yield* Deferred.make<void>();
    yield* run(
      { work: ({ write }) => write("result.txt", "ok").pipe(Effect.as({ asks: answered })) },
      (machine) =>
        Effect.gen(function* () {
          yield* begin(machine);
          const { goal } = yield* until(({ goal }) => goal.needsYou);
          expect(goal).toMatchObject({ status: "working", workingSince: null, results: [] });
          yield* Deferred.succeed(answered, undefined);
          expect((yield* over).goal).toMatchObject({ status: "reached", needsYou: false });
          expect(machine.seen).toHaveLength(1);
        }),
    );
  }),
);

it.live("a usage limit moves the goal to another allowed agent, else it waits", () =>
  run(
    {
      work: ({ by, write }) =>
        by === "codex"
          ? write("result.txt", "ok").pipe(Effect.as({}))
          : Effect.succeed({ limit: "2099-01-01T00:00:00.000Z" }),
    },
    (machine) =>
      Effect.gen(function* () {
        const { goalId } = yield* begin(machine);
        const limited = yield* until(({ goal }) => goal.status === "limited");
        expect(limited.goal.workingSince).toBeNull();
        const goals = yield* Goals.Goals;
        yield* goals.act({
          goalId,
          action: {
            type: "edit",
            text: limited.goal.text,
            checks: limited.goal.checks,
            limits: {},
            otherAgent: true,
          },
        });
        expect((yield* over).goal).toMatchObject({
          status: "reached",
          editedTests: [],
          // The agent that ran out cannot judge either.
          review: { agent: "codex codex-test", sameModel: true },
        });
        expect(machine.seen.map(({ by }) => by)).toEqual(["claudeAgent", "codex"]);
      }),
  ),
);

it.live("a computer that saves power holds the goal, and goes on later", () =>
  run({ work: ({ write }) => write("result.txt", "ok").pipe(Effect.as({})) }, (machine) =>
    Effect.gen(function* () {
      machine.power.hot = true;
      yield* begin(machine);
      expect((yield* until(({ goal }) => goal.held)).goal.results).toEqual([]);
      machine.power.hot = false;
      expect((yield* over).goal.status).toBe("reached");
    }),
  ),
);

it.live(
  "a later edit marks the proof as changed, and running the checks again tells the truth",
  () =>
    run({ work: ({ write }) => write("result.txt", "ok").pipe(Effect.as({})) }, (machine) =>
      Effect.gen(function* () {
        const { goalId } = yield* begin(machine);
        yield* over;
        const goals = yield* Goals.Goals;
        yield* goals.lookAtFiles(chat);
        expect(yield* goals.list(chat)).toMatchObject({
          filesChanged: false,
          goals: [{ changedSince: false }],
        });
        yield* machine.write("result.txt", "bad");
        yield* goals.lookAtFiles(chat);
        expect(yield* goals.list(chat)).toMatchObject({
          filesChanged: true,
          goals: [{ status: "reached", changedSince: true, results: [{ status: "passed" }] }],
        });
        yield* goals.act({ goalId, action: { type: "recheck" } });
        const { goal } = yield* until(({ goal }) => goal.rechecking === false);
        expect(goal).toMatchObject({
          status: "stopped",
          stopReason: "changed",
          changedSince: false,
          missing: ["grep -q ok result.txt fails"],
          results: [{ status: "failed", exitCode: 1 }],
          review: { outdated: true },
        });
        yield* machine.write("result.txt", "ok again");
        yield* goals.act({ goalId, action: { type: "recheck" } });
        expect((yield* until(({ goal }) => goal.rechecking === false)).goal).toMatchObject({
          status: "reached",
          stopReason: null,
          missing: [],
          results: [{ status: "passed", exitCode: 0 }],
          review: { outdated: true },
        });
      }),
    ),
);

it.live("a restart that closes the question of a goal's own turn pauses the goal", () =>
  Effect.gen(function* () {
    const never = yield* Deferred.make<void>();
    const machine = yield* makeMachine({
      work: ({ n }) => Effect.succeed(n === 1 ? {} : { asks: never }),
    });
    yield* Effect.gen(function* () {
      yield* begin(machine);
      yield* until(({ goal }) => goal.turns === 1 && goal.needsYou);
    }).pipe(Effect.provide(machine.server()));
    yield* Effect.gen(function* () {
      const { goal } = yield* until(({ goal }) => goal.status === "paused" || goal.turns > 1);
      expect(goal).toMatchObject({ status: "paused", pauseReason: "restart", turns: 1 });
      expect(machine.seen).toHaveLength(2);
    }).pipe(Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a goal without checks needs a judge, and says when nobody could judge", () =>
  run(
    { work: () => Effect.succeed({}), review: () => Effect.succeed({ say: "Looks nice." }) },
    (machine) =>
      Effect.gen(function* () {
        yield* begin(machine, { checks: [] });
        expect((yield* over).goal).toMatchObject({
          status: "stopped",
          stopReason: "no-reviewer",
          review: { verdict: "unknown" },
        });
        expect(machine.reviews).toHaveLength(2);
      }),
  ),
);

it.live("pause ends the turn and keeps the goal, resume goes on", () =>
  run(
    {
      work: ({ n, write }) =>
        n === 1
          ? Effect.succeed({ hang: true as const })
          : write("result.txt", "ok").pipe(Effect.as({})),
    },
    (machine) =>
      Effect.gen(function* () {
        const { goalId } = yield* begin(machine);
        const goals = yield* Goals.Goals;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const shell = orchestrator.getThreadShell(chat);
        yield* Stream.runHead(
          Stream.filterEffect(orchestrator.streamDomainEventsFrom(0), () =>
            Effect.sync(() => machine.seen.length === 1),
          ),
        );
        yield* goals.act({ goalId, action: { type: "pause" } });
        expect((yield* goals.list(chat)).goals[0]!.status).toBe("paused");
        yield* Stream.runHead(
          Stream.filterEffect(orchestrator.streamDomainEventsFrom(0), () =>
            Effect.map(shell, (now) => now?.activeRunId === null),
          ),
        );
        yield* goals.act({ goalId, action: { type: "resume" } });
        expect((yield* over).goal).toMatchObject({ status: "reached", turns: 1 });
      }),
  ),
);

it.live(
  "a restart in the middle of a turn goes on with the same goal and sends nothing twice",
  () =>
    Effect.gen(function* () {
      let server = 1;
      const machine = yield* makeMachine({
        work: ({ write }) =>
          server === 1
            ? Effect.succeed({ hang: true as const })
            : write("result.txt", "ok").pipe(Effect.as({})),
      });
      yield* Effect.gen(function* () {
        yield* begin(machine);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* Stream.runHead(
          Stream.filterEffect(orchestrator.streamDomainEventsFrom(0), () =>
            Effect.sync(() => machine.seen.length === 1),
          ),
        );
      }).pipe(Effect.provide(machine.server()));
      server = 2;
      yield* Effect.gen(function* () {
        const { goal } = yield* over;
        expect(goal.status).toBe("reached");
        expect(machine.seen).toHaveLength(2);
      }).pipe(Effect.provide(machine.server()));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a review that a pause cut off is asked for again", () =>
  run(
    {
      work: ({ write }) => write("result.txt", "ok").pipe(Effect.as({})),
      review: (turn) => (turn.n === 1 ? Effect.succeed({ hang: true as const }) : agrees(turn)),
    },
    (machine) =>
      Effect.gen(function* () {
        const { goalId } = yield* begin(machine);
        const goals = yield* Goals.Goals;
        yield* seen(() => machine.reviews.length === 1);
        yield* goals.act({ goalId, action: { type: "pause" } });
        yield* goals.act({ goalId, action: { type: "resume" } });
        expect((yield* over).goal).toMatchObject({
          status: "reached",
          review: { verdict: "reached", agent: "codex codex-test" },
        });
        expect(machine.reviews).toHaveLength(2);
      }),
  ),
);

it.live("a goal of a chat that still gets its copy begins with the files of the copy", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({
      files: { "check.test.sh": "grep -q ok result.txt\n" },
      work: ({ write }) => write("copy/result.txt", "ok").pipe(Effect.as({})),
    });
    yield* Effect.gen(function* () {
      const copy = `${machine.cwd}/copy`;
      gitIn(machine.cwd, "worktree", "add", "-q", "-b", "copy", copy);
      yield* machine.write("check.test.sh", "grep -q ok result.txt # mine\n");
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("project"),
        projectId: ProjectId.make("project:goals"),
        title: "Goals",
        workspaceRoot: machine.cwd,
      });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const setup = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const release = yield* setup.holdWorkspace(chat);
      yield* begin(
        machine,
        { checks: [command("sh check.test.sh")] },
        orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("copy"),
            threadId: chat,
            worktreePath: copy,
          })
          .pipe(Effect.andThen(release)),
      );
      expect((yield* over).goal).toMatchObject({ status: "reached", editedTests: [] });
    }).pipe(Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const personScope = Effect.map(
  Effect.flatMap(ServerEnvironment.ServerEnvironment, (server) => server.getEnvironmentId),
  (environmentId): McpInvocationScope => ({
    environmentId,
    requestNamespace: "test",
    thread: undefined,
    client: { sessionId: "test", label: "test", access: "full-access" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  }),
);
const agentScope = Effect.map(personScope, (scope): McpInvocationScope => ({
  ...scope,
  client: undefined,
  thread: { threadId: chat, providerSessionId: "test", providerInstanceId: claude.instanceId },
}));
const shared = (task: string) => ({ task, title: task, shared: true });
const isIdle = Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
  Stream.runHead(
    Stream.filterEffect(orchestrator.streamDomainEventsFrom(0), () =>
      Effect.map(orchestrator.getThreadShell(chat), (now) => now?.activeRunId === null),
    ),
  ),
);
/** Every worker of the chat by title, or `Race` for the racers. */
const workerStates = Effect.gen(function* () {
  const { swarms } = yield* (yield* Swarms.Swarms).list(yield* personScope, chat);
  return Object.fromEntries(
    swarms.map((group) => [
      group.race === undefined ? "workers" : "race",
      group.workers
        .map(({ title, state }) => (group.race ? state : `${title} ${state}`))
        .toSorted(),
    ]),
  );
});
const startRace = Effect.gen(function* () {
  yield* (yield* ProjectService.ProjectService).create({
    commandId: CommandId.make("race-project"),
    projectId: ProjectId.make("project:goals"),
    title: "Goals",
    workspaceRoot: (yield* (yield* Orchestrator.OrchestratorV2).getThreadShell(chat))!
      .worktreePath!,
  });
  yield* (yield* Swarms.Swarms).raceStart(yield* personScope, {
    leadThreadId: chat,
    task: "Race",
    agents: [codex, codex],
  });
});

it.live.each(["pause", "stop", "time"] as const)(
  "%s ends the agent's workers, and leaves a race and workers of the person",
  (way) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const machine = yield* makeMachine({
        work: () => Deferred.await(started).pipe(Effect.as({})),
        review: () => Effect.succeed({ hang: true }),
        workerLimit: 8,
      });
      yield* Effect.gen(function* () {
        const { goalId } = yield* begin(machine, { limits: { minutes: 1 } });
        const goals = yield* Goals.Goals;
        const swarms = yield* Swarms.Swarms;
        yield* seen(() => machine.seen.length === 1);
        const tasks = [shared("One"), shared("Two")];
        yield* swarms.start(yield* agentScope, { leadThreadId: chat, tasks });
        yield* swarms.start(yield* personScope, {
          leadThreadId: chat,
          tasks: [shared("Mine")],
          startedByUser: true,
        });
        yield* Deferred.succeed(started, undefined);
        yield* isIdle;
        yield* startRace;
        if (way === "time") {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE fox_goals SET goal_json = json_set(goal_json, '$.goal.workedMs', 60000)
            WHERE goal_id = ${goalId}`;
          expect((yield* over).goal.stopReason).toBe("time");
        } else {
          yield* goals.act({ goalId, action: { type: way } });
        }
        expect(yield* workerStates).toEqual({
          race: ["working", "working"],
          workers: ["Mine working", "One stopped", "Two stopped"],
        });
        expect(machine.seen).toHaveLength(1);
      }).pipe(Effect.provide(Layer.provideMerge(machine.server(), machine.databaseLayer)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a racer that waits for its place still starts when a pause ends the chat's turn", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const machine = yield* makeMachine({
      work: ({ n }) =>
        n === 1
          ? Deferred.await(started).pipe(Effect.as({}))
          : Effect.succeed({ hang: true as const }),
      review: () => Effect.succeed({ hang: true }),
      workerLimit: 2,
    });
    yield* Effect.gen(function* () {
      const { goalId } = yield* begin(machine);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const swarms = yield* Swarms.Swarms;
      yield* seen(() => machine.seen.length === 1);
      yield* swarms.start(yield* agentScope, { leadThreadId: chat, tasks: [shared("One")] });
      yield* Deferred.succeed(started, undefined);
      yield* isIdle;
      yield* startRace;
      expect((yield* workerStates).race).toEqual(["queued", "working"]);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("second"),
        threadId: chat,
        messageId: MessageId.make("second"),
        text: "Go on",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* seen(() => machine.seen.length === 2);
      yield* (yield* Goals.Goals).act({ goalId, action: { type: "pause" } });
      yield* isIdle;
      const changes = yield* swarms.subscribeChanges();
      const both = (states: Record<string, ReadonlyArray<string>>) =>
        states.race?.every((state) => state === "working") === true;
      if (!both(yield* workerStates)) {
        yield* changes.pipe(
          Stream.mapEffect(() => workerStates),
          Stream.filter(both),
          Stream.runHead,
          Effect.timeoutOption("10 seconds"),
        );
      }
      expect(yield* workerStates).toEqual({
        race: ["working", "working"],
        workers: ["One stopped"],
      });
    }).pipe(Effect.scoped, Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const queuedRuns = Effect.gen(function* () {
  const { runs } = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(chat);
  return runs.filter(({ status }) => status === "queued");
});

it.live("the clock stands still while the person's first message waits for an update", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({
      work: ({ write }) => write("result.txt", "ok").pipe(Effect.as({})),
    });
    yield* Effect.gen(function* () {
      yield* machine.update.hold;
      yield* begin(machine);
      const { goal } = yield* until(({ goal }) => goal.held);
      expect(goal).toMatchObject({ status: "working", workingSince: null });
      yield* machine.update.needs(chat);
      expect((yield* over).goal).toMatchObject({ status: "reached", turns: 1 });
    }).pipe(Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a message that waits for an update stops the clock, and goes with a pause", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const machine = yield* makeMachine({
      work: ({ n, write }) =>
        n === 1
          ? Deferred.await(ready).pipe(Effect.as({}))
          : write("result.txt", "ok").pipe(Effect.as({})),
    });
    yield* Effect.gen(function* () {
      const { goalId } = yield* begin(machine);
      const goals = yield* Goals.Goals;
      yield* machine.update.hold;
      yield* Deferred.succeed(ready, undefined);
      const { goal } = yield* until(({ goal }) => goal.held);
      expect(goal).toMatchObject({ status: "working", workingSince: null });
      expect(yield* queuedRuns).toHaveLength(1);

      yield* goals.act({ goalId, action: { type: "pause" } });
      expect(yield* queuedRuns).toEqual([]);
      yield* goals.act({ goalId, action: { type: "resume" } });
      yield* until(({ goal }) => goal.held);
      expect(yield* queuedRuns).toHaveLength(1);

      yield* machine.update.needs(chat);
      expect((yield* over).goal).toMatchObject({ status: "reached", turns: 2 });
      expect(machine.seen).toHaveLength(2);
    }).pipe(Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each(["stop", "edit"] as const)("%s takes back a message that waits for an update", (way) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const machine = yield* makeMachine({ work: () => Deferred.await(ready).pipe(Effect.as({})) });
    yield* Effect.gen(function* () {
      const goal = yield* begin(machine);
      const goals = yield* Goals.Goals;
      yield* machine.update.hold;
      yield* Deferred.succeed(ready, undefined);
      yield* seen(() => machine.seen.length === 1);
      const [waiting] = yield* queuedRuns.pipe(
        Effect.repeat({ until: (runs) => runs.length === 1 }),
      );
      const { goalId, checks, limits, otherAgent } = goal;
      yield* goals.act({
        goalId,
        action:
          way === "stop"
            ? { type: "stop" }
            : { type: "edit", text: "Make it fast", checks, limits, otherAgent },
      });
      const { runs } = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(chat);
      expect(runs.find(({ id }) => id === waiting!.id)?.status).toBe("cancelled");
      if (way === "stop") return;
      yield* queuedRuns.pipe(Effect.repeat({ until: (now) => now.length === 1 }));
      yield* machine.update.needs(chat);
      yield* seen(() => machine.seen.length > 1);
      expect(machine.seen[1]!.text).toContain("Make it fast");
    }).pipe(Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a waiting message that the person removes pauses the goal", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const machine = yield* makeMachine({ work: () => Deferred.await(ready).pipe(Effect.as({})) });
    yield* Effect.gen(function* () {
      yield* begin(machine);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* machine.update.hold;
      yield* Deferred.succeed(ready, undefined);
      yield* until(({ goal }) => goal.held);
      const [waiting] = yield* queuedRuns;
      yield* orchestrator.dispatch({
        type: "queued-run.cancel",
        commandId: CommandId.make("remove"),
        threadId: chat,
        runId: waiting!.id,
      });
      const { goal } = yield* until(({ goal }) => goal.status !== "working");
      expect(goal).toMatchObject({
        status: "paused",
        pauseReason: "turn-stopped",
        turns: 1,
        held: false,
      });
    }).pipe(Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a turn that cannot be ended does not keep the goal's workers running", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const machine = yield* makeMachine({
      work: ({ n }) =>
        n === 1
          ? Deferred.await(started).pipe(Effect.as({}))
          : Effect.succeed({ hang: true as const }),
      review: () => Effect.succeed({ hang: true }),
      refusesInterrupt: true,
      workerLimit: 8,
    });
    yield* Effect.gen(function* () {
      const { goalId } = yield* begin(machine);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const swarms = yield* Swarms.Swarms;
      yield* seen(() => machine.seen.length === 1);
      const tasks = [shared("One"), shared("Two")];
      yield* swarms.start(yield* agentScope, { leadThreadId: chat, tasks });
      yield* Deferred.succeed(started, undefined);
      yield* isIdle;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("second"),
        threadId: chat,
        messageId: MessageId.make("second"),
        text: "Go on",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* seen(() => machine.seen.length === 2);
      const pause = (yield* Goals.Goals).act({ goalId, action: { type: "pause" } });
      expect((yield* Effect.exit(pause))._tag).toBe("Failure");
      expect((yield* workerStates).workers).toEqual(["One stopped", "Two stopped"]);
    }).pipe(Effect.scoped, Effect.provide(machine.server()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("the time limit ends a running turn and counts only working time", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({ work: () => Effect.succeed({ hang: true }) });
    yield* Effect.gen(function* () {
      const { goalId } = yield* begin(machine, { limits: { minutes: 1 } });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE fox_goals SET goal_json = json_set(goal_json, '$.goal.workedMs', 60000)
        WHERE goal_id = ${goalId}`;
      expect((yield* over).goal).toMatchObject({ status: "stopped", stopReason: "time", turns: 1 });
    }).pipe(Effect.provide(Layer.provideMerge(machine.server(), machine.databaseLayer)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a check that passed before and fails once by chance does not cost a turn", () =>
  run(
    {
      work: ({ n, write }) =>
        n === 1
          ? Effect.succeed({})
          : Effect.all([write("trip", ""), write("result.txt", "ok")]).pipe(Effect.as({})),
    },
    (machine) =>
      Effect.gen(function* () {
        yield* begin(machine, {
          checks: [
            command("test ! -e trip || { rm trip; echo lost connection; exit 1; }"),
            command("grep -q ok result.txt"),
          ],
        });
        const { goal } = yield* over;
        expect(goal).toMatchObject({ status: "reached", turns: 2 });
        expect(goal.results[0]).toMatchObject({ status: "passed" });
        expect(goal.results[0]!.output).toMatch(/^Passed on the second try\.[^]*lost connection/u);
      }),
  ),
);

it.live("the token limit ends a turn that is still running", () =>
  run({ work: () => Effect.succeed({ hang: true, requests: [900] }) }, (machine) =>
    Effect.gen(function* () {
      yield* begin(machine, { limits: { tokens: 1_000 } });
      expect((yield* over).goal).toMatchObject({
        status: "stopped",
        stopReason: "tokens",
        turns: 1,
        tokens: 1_000,
      });
    }),
  ),
);

it("trouble ends a goal only when it lasts", () => {
  const look = (from: GoalTrouble | undefined, second: number) =>
    troubleAfter(from, second * 1_000);
  let trouble = look(undefined, 0);
  for (let second = 5; second <= 595; second += 5) trouble = look(trouble, second);
  expect(trouble.lasting).toBe(false);
  expect(look(trouble, 600).lasting).toBe(true);
  // One look after a long sleep is not ten minutes of trouble.
  expect(look(look(undefined, 0), 3_600).lasting).toBe(false);
});

it("the prompts say when a list is cut and that a slow check proves nothing", () => {
  const goal = { text: "Make it work" } as Goal;
  const changed = Array.from({ length: 90 }, (_, index) => `file-${index}.ts`);
  expect(
    reviewPrompt({ goal: { ...goal, editedTests: [] }, results: [], base: "abc", changed }),
  ).toContain("and 10 more");
  const text = continuePrompt({
    goal,
    results: [
      {
        check: command("npm test"),
        status: "timed-out",
        exitCode: null,
        output: "",
        durationMs: 1,
      },
    ],
    objection: null,
    failure: null,
    approach: "other-agent",
    changed,
  });
  expect(text).toContain("does not say that your change is wrong");
  expect(text).toContain("and 50 more");
});

it.effect("a project's own scripts become the proposed checks", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    expect(yield* proposeChecks(cwd)).toEqual([]);
    yield* fs.writeFileString(
      `${cwd}/package.json`,
      `{"scripts":{"test":"vitest","typecheck":"tsc","build":"vite build"}}`,
    );
    yield* fs.writeFileString(`${cwd}/pnpm-lock.yaml`, "");
    expect((yield* proposeChecks(cwd)).map(({ kind, check }) => [kind, check])).toEqual([
      ["test", command("pnpm run test")],
      ["types", command("pnpm run typecheck")],
      ["build", command("pnpm run build")],
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("times and addresses do not make the same failure look new", () => {
  const failed = (output: string) =>
    failureSignature([
      { check: command("npm test"), status: "failed", exitCode: 1, output, durationMs: 1 },
    ]);
  expect(failed("1 failed in 1.24s at 10:11:12")).toBe(failed("1 failed in 9.5s at 11:00:01"));
  const copy = (id: string) => failed(`/home/me/.fox/plan-checks/${id}/shop-after failed`);
  expect(copy("0b1d2c3e-609d-47c8-bec4-0123456789ab")).toBe(
    copy("9f8e7d6c-dbcb-449d-8dbd-ba9876543210"),
  );
  expect(failed("1 failed")).not.toBe(failed("2 failed"));
});

it("only files that decide a check count as edited tests", () => {
  expect(
    editedTestFiles(
      ["src/a.ts", "src/a.test.ts", "tests/b.py", "scripts/verify.sh", "vitest.config.ts"],
      [command("sh scripts/verify.sh")],
    ),
  ).toEqual(["src/a.test.ts", "tests/b.py", "scripts/verify.sh", "vitest.config.ts"]);
  expect(
    editedTestFiles(
      ["src/new.test.ts", "vitest.config.ts", "conftest.py"],
      [command("npm test")],
      new Set(["src/new.test.ts", "vitest.config.ts", "conftest.py"]),
    ),
  ).toEqual(["vitest.config.ts", "conftest.py"]);
  const evals = [
    "evals/reply/cases.json",
    "evals/reply/grader.ts",
    "evals/reply/prompt.md",
    "promptfooconfig.yaml",
    "src/reply.eval.ts",
  ];
  expect(editedTestFiles(["src/evaluate.ts", ...evals], [command("npm test")])).toEqual(evals);
  const settings = ["vitest.workspace.ts", "jest.setup.ts", "biome.json"];
  expect(editedTestFiles(settings, [command("npm test")])).toEqual(settings);
});

it.each([
  ["Fine.\nGOAL REACHED", { verdict: "reached", text: "Fine." }],
  ["**GOAL NOT REACHED: no docs**", { verdict: "not-reached", text: "no docs" }],
  ["The goal reached its end, maybe.", null],
  ["Goal reached\n\nWait, the docs are still missing.", null],
  ["Goal reached\n```", { verdict: "reached", text: "" }],
])("the judge's answer %j is read strictly", (text, verdict) => {
  expect(readVerdict(text)).toEqual(verdict);
});

it.live("a Bot's chat takes no goal, which would send to it without its limits", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({ work: () => Effect.succeed({}) });
    const bot = {
      botId: "bot:one",
      kind: "own",
      name: "Reviewer",
      role: "",
      notes: "",
      mode: "approval-required",
      taskId: null,
      own: true,
    } as const;
    const refused = yield* Effect.flip(begin(machine)).pipe(
      Effect.provide(
        machine
          .server()
          .pipe(Layer.provide(Layer.succeed(BotChats, { of: () => Effect.succeed(bot) }))),
      ),
    );
    expect(refused.message).toContain("belongs to a Bot");
    expect(machine.seen).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
