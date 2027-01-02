// `t3_worktree_handoff` through its real access declaration, the real WorktreeMcpService,
// the real TaskFolders, real ProjectService, and real ThreadManagement over real Git.
// oxlint-disable effecttsgo/node-builtin-import -- an agent's changes to Git's files, as shell commands
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it, vi } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type {
  WorktreeMcpCommitResult,
  WorktreeMcpHandoffResult,
} from "@t3tools/contracts/worktreeMcp";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as BackgroundPolicy from "../../../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../../../background/HostPowerMonitor.ts";
import * as ServerConfig from "../../../config.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import type * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ManagedPolicy from "../../../policy/ManagedPolicy.ts";
import * as ProjectSetupScriptRunner from "../../../project/ProjectSetupScriptRunner.ts";
import * as DesktopTelemetryReceiver from "../../../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../../../vcs/VcsStatusBroadcaster.ts";
import * as LayoutCommandApprovals from "../../../workspace/LayoutCommandApprovals.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as WorktreeCommits from "../../WorktreeCommits.ts";
import * as WorktreeMcpService from "../../WorktreeMcpService.ts";
import * as WorktreeHandlers from "./handlers.ts";
import { WorktreeToolkit } from "./tools.ts";

const projectId = ProjectId.make("project:task-folders");
const threadId = ThreadId.make("thread:handoff");
const runId = RunId.make("run:handoff");
const environmentId = EnvironmentId.make("environment:handoff");

interface Modes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

const belowFullAccess: ReadonlyArray<Modes> = [
  { runtimeMode: "auto", interactionMode: "default" },
  { runtimeMode: "full-access", interactionMode: "plan" },
];

type HandoffServices =
  | McpInvocationContext.McpInvocationContext
  | ThreadManagementService.ThreadManagementService
  | WorktreeMcpService.WorktreeMcpService
  | WorktreeCommits.WorktreeCommits
  | TaskFolders.TaskFolders
  | ServerConfig.ServerConfig
  | Path.Path
  | FileSystem.FileSystem;

/**
 * A project folder that is one repository, and the handoff tool as a live thread in `modes`
 * calls it. `layout` writes a `worktreeLayout` whose create command leaves a marker file.
 */
