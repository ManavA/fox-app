import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { WorkflowHook, WorkflowRun } from "@t3tools/contracts/workflow";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import { BotChats } from "../../../bots/BotChats.ts";
import * as WorkflowOffers from "../../../workflows/WorkflowOffers.ts";
import * as WorkflowRuntime from "../../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as WorkflowHandlers from "./handlers.ts";
import { WorkflowToolkit } from "./tools.ts";

const fullAccess = { sessionId: "session-1", label: "fox-app CLI", access: "full-access" } as const;
const supervised = { sessionId: "session-2", label: "Bot", access: "approval-required" } as const;

const emptyFolder = WorkflowRuntime.WorkflowDefinitions.of({
  read: Effect.succeed({
    directory: "/workflows",
    single: false,
    files: [],
    problems: [],
    revision: 0,
    problem: null,
  }),
  save: () => Effect.succeed({ changed: true, problems: [] }),
  remove: () => Effect.succeed({ changed: true, problems: [] }),
  refresh: Effect.void,
});

const handlersWith = (
  workflows: Partial<Workflows.Workflows["Service"]>,
  scope: Partial<McpInvocationContext.McpInvocationScope> = {},
  definitions: Partial<WorkflowRuntime.WorkflowDefinitions["Service"]> = {},
  offer: WorkflowOffers.WorkflowOffers["Service"]["offer"] = () => Effect.succeed(false),
) =>
  McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeCrypto.layer,
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:workflow"),
          requestNamespace: "client:workflow",
          thread: undefined,
          client: fullAccess,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          ...scope,
        }),
        Layer.succeed(WorkflowRuntime.WorkflowDefinitions, { ...emptyFolder, ...definitions }),
        Layer.succeed(WorkflowOffers.WorkflowOffers, { offer }),
        Layer.succeed(
          Workflows.Workflows,
          Workflows.Workflows.of({ ...Workflows.disabled, ...workflows }),
        ),
      ),
    ),
  );

type WorkflowCallInput = { readonly [key: string]: Schema.Json };

const makeRun = (runId: string): WorkflowRun => ({
  runId,
  workflow: "review",
  version: 1,
  title: runId,
  status: "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-20T00:00:00.000Z",
  updatedAt: "2026-11-20T00:00:00.000Z",
  endedAt: "2026-11-20T00:00:00.000Z",
});

