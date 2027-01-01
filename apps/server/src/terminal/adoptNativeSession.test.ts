import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TerminalSessionLookupError } from "@t3tools/contracts/terminal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AcpRegistrySessions from "../provider/AcpRegistrySessions.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "./Manager.ts";
import { makeAdoptNativeSession } from "./adoptNativeSession.ts";

const threadId = ThreadId.make("import:claudeAgent:session");
const instanceId = ProviderInstanceId.make("claudeAgent");
const input = {
  threadId: ThreadId.make("draft"),
  projectId: ProjectId.make("project"),
  terminalId: "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
};

function fixture(
  selection?: ModelSelection,
  failFirst = true,
  recordedMode?: RuntimeMode,
  defaultRuntimeMode?: RuntimeMode,
) {
  let owner: ThreadId | null = null;
  let reads = 0;
  let retired = false;
  let launched: Parameters<ThreadLaunch.ThreadLaunchService["Service"]["launch"]>[0] | undefined;
  const adopt = makeAdoptNativeSession.pipe(
    Effect.provideService(TerminalManager.TerminalManager, {
      handoffNative: (_input, run) =>
        run({
          agent: "claude",
          id: "session",
          cwd: "/workspace",
          worktreePath: null,
          title: "Native chat",
          ...(selection === undefined ? {} : { modelSelection: selection }),
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              retired = true;
            }),
          ),
        ),
    } as Pick<
      TerminalManager.TerminalManager["Service"],
      "handoffNative"
    > as TerminalManager.TerminalManager["Service"]),
    Effect.provideService(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([
        {
          enabled: true,
          installed: true,
          adoptsNativeTab: true,
          driver: "claudeAgent",
          instanceId,
          models: [{ slug: "sonnet", isDefault: true }, { slug: "opus" }],
        },
      ]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    Effect.provideService(AcpRegistrySessions.AcpRegistrySessions, {
      project: () => Effect.succeed({ id: input.projectId, workspaceRoot: "/workspace" }),
      findOwner: () => Effect.sync(() => owner),
    } as unknown as AcpRegistrySessions.AcpRegistrySessions["Service"]),
    Effect.provideService(ThreadLaunch.ThreadLaunchService, {
      launch: (request: NonNullable<typeof launched>) =>
        Effect.sync(() => {
          launched = request;
          owner = threadId;
        }),
    } as unknown as ThreadLaunch.ThreadLaunchService["Service"]),
    Effect.provideService(ServerRuntimeStartup.ServerRuntimeStartup, {
      enqueueCommand: (action) => action,
      awaitCommandReady: Effect.void,
      markHttpListening: Effect.void,
    }),
    Effect.provideService(AgentSessionImporter.NativeHistoryImporter, {
      readRecordedSession: () =>
        Effect.succeed(
          recordedMode === undefined ? null : { entries: [], runtimeMode: recordedMode },
        ),
      importNativeHistory: () =>
        Effect.suspend(() =>
          ++reads === 1 && failFirst
            ? Effect.fail(new TerminalSessionLookupError(input))
            : Effect.succeed(1),
        ),
    } as unknown as AgentSessionImporter.NativeHistoryImporter["Service"]),
    Effect.provide(
      Layer.merge(
        ServerSettings.layerTest(defaultRuntimeMode === undefined ? {} : { defaultRuntimeMode }),
        NodeServices.layer,
      ),
    ),
  );
  return { adopt, retired: () => retired, reads: () => reads, launched: () => launched };
}

it.effect("keeps a tab after failed import and retries on the existing owner", () =>
  Effect.gen(function* () {
    const h = fixture();
    const adopt = yield* h.adopt;
    yield* adopt(input).pipe(Effect.flip);
    assert.isFalse(h.retired());
    assert.deepEqual(yield* adopt(input), { threadId });
    assert.equal(h.reads(), 2);
    assert.isTrue(h.retired());
  }),
);

it.effect("adopts the model and effort used in the terminal", () =>
  Effect.gen(function* () {
    const selection = { instanceId, model: "opus", options: [{ id: "effort", value: "high" }] };
    const h = fixture(selection, false);
    const adopt = yield* h.adopt;
    assert.deepEqual(yield* adopt(input), { threadId });
    assert.deepEqual(h.launched()?.modelSelection, selection);
  }),
);

it.effect.each([
  { recordedMode: undefined, defaultMode: undefined, expected: "full-access" },
  { recordedMode: "approval-required", defaultMode: undefined, expected: "approval-required" },
  { recordedMode: undefined, defaultMode: "auto-accept-edits", expected: "auto-accept-edits" },
] as const)("adopts a native launch with $expected", ({ recordedMode, defaultMode, expected }) =>
  Effect.gen(function* () {
    const h = fixture(undefined, false, recordedMode, defaultMode);
    const adopt = yield* h.adopt;
    yield* adopt(input);
    assert.equal(h.launched()?.runtimeMode, expected);
  }),
);