const handoffFrom = <A, E>(
  modes: Modes,
  test: (context: {
    readonly handoff: Effect.Effect<
      WorktreeMcpHandoffResult & { readonly message?: string },
      never,
      HandoffServices
    >;
    readonly writeLayout: Effect.Effect<void>;
    readonly approveLayout: Effect.Effect<void, never, HandoffServices>;
    readonly layoutRan: Effect.Effect<boolean>;
    readonly setupScriptRuns: ReadonlyArray<string>;
    readonly project: string;
    readonly run: (cwd: string, ...args: ReadonlyArray<string>) => Effect.Effect<string>;
    readonly commit: (input: {
      readonly message: string;
      readonly paths?: Array<string>;
    }) => Effect.Effect<
      WorktreeMcpCommitResult & { readonly message?: string },
      never,
      HandoffServices
    >;
  }) => Effect.Effect<A, E, HandoffServices>,
  managedPolicy?: ManagedPolicySummary,
  options?: { readonly plainFolderRepositories?: number },
) => {
  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId,
    requestNamespace: "provider-session:handoff",
    thread: {
      threadId,
      providerSessionId: "provider-session:handoff",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration", "worktree", "pull-requests", "issues"]),
    issuedAt: 0,
  };
  const setupScriptRuns: Array<string> = [];
  const approvedRef = Ref.makeUnsafe(false);
  const policyDocument =
    managedPolicy === undefined
      ? undefined
      : {
          schemaVersion: 1 as const,
          organization: managedPolicy.organization,
          ...(managedPolicy.limits === undefined ? {} : { limits: managedPolicy.limits }),
        };

  const layerSupport = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-handoff-",
    name: "worktree-handoff",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
    ...(policyDocument === undefined ? {} : { managedPolicy: policyDocument }),
  });
  const layerApprovals = Layer.effect(
    LayoutCommandApprovals.LayoutCommandApprovals,
    Effect.map(LayoutCommandApprovals.LayoutCommandApprovals, (real) =>
      LayoutCommandApprovals.LayoutCommandApprovals.of({
        isApproved: (input) =>
          Ref.get(approvedRef).pipe(
            Effect.flatMap((isSet) => (isSet ? Effect.succeed(true) : real.isApproved(input))),
          ),
      }),
    ),
  ).pipe(Layer.provide(layerSupport));
  const layerTaskFolders = Layer.merge(
    layerSupport,
    Layer.fresh(TaskFolders.layer).pipe(
      Layer.provide(layerApprovals),
      Layer.provide(ManagedPolicy.layerTest(policyDocument)),
      Layer.provide(layerSupport),
      Layer.provide(NodeServices.layer),
    ),
  );
  const layerWithSetupRecorder = Layer.mergeAll(
    layerTaskFolders,
    ...(managedPolicy === undefined ? [] : [ServerSettings.layerTest({}, managedPolicy)]),
    Layer.effect(
      ProjectSetupScriptRunner.ProjectSetupScriptRunner,
      Effect.map(ProjectSetupScriptRunner.ProjectSetupScriptRunner, (real) =>
        ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
          ...real,
          runForThread: (input) =>
            Effect.sync(() => {
              setupScriptRuns.push(input.worktreePath);
              return { status: "no-script" } as const;
            }),
        }),
      ),
    ).pipe(Layer.provide(layerTaskFolders)),
  );
  const layerVcsStatusBroadcaster = VcsStatusBroadcaster.layer.pipe(
    Layer.provide(
      BackgroundPolicy.layer.pipe(
        Layer.provide(HostPowerMonitor.layer),
        Layer.provide(DesktopTelemetryReceiver.layer),
      ),
    ),
    Layer.provide(layerWithSetupRecorder),
  );
  const layerWorktree = Layer.merge(
    WorktreeMcpService.layer,
    WorktreeCommits.layer.pipe(
      // The base layer's git workflow has no status.
      Layer.provide(
        Layer.effect(
          VcsStatusBroadcaster.VcsStatusBroadcaster,
          Effect.map(VcsStatusBroadcaster.VcsStatusBroadcaster, (real) => ({
            ...real,
            refreshLocalStatus: () => Effect.succeed({} as never),
          })),
        ),
      ),
    ),
  ).pipe(
    Layer.provideMerge(layerVcsStatusBroadcaster),
    Layer.provideMerge(layerWithSetupRecorder),
    Layer.provideMerge(Layer.succeed(McpInvocationContext.McpInvocationContext, scope)),
  );

  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const tmp = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-" }),
    );
    const run = (cwd: string, ...args: ReadonlyArray<string>) =>
      driver.execute({ operation: "handoff-test", cwd, args });
    const project = path.join(tmp, "project");
    yield* fileSystem.makeDirectory(project, { recursive: true });
    if (options?.plainFolderRepositories !== undefined) {
      for (let index = 1; index <= options.plainFolderRepositories; index += 1) {
        const repo = path.join(project, `repo${index}`);
        yield* fileSystem.makeDirectory(repo, { recursive: true });
        yield* run(repo, "init", "-b", "main");
        yield* run(repo, "config", "user.email", "handoff@example.test");
        yield* run(repo, "config", "user.name", "Handoff");
        yield* run(repo, "commit", "--allow-empty", "-m", "initial");
      }
    } else {
      yield* run(project, "init", "-b", "main");
      yield* run(project, "config", "user.email", "handoff@example.test");
      yield* run(project, "config", "user.name", "Handoff");
      yield* fileSystem.writeFileString(path.join(project, "README.md"), "project\n");
      yield* run(project, "add", ".");
      yield* run(project, "commit", "-m", "initial");
    }

    yield* projectStore.apply({
      sequence: 1,
      eventId: EventId.make("seed:project:handoff"),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: "2026-06-21T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "Project",
        workspaceRoot: project,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-06-21T00:00:00.000Z",
        updatedAt: "2026-06-21T00:00:00.000Z",
      },
    });
    const shell = { ...McpToolAccessTestkit.liveThreadShell(threadId, modes), projectId };
    const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
      {
        id: EventId.make("seed:thread:handoff"),
        type: "thread.created",
        threadId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: McpToolAccessTestkit.idleThreadProjection(shell).thread,
      },
      {
        id: EventId.make("seed:run:handoff"),
        type: "run.created",
        threadId,
        runId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make("msg:handoff:1"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: DateTime.makeUnsafe(0),
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ];
    yield* eventSink.write({ events });

    const settings = yield* ServerSettings.ServerSettingsService;
    const marker = path.join(tmp, "ran");

    const toolkit = yield* WorktreeToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(WorktreeHandlers.layer)),
    );
    return yield* test({
      handoff: toolkit
        .handle("t3_worktree_handoff", { branch: "handed-off", startFromOrigin: false })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map(
            (results) =>
              results.at(-1)?.result as WorktreeMcpHandoffResult & { readonly message?: string },
          ),
          // The git driver and the tools have a server config each here, so settings name its folder.
          Effect.tap(({ worktreePath }) =>
            worktreePath === undefined
              ? Effect.void
              : settings.updateSettings({
                  worktreesDirectory: path.dirname(path.dirname(worktreePath)),
                }),
          ),
          Effect.orDie,
        ),
      writeLayout: fileSystem
        .writeFileString(
          path.join(project, "t3.json"),
          JSON.stringify({
            worktreeLayout: {
              create: `touch "${marker}" && git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH"`,
            },
          }),
        )
        .pipe(Effect.orDie),
      approveLayout: Ref.set(approvedRef, true),
      layoutRan: fileSystem.exists(marker).pipe(Effect.orDie),
      setupScriptRuns,
      project,
      run: (cwd, ...args) =>
        run(cwd, ...args).pipe(
          Effect.map(({ stdout }) => stdout.trim()),
          Effect.orDie,
        ),
      commit: (input) =>
        toolkit.handle("t3_worktree_commit", input).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map(
            (results) =>
              results.at(-1)?.result as WorktreeMcpCommitResult & { readonly message?: string },
          ),
          Effect.orDie,
        ),
    });
  }).pipe(Effect.provide(layerWorktree), Effect.scoped);
};

