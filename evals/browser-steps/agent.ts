// A scripted agent on Fox's real browser tools. It does what a model does between calls, minus the
// thinking: read the page, find the control in the tree, act, and look again.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../apps/server/src/config.ts";
import * as ServerEnvironment from "../../apps/server/src/environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../../apps/server/src/mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../apps/server/src/mcp/McpToolAccess.ts";
import { liveThreadsLayer } from "../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import * as Broker from "../../apps/server/src/mcp/PreviewAutomationBroker.ts";
import {
  layerSnapshot,
  layerStandard,
} from "../../apps/server/src/mcp/toolkits/preview/handlers.ts";
import {
  PreviewSnapshotToolkit,
  PreviewStandardToolkit,
} from "../../apps/server/src/mcp/toolkits/preview/tools.ts";
import * as DesktopBrowserChannel from "../../apps/server/src/preview/DesktopBrowserChannel.ts";
import * as Manager from "../../apps/server/src/preview/Manager.ts";
import * as PreviewAgentActivity from "../../apps/server/src/preview/PreviewAgentActivity.ts";
import * as PreviewBrowser from "../../apps/server/src/preview/PreviewBrowser.ts";
import * as ServerBrowser from "../../apps/server/src/preview/ServerBrowser.ts";
import type { BrowserCase, BrowserStep, Target } from "./cases.ts";

/** `single`: one action per call, and a snapshot to see what it did. `steps`: one call for them all. */
export type Style = "single" | "steps";

export interface CaseRun {
  readonly id: string;
  readonly style: Style;
  readonly passed: boolean;
  readonly ms: number;
  readonly calls: number;
  /** What the agent has to read, in characters. */
  readonly read: number;
  readonly note: string;
}

class CaseStopped extends Schema.TaggedError<CaseStopped>()("CaseStopped", {
  message: Schema.String,
}) {}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const environmentId = EnvironmentId.make("browser-steps");

export const browserLayer = (executable: string) =>
  ServerBrowser.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Broker.layer,
        Manager.layer,
        DesktopBrowserChannel.layer,
        PreviewAgentActivity.layer,
        liveThreadsLayer,
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(environmentId),
          getDescriptor: Effect.die("unused descriptor"),
        }),
        Layer.succeed(PreviewBrowser.PreviewBrowser, {
          executable: Effect.succeed(executable),
          installed: Effect.succeedSome(executable),
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "browser-steps-" })),
    Layer.provideMerge(NodeCrypto.layer),
  );

const targetOf = (step: BrowserStep): Target =>
  "click" in step ? step.click : "type" in step ? step.into : step.from;

const actionOf = (step: BrowserStep, locator: string) =>
  "click" in step
    ? ({ action: "click", locator } as const)
    : "type" in step
      ? ({ action: "type", locator, text: step.type } as const)
      : ({ action: "select", locator, values: [step.choose] } as const);

/** The first control in the tree with this role and name. */
const refIn = (tree: string, target: Target) => {
  const start = `- ${target.role} ${JSON.stringify(target.name)}`;
  const line = tree.split("\n").find((entry) => entry.trimStart().startsWith(start));
  const ref = line && /\[ref=([^\]]+)\]/.exec(line)?.[1];
  return ref ? `aria-ref=${ref}` : undefined;
};

const byName = (target: Target) => `role=${target.role}[name=${JSON.stringify(target.name)}s]`;

export const runCase = Effect.fn("browserSteps.runCase")(function* (
  entry: BrowserCase,
  start: string,
  style: Style,
) {
  const standard = yield* PreviewStandardToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
  );
  const looking = yield* PreviewSnapshotToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(layerSnapshot)),
  );
  let calls = 0;
  let read = 0;
  const answered = <E, R>(
    results: Effect.Effect<Stream.Stream<{ readonly result: unknown }, E, R>, E, R>,
  ) =>
    results.pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((all) => Array.from(all).at(-1)?.result),
      Effect.tap((result) =>
        encodeJson(result).pipe(
          Effect.map((text) => {
            calls++;
            read += text.length;
          }),
        ),
      ),
    );
  const look = Effect.suspend(() => answered(looking.handle("preview_snapshot", {}))).pipe(
    Effect.map((result) => String((result as { accessibilityTree?: unknown }).accessibilityTree)),
  );
  /** A page can still be drawing; a model looks again too. */
  const lookFor = Effect.fnUntraced(function* (target: Target) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const ref = refIn(yield* look, target);
      if (ref) return ref;
      yield* Effect.sleep("100 millis");
    }
    return yield* new CaseStopped({ message: `Never saw ${target.role} "${target.name}".` });
  });

  const opened = (yield* answered(
    standard.handle("preview_open", { show: false, reuseExistingTab: false }),
  )) as { readonly tabId?: unknown };
  if (!opened.tabId) return yield* new CaseStopped({ message: "No tab opened." });
  calls = 0;
  read = 0;
  const began = yield* Clock.currentTimeMillis;

  const work = Effect.gen(function* () {
    if (style === "single") {
      yield* answered(standard.handle("preview_navigate", { url: start, readiness: "load" }));
      for (const step of entry.steps) {
        const ref = yield* lookFor(targetOf(step));
        yield* answered(standard.handle("preview_act", actionOf(step, ref)));
      }
      yield* look;
      return "";
    }
    yield* answered(standard.handle("preview_navigate", { url: start }));
    const tree = yield* look;
    const result = (yield* answered(
      standard.handle("preview_act", {
        steps: entry.steps.map((step) => {
          const target = targetOf(step);
          return actionOf(step, refIn(tree, target) ?? byName(target));
        }),
      } as never),
    )) as { readonly failed?: { readonly message: string } };
    return result.failed?.message ?? "";
  });
  const note = yield* work.pipe(
    Effect.catch((cause) => Effect.succeed(cause instanceof Error ? cause.message : String(cause))),
  );
  const ms = (yield* Clock.currentTimeMillis) - began;
  const spent = { calls, read };
  const checked = yield* answered(
    standard.handle("preview_evaluate", { expression: entry.done }),
  ).pipe(
    Effect.map((result) => (result as { value?: unknown }).value === true),
    Effect.orElseSucceed(() => false),
  );
  // An agent may only have a few tabs open.
  const { broker, scope } = yield* Effect.all({
    broker: Broker.PreviewAutomationBroker,
    scope: McpInvocationContext.requireThreadMcpCapability("preview"),
  });
  yield* broker.invoke({ scope, operation: "close", input: {} }).pipe(Effect.ignore);
  return { id: entry.id, style, passed: checked, ms, ...spent, note } satisfies CaseRun;
});

/** Each run is its own thread, so it starts with a new tab. */
export const asThread = (name: string) =>
  Effect.provideService(McpInvocationContext.McpInvocationContext, {
    environmentId,
    requestNamespace: name,
    thread: {
      threadId: ThreadId.make(name),
      providerSessionId: name,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"] as const),
    issuedAt: 1,
  });
