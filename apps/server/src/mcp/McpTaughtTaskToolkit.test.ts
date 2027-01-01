import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TaskRun } from "@t3tools/contracts/taughtTasks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpServer from "effect/ai/McpServer";
import * as McpSchema from "effect/ai/McpSchema";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as TaughtTasks from "../taughtTasks/TaughtTasks.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const chat = ThreadId.make("thread-task");

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const setup = (runtimeMode: "full-access" | "auto-accept-edits") => {
  const calls: Array<unknown> = [];
  let status: TaskRun["status"] = "running";
  const run = (): TaskRun => ({ id: "run1", name: "report", status, done: 2 });
  const layerThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (id) =>
          Effect.sync(() => ({
            ...McpToolAccessTestkit.liveThreadShell(id, { runtimeMode }),
            latestUserMessageAt: DateTime.makeUnsafe(1),
            latestUserAuthoredMessageAt: DateTime.makeUnsafe(1),
          })),
      }),
    ),
  );
  const layer = McpHttpServer.layerTaughtTaskToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(
      Layer.succeed(TaughtTasks.TaughtTasks, {
        find: (name: string) => Effect.succeed({ projectId: null, name }),
        run: (input: unknown, caller: { readonly threadId: ThreadId }) =>
          Effect.sync(() => {
            calls.push([input, caller.threadId]);
            return run();
          }),
        settled: (_: string, threadId: ThreadId) =>
          Effect.sync(() => {
            calls.push(["settled", threadId]);
            return run();
          }),
        answer: (input: unknown) => Effect.sync(() => void calls.push(input)),
      } as never),
    ),
    Layer.provideMerge(layerThreads),
    Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-taught-task" })),
  );
  return {
    calls,
    layer,
    set: (next: TaskRun["status"]) => {
      status = next;
    },
  };
};

const call = (args: Record<string, unknown>) =>
  Effect.flatMap(McpServer.McpServer, (server) =>
    server.callTool({ name: "computer_task", arguments: args }).pipe(
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment-task-test"),
        requestNamespace: "task-test",
        thread: {
          threadId: chat,
          providerSessionId: "session-task",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        computerControl: true,
        issuedAt: 1,
      }),
    ),
  );

it.effect("runs a taught task for a chat, but never answers what only a person may", () => {
  const { calls, layer, set } = setup("full-access");
  return Effect.gen(function* () {
    const values = [{ field: "name", value: "Costs" }];
    expect((yield* call({ task: "report", values })).isError).toBe(false);
    expect(calls).toEqual([
      [{ task: { projectId: null, name: "report" }, values, stepwise: false }, chat],
      ["settled", chat],
    ]);
    calls.length = 0;
    set("asks");
    const asked = yield* call({ run: "run1", use: "7" });
    expect(asked.structuredContent).toMatchObject({ status: "asks" });
    expect(calls).toEqual([
      ["settled", chat],
      ["settled", chat],
    ]);
    set("find");
    yield* call({ run: "run1", use: "7" });
    expect(calls).toContainEqual({ run: "run1", answer: { use: "7" } });
    expect((yield* call({})).isError).toBe(true);
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("needs Full access", () => {
  const { calls, layer } = setup("auto-accept-edits");
  return Effect.gen(function* () {
    const refused = yield* call({ task: "report" });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("Full access");
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layer), Effect.scoped);
});