it.live.each(belowFullAccess)(
  "t3_worktree_handoff from a $runtimeMode/$interactionMode thread leaves an approved layout command unrun",
  (modes) =>
    handoffFrom(modes, ({ handoff, writeLayout, approveLayout, layoutRan, setupScriptRuns }) =>
      Effect.gen(function* () {
        yield* writeLayout;
        yield* approveLayout;

        const result = yield* handoff;

        assert.include(result.message, "only have run from a chat in Full access");
        assert.isUndefined(result.worktreePath);
        assert.isFalse(yield* layoutRan);
        assert.deepEqual(setupScriptRuns, []);
      }),
    ),
);

it.live.each(belowFullAccess)(
  "t3_worktree_handoff from a $runtimeMode/$interactionMode thread leaves the setup script unrun",
  (modes) =>
    handoffFrom(modes, ({ handoff, setupScriptRuns }) =>
      Effect.gen(function* () {
        const result = yield* handoff;

        assert.isString(result.worktreePath);
        assert.deepEqual(result.setupScript, { status: "skipped" });
        assert.include(result.note, "Project setup scripts do not run");
        assert.deepEqual(setupScriptRuns, []);
      }),
    ),
);

it.live("t3_worktree_handoff from a Full access thread runs an approved layout command", () =>
  handoffFrom(
    { runtimeMode: "full-access", interactionMode: "default" },
    ({ handoff, writeLayout, approveLayout, layoutRan, setupScriptRuns }) =>
      Effect.gen(function* () {
        yield* writeLayout;
        yield* approveLayout;

        const result = yield* handoff;

        assert.isTrue(yield* layoutRan, JSON.stringify(result));
        assert.deepEqual(setupScriptRuns, [result.worktreePath]);
      }),
  ),
);