const emptyRun = { run: makeRun("run-1"), steps: [], references: [], questions: [] };
const call = (input: WorkflowCallInput) =>
  Effect.gen(function* () {
    const toolkit = yield* WorkflowToolkit;
    return yield* toolkit.handle("t3_workflow", input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

const changes: ReadonlyArray<WorkflowCallInput> = [
  { action: "start", workflow: "release", idempotencyKey: "trial" },
  { action: "watch", input: { url: "https://example.com", rule: { change: true } } },
  { action: "signal", runId: "run-1", wait: "review", value: { choice: "yes" } },
  { action: "resume", runId: "run-1" },
  { action: "cancel", runId: "run-1" },
  { action: "withdraw", runId: "run-1", wait: "review" },
  { action: "store_set", key: "switch", value: true },
  { action: "store_delete", key: "switch" },
];

it.effect("a caller below the broadest mode reads runs but does not start or change them", () =>
  Effect.gen(function* () {
    const reached: Array<string> = [];
    const reach = (name: string) => () => Effect.sync(() => void reached.push(name));
    const results = yield* Effect.forEach(
      [...changes, { action: "list" as const }, { action: "questions" as const }],
      call,
    ).pipe(
      Effect.provide(
        handlersWith(
          {
            start: () => Effect.sync(() => (reached.push("start"), { runId: "run-1" })),
            signal: () => Effect.sync(() => (reached.push("signal"), "delivered" as const)),
            resume: reach("resume"),
            cancel: reach("cancel"),
            withdraw: () => Effect.sync(() => (reached.push("withdraw"), "withdrawn" as const)),
            storeSet: reach("storeSet"),
            storeDelete: reach("storeDelete"),
            list: () => Effect.succeed([]),
            questions: Effect.succeed([]),
          },
          { client: supervised },
        ),
      ),
    );
    for (const result of results.slice(0, changes.length)) {
      expect(result).toMatchObject({ code: "capability_denied" });
    }
    expect(reached).toEqual([]);
    expect(results.slice(changes.length)).toEqual([{ runs: [] }, { questions: [] }]);
  }),
);

it.effect("hook paths go only to a caller at the broadest mode", () =>
  Effect.gen(function* () {
    const hooks: ReadonlyArray<WorkflowHook> = [
      { workflow: "release", name: "push", path: "/api/hooks/wf-release.push/token" },
    ];
    const read = (client: McpInvocationContext.McpClientCaller) =>
      call({ action: "hooks" }).pipe(
        Effect.provide(handlersWith({ hooks: Effect.succeed(hooks) }, { client })),
      );
    expect(yield* read(fullAccess)).toEqual({ hooks });
    const refused = yield* read(supervised);
    expect(refused).toMatchObject({ code: "capability_denied" });
    expect(JSON.stringify(refused)).not.toContain("token");
  }),
);

it.effect("under an administrator's ceiling, a caller at the ceiling starts runs", () =>
  Effect.gen(function* () {
    const start: WorkflowCallInput = {
      action: "start",
      workflow: "release",
      idempotencyKey: "trial",
    };
    const started: Array<string> = [];
    const workflows = {
      start: (name: string) => Effect.sync(() => (started.push(name), { runId: "run-1" })),
      get: () => Effect.succeed(emptyRun),
    };
    const narrowedTo = (runtimeMode: "auto" | "approval-required") => ({
      runtimeModeCeiling: "auto" as const,
      client: { ...fullAccess, narrowedTo: { runtimeMode, interactionMode: "default" as const } },
    });
    expect(
      yield* call(start).pipe(Effect.provide(handlersWith(workflows, narrowedTo("auto")))),
    ).toEqual(emptyRun);
    expect(started).toEqual(["release"]);
    expect(
      yield* call(start).pipe(
        Effect.provide(handlersWith(workflows, narrowedTo("approval-required"))),
      ),
    ).toMatchObject({ code: "capability_denied" });
    expect(started).toEqual(["release"]);
  }),
);

it.effect(
  "the server refuses a thread's call, so no answer sent through the tool lacks a client",
  () =>
    Effect.gen(function* () {
      const named: Array<string | undefined> = [];
      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:workflow"),
        requestNamespace: "client:workflow",
        thread: undefined,
        client: fullAccess,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      };
      const thread = {
        threadId: ThreadId.make("thread:triage"),
        providerSessionId: "provider:triage",
        providerInstanceId: ProviderInstanceId.make("codex"),
      };
      const result = yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const answer = (invocation: McpInvocationContext.McpInvocationScope) =>
          server
            .callTool({
              name: "t3_workflow",
              arguments: {
                action: "signal",
                runId: "run-1",
                wait: "review",
                value: { choice: "Yes" },
              },
            })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
              Effect.provideService(
                McpSchema.McpServerClient,
                McpSchema.McpServerClient.of({
                  clientId: 1,
                  protocolVersion: "2025-06-18",
                  clientCapabilities: {},
                  clientInfo: { name: "workflow-test", version: "1" },
                  initializePayload: {
                    protocolVersion: "2025-06-18",
                    capabilities: {},
                    clientInfo: { name: "workflow-test", version: "1" },
                  },
                  getClient: Effect.die("unused"),
                }),
              ),
            );
        // A full-access thread with every capability, and with or without a client beside it.
        const refusals = yield* Effect.forEach(
          [
            { ...scope, client: undefined, thread },
            { ...scope, thread },
          ],
          (invocation) => answer(invocation).pipe(Effect.flip),
        );
        const sent = yield* answer(scope);
        return { refusals: refusals.map((error) => error.message), sent: sent.isError };
      }).pipe(
        Effect.provide(
          McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer).pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provide(NodeCrypto.layer),
            Layer.provide(Layer.succeed(WorkflowRuntime.WorkflowDefinitions, emptyFolder)),
            Layer.provide(
              Layer.succeed(WorkflowOffers.WorkflowOffers, { offer: () => Effect.succeed(false) }),
            ),
            Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
            Layer.provide(
              Layer.succeed(
                Workflows.Workflows,
                Workflows.Workflows.of({
                  ...Workflows.disabled,
                  signal: (_address, _value, options) =>
                    Effect.sync(() => (named.push(options.answeredBy), "delivered" as const)),
                }),
              ),
            ),
          ),
        ),
      );
      expect(result.refusals).toEqual([
        "Tool 't3_workflow' not found",
        "Tool 't3_workflow' not found",
      ]);
      expect(result.sent).toBe(false);
      expect(named).toEqual(["fox-app CLI"]);
    }),
);