const fullAccess: Modes = { runtimeMode: "full-access", interactionMode: "default" };
const limitedToAuto: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { maxRuntimeMode: "auto" },
};

it.live(
  "t3_worktree_handoff from a Full access thread above the administrator's limit leaves an approved layout command unrun",
  () =>
    handoffFrom(
      fullAccess,
      ({ handoff, writeLayout, approveLayout, layoutRan }) =>
        Effect.gen(function* () {
          yield* writeLayout;
          yield* approveLayout;

          const result = yield* handoff;

          assert.include(
            result.message,
            "only have run from a chat in Full access. Example Corp limits chats to Auto. Start the worktree chat yourself.",
          );
          assert.isFalse(yield* layoutRan);
        }),
      limitedToAuto,
    ),
);

it.live("t3_worktree_handoff neither runs nor approves a layout command nobody approved", () =>
  handoffFrom(
    { runtimeMode: "full-access", interactionMode: "default" },
    ({ handoff, writeLayout, layoutRan }) =>
      Effect.gen(function* () {
        yield* writeLayout;

        const result = yield* handoff;

        assert.include(result.message, "nobody has approved as it is written now");
        assert.isFalse(yield* layoutRan);
        const { commands } = yield* (yield* TaskFolders.TaskFolders).layoutCommands(projectId);
        assert.deepEqual(
          commands.map((command) => command.approved),
          [false],
        );
        // Asking again changes nothing: the request itself is never what approves.
        assert.include((yield* handoff).message, "nobody has approved as it is written now");
        assert.isFalse(yield* layoutRan);
      }),
  ),
);

it.live(
  "t3_worktree_handoff in a plain folder with more than 8 repositories checks out all of them",
  () =>
    handoffFrom(
      fullAccess,
      ({ handoff }) =>
        Effect.gen(function* () {
          const result = yield* handoff;

          const taskFolder = yield* (yield* TaskFolders.TaskFolders).find(result.worktreePath);
          assert.lengthOf(taskFolder?.repositories ?? [], 9);
        }),
      undefined,
      { plainFolderRepositories: 9 },
    ),
);

const workerModes: Modes = { runtimeMode: "auto-accept-edits", interactionMode: "default" };

describe("t3_worktree_commit", () => {
  it.live("commits chosen files, then the rest, on the worktree's branch", () =>
    handoffFrom(workerModes, ({ handoff, commit, run, project }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { worktreePath } = yield* handoff;
        const main = yield* run(project, "rev-parse", "main");
        yield* fs.writeFileString(`${worktreePath}/README.md`, "changed\n");
        yield* fs.writeFileString(`${worktreePath}/new.txt`, "new\n");

        const first = yield* commit({ message: "--amend", paths: ["new.txt"] });
        assert.equal(first.branch, "handed-off");
        assert.equal(first.files, 1);
        assert.isUndefined(first.hooksNotRun);
        assert.equal(yield* run(worktreePath, "log", "-1", "--format=%s"), "--amend");
        assert.equal(yield* run(worktreePath, "rev-parse", "HEAD^"), main);
        assert.equal(yield* run(worktreePath, "status", "--porcelain"), "M README.md");

        const second = yield* commit({ message: "Change the text\n\nWhy it changed" });
        assert.equal(yield* run(project, "rev-parse", "handed-off"), second.commit);
        assert.equal(yield* run(worktreePath, "log", "-1", "--format=%b"), "Why it changed");
        assert.equal(yield* run(project, "rev-parse", "main"), main);

        assert.include((yield* commit({ message: "Again" })).message, "nothing to commit");
      }),
    ),
  );

  it.live("leaves a new .env out until it is named, and commits changes to a tracked one", () =>
    handoffFrom(workerModes, ({ handoff, commit, run }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { worktreePath } = yield* handoff;
        yield* fs.makeDirectory(`${worktreePath}/web`);
        yield* fs.writeFileString(`${worktreePath}/web/.env.local`, "TOKEN=1\n");
        yield* fs.writeFileString(`${worktreePath}/web/.env.example`, "TOKEN=\n");
        yield* fs.writeFileString(`${worktreePath}/.env`, "TOKEN=1\n");
        yield* run(worktreePath, "add", ".env");

        const first = yield* commit({ message: "Everything" });
        assert.deepEqual(first.fileNames, ["web/.env.example"]);
        assert.include(first.note, ".env, web/.env.local");
        assert.include((yield* commit({ message: "Again" })).message, "web/.env.local");

        yield* fs.writeFileString(`${worktreePath}/web/page.ts`, "1\n");
        yield* fs.writeFileString(`${worktreePath}/other.ts`, "1\n");
        const folder = yield* commit({ message: "Folder", paths: ["web"] });
        assert.deepEqual(folder.fileNames, ["web/page.ts"]);
        assert.include(folder.note, "web/.env.local");
        assert.notInclude(folder.note, ".env,");
        assert.include(
          (yield* commit({ message: "Folder", paths: ["web"] })).message,
          "web/.env.local",
        );
        assert.deepEqual(
          (yield* commit({ message: "Both", paths: ["web", "web/.env.local", "other.ts"] }))
            .fileNames,
          ["other.ts", "web/.env.local"],
        );

        assert.deepEqual((yield* commit({ message: "Named", paths: [".env"] })).fileNames, [
          ".env",
        ]);
        yield* fs.writeFileString(`${worktreePath}/.env`, "TOKEN=2\n");
        assert.deepEqual((yield* commit({ message: "Tracked" })).fileNames, [".env"]);
      }),
    ),
  );

  it.live.each([
    { modes: workerModes, runs: false },
    { modes: fullAccess, runs: true },
  ])("runs the repository's hooks in $modes.runtimeMode: $runs", ({ modes, runs }) =>
    handoffFrom(modes, ({ handoff, commit, project }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { worktreePath } = yield* handoff;
        for (const hook of ["pre-commit", "post-commit"]) {
          yield* fs.writeFileString(
            `${project}/.git/hooks/${hook}`,
            `#!/bin/sh\ntouch "${project}/ran-${hook}"\n`,
          );
          yield* fs.chmod(`${project}/.git/hooks/${hook}`, 0o755);
        }
        yield* fs.writeFileString(`${worktreePath}/new.txt`, "new\n");

        const result = yield* commit({ message: "With hooks" });

        assert.isString(result.commit, result.message);
        assert.equal(yield* fs.exists(`${project}/ran-pre-commit`), runs);
        assert.equal(yield* fs.exists(`${project}/ran-post-commit`), runs);
        assert.deepEqual(result.hooksNotRun, runs ? undefined : ["pre-commit", "post-commit"]);
        assert.deepEqual(result.fileNames, ["new.txt"]);
        if (!runs) assert.include(result.note, "did not run");

        for (const hook of ["pre-commit", "post-commit"]) {
          yield* fs.remove(`${project}/.git/hooks/${hook}`);
        }
        const later = `${project}/.git/hooks/reference-transaction`;
        yield* fs.writeFileString(later, "#!/bin/sh\nexit 0\n");
        yield* fs.chmod(later, 0o755);
        yield* fs.writeFileString(`${worktreePath}/new.txt`, "newer\n");
        const second = yield* commit({ message: "With another hook" });
        assert.deepEqual(second.hooksNotRun, runs ? undefined : ["reference-transaction"]);
        const kept = yield* (yield* WorktreeCommits.makeCommitsLeftOut).read(threadId);
        assert.deepEqual(
          kept,
          runs ? {} : { hooksNotRun: ["pre-commit", "post-commit", "reference-transaction"] },
        );
      }),
    ),
  );

  it.live.each([
    { modes: workerModes, signs: false },
    { modes: fullAccess, signs: true },
  ])("signs with the person's key in $modes.runtimeMode: $signs", ({ modes, signs }) =>
    handoffFrom(modes, ({ handoff, commit, project, run }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { worktreePath } = yield* handoff;
        const signer = `${project}/.git/signer`;
        yield* fs.writeFileString(
          signer,
          `#!/bin/sh\ntouch "${project}/signed"\ncat > /dev/null\necho "[GNUPG:] SIG_CREATED " >&2\necho signature\n`,
        );
        yield* fs.chmod(signer, 0o755);
        yield* run(project, "config", "gpg.program", signer);
        // The test setup turns signing off through the environment, which outranks a repository.
        const setting = Object.keys(process.env).find(
          (name) => process.env[name] === "commit.gpgsign",
        );
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv(setting!.replace("KEY", "VALUE"), "true")),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );
        yield* fs.writeFileString(`${worktreePath}/new.txt`, "new\n");

        const result = yield* commit({ message: "Signed or not" });

        assert.isString(result.commit, result.message);
        assert.equal(yield* fs.exists(`${project}/signed`), signs);
        assert.equal(result.notSigned, signs ? undefined : true);
        if (!signs) assert.include(result.note, "not signed");
        const kept = yield* (yield* WorktreeCommits.makeCommitsLeftOut).read(threadId);
        assert.deepEqual(kept, signs ? {} : { notSigned: true });
      }).pipe(Effect.scoped),
    ),
  );

  it.live.each([
    { runtimeMode: "approval-required", interactionMode: "default" },
    { runtimeMode: "auto-accept-edits", interactionMode: "plan" },
  ] as const)("refuses a $runtimeMode/$interactionMode chat", (modes) =>
    handoffFrom(modes, ({ handoff, commit }) =>
      Effect.gen(function* () {
        yield* handoff;
        assert.include((yield* commit({ message: "No" })).message, "wants to approve");
      }),
    ),
  );

  it.live("refuses a chat without a worktree of its own", () =>
    handoffFrom(workerModes, ({ commit }) =>
      Effect.gen(function* () {
        assert.include((yield* commit({ message: "No" })).message, "no worktree of its own");
      }),
    ),
  );

  it.live.each(["read-only", "full-access"] as const)(
    "is not offered to a link with %s, and refuses it",
    (access) =>
      handoffFrom(
        { runtimeMode: "full-access", interactionMode: "default" },
        ({ handoff, commit }) =>
          Effect.gen(function* () {
            yield* handoff;
            const asLink = Effect.provideService(McpInvocationContext.McpInvocationContext, {
              environmentId,
              requestNamespace: "client:link",
              thread: undefined,
              client: { sessionId: "link", label: "Other computer", access },
              capabilities: new Set(["orchestration", "worktree"]),
              issuedAt: 0,
            } satisfies McpInvocationContext.McpInvocationScope);
            const listed = Context.getOrUndefined(
              WorktreeToolkit.tools.t3_worktree_commit.annotations,
              McpSchema.EnabledWhen,
            );
            const offered = Effect.sync(() => listed?.({} as never));
            assert.strictEqual(yield* offered, true);
            assert.strictEqual(yield* offered.pipe(asLink), false);
            assert.isUndefined((yield* commit({ message: "No" }).pipe(asLink)).commit);
          }),
      ),
  );

  it.live("refuses paths outside the worktree, Git's own, and those behind a link", () =>
    handoffFrom(workerModes, ({ handoff, commit, project, run }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { worktreePath } = yield* handoff;
        yield* fs.symlink(project, `${worktreePath}/out`);
        const head = yield* run(worktreePath, "rev-parse", "HEAD");
        for (const paths of [["../x"], [`${project}/README.md`], [".git"], ["a/.GIT/config"]]) {
          assert.match((yield* commit({ message: "No", paths })).message ?? "", /outside|belongs/);
        }
        const linked = yield* commit({ message: "No", paths: ["out/README.md"] });
        assert.include(linked.message, "Git could not commit");
        assert.equal(yield* run(worktreePath, "rev-parse", "HEAD"), head);
      }),
    ),
  );

  it.live.each([
    {
      name: "another branch",
      says: "not on its branch",
      change: "git switch -q -c other",
    },
    {
      name: "a detached HEAD",
      says: "not on its branch",
      change: "git checkout -q --detach",
    },
    {
      name: "a .git file that names another repository",
      says: "not as Fox made them",
      change: `git init -q ../evil; echo "gitdir: $(realpath ../evil)/.git" > .git`,
    },
    {
      name: "a .git file that is a link",
      says: "not as Fox made them",
      change: "mv .git moved; ln -s moved .git",
    },
    {
      name: "another common folder",
      says: "not as Fox made them",
      change: `git init -q ../evil; echo "$(realpath ../evil)/.git" > "$ADMIN/commondir"`,
    },
    {
      name: "a linked log",
      says: "not as Fox made them",
      change: `rm "$ADMIN/logs/HEAD"; ln -s "$PWD/victim" "$ADMIN/logs/HEAD"`,
    },
    {
      name: "a linked message file",
      says: "not as Fox made them",
      change: `ln -sf "$PWD/victim" "$ADMIN/COMMIT_EDITMSG"`,
    },
    {
      name: "a linked branch",
      says: "not as Fox made them",
      change: `mv "$COMMON/refs/heads/handed-off" b; ln -s "$PWD/b" "$COMMON/refs/heads/handed-off"`,
    },
    {
      name: "settings of its own that start a program",
      says: "not as Fox made them",
      change: `git config extensions.worktreeConfig true; git config --worktree gpg.program ./evil`,
    },
    {
      name: "a merge in progress",
      says: "in progress",
      change: `git rev-parse HEAD > "$ADMIN/MERGE_HEAD"`,
    },
    {
      name: "a rebase in progress",
      says: "in progress",
      change: `mkdir "$ADMIN/rebase-merge"`,
    },
  ])("refuses $name", ({ says, change }) =>
    handoffFrom(workerModes, ({ handoff, commit, run, project }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { worktreePath } = yield* handoff;
        const admin = yield* run(worktreePath, "rev-parse", "--absolute-git-dir");
        yield* fs.writeFileString(`${worktreePath}/new.txt`, "new\n");
        NodeChildProcess.execSync(change, {
          cwd: worktreePath,
          env: { ...process.env, ADMIN: admin, COMMON: `${project}/.git` },
          stdio: "pipe",
        });

        const refused = yield* commit({ message: "No" });

        assert.include(refused.message, says);
        assert.isUndefined(refused.commit);
        assert.isFalse(yield* fs.exists(`${worktreePath}/victim`));
      }),
    ),
  );

  it.live("starts no program of a nested repository", () =>
    handoffFrom(workerModes, ({ handoff, commit, run }) =>
      Effect.gen(function* () {
        const { worktreePath } = yield* handoff;
        NodeChildProcess.execSync(
          `mkdir sub; cd sub; git init -q; echo '* filter=x' > .gitattributes; echo f > f; git add .; git -c user.name=T -c user.email=t@example.com commit -qm sub`,
          { cwd: worktreePath, stdio: "pipe" },
        );
        assert.isString((yield* commit({ message: "Add sub" })).commit);
        NodeChildProcess.execSync(
          `git config core.fsmonitor "touch ../started; false"; git config filter.x.clean "touch ../started; cat"; echo g > f; touch -d '1 hour ago' f`,
          { cwd: `${worktreePath}/sub`, stdio: "pipe" },
        );
        NodeChildProcess.execSync("echo more > more.txt", { cwd: worktreePath });

        assert.isString((yield* commit({ message: "More" })).commit);

        const fs = yield* FileSystem.FileSystem;
        assert.isFalse(yield* fs.exists(`${worktreePath}/started`));
        assert.equal(yield* run(worktreePath, "log", "-1", "--format=%s"), "More");
      }),
    ),
  );
});