it.effect("a paged list asks for one run more than its limit to say whether more follow", () =>
  Effect.gen(function* () {
    const asked: Array<unknown> = [];
    const runs = ["r1", "r2", "r3"].map(makeRun);
    const workflows = {
      list: (filter?: { readonly limit?: number }) =>
        Effect.sync(() => (asked.push(filter), runs.slice(0, filter?.limit))),
    };
    const listed = (input: WorkflowCallInput) =>
      call({ action: "list", ...input }).pipe(Effect.provide(handlersWith(workflows)));
    expect(yield* listed({ limit: 2 })).toEqual({ runs: runs.slice(0, 2), more: true });
    expect(yield* listed({ limit: 3, before: "r0" })).toEqual({ runs, more: false });
    expect(yield* listed({})).toEqual({ runs });
    expect(asked).toEqual([{ limit: 3 }, { limit: 4, before: "r0" }, {}]);
  }),
);

it.effect("the first watch adds the recipe, and a later one keeps the person's file", () =>
  Effect.gen(function* () {
    const saved: Array<string> = [];
    const started: Array<unknown> = [];
    const definitions = (workflows: ReadonlyArray<string>) => ({
      read: Effect.succeed({
        directory: "/workflows",
        single: false,
        files: [{ name: "mine.ts", source: "", workflows, problems: [] }],
        problems: [],
        revision: 1,
        problem: null,
      }),
      save: (name: string) =>
        Effect.sync(() => (saved.push(name), { changed: true, problems: [] })),
    });
    const workflows = {
      start: (name: string, input: unknown) =>
        Effect.sync(() => (started.push([name, input]), { runId: "run-1" })),
      waitFor: () => Effect.succeed(makeRun("run-1")),
      get: () => Effect.succeed(emptyRun),
    };
    const input = { url: "https://example.com", rule: { change: true } };
    for (const defined of [["other@1"], ["other@1", "watch-page@1"]]) {
      yield* call({ action: "watch", input }).pipe(
        Effect.provide(handlersWith(workflows, {}, definitions(defined))),
      );
    }
    expect(saved).toEqual(["watch-page.js"]);
    expect(started).toEqual([
      ["watch-page", input],
      ["watch-page", input],
    ]);
  }),
);

it.effect(
  "with workflows off, a chat's watch offers to turn them on; without a chat it says how",
  () =>
    Effect.gen(function* () {
      const offered: Array<string> = [];
      const watch = (threadId?: ThreadId) =>
        call({
          action: "watch",
          input: { url: "https://example.com", rule: { change: true } },
          ...(threadId === undefined ? {} : { threadId }),
        }).pipe(
          Effect.provide(
            handlersWith(
              Workflows.off,
              {},
              {
                save: () =>
                  Effect.succeed({ changed: false, problems: [{ message: Workflows.OFF }] }),
              },
              (id) =>
                Effect.sync(() => {
                  offered.push(id);
                  return true;
                }),
            ),
          ),
        );
      expect(yield* watch(ThreadId.make("chat"))).toMatchObject({
        message: expect.stringContaining("a card in this chat"),
      });
      expect(yield* watch()).toMatchObject({ message: Workflows.OFF });
      expect(offered).toEqual(["chat"]);
    }),
);

it.effect("a Bot's agent starts no workflow, which would run apart from the Bot's limits", () =>
  Effect.gen(function* () {
    const started: Array<string> = [];
    const bot = {
      botId: "bot:one",
      kind: "own",
      name: "Reviewer",
      role: "",
      notes: "",
      mode: "full-access",
      taskId: null,
      own: true,
    } as const;
    const result = yield* call(changes[0]!).pipe(
      Effect.provide(
        handlersWith(
          {
            start: (name) =>
              Effect.sync(() => {
                started.push(name);
                return { runId: "run-1" };
              }),
          },
          {
            client: undefined,
            thread: {
              threadId: ThreadId.make("thread:bot"),
              providerSessionId: "session",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
          },
        ).pipe(Layer.provideMerge(Layer.succeed(BotChats, { of: () => Effect.succeed(bot) }))),
      ),
    );
    expect(result).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "capability_denied" });
    expect(started).toEqual([]);
  }),
);
