// oxlint-disable effecttsgo/node-builtin-import -- real repositories are set up outside the code under test
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId, CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AcrossProjectsPlan, PlanRun } from "@t3tools/contracts/commander";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../src/auth/EnvironmentAuth.ts";
import * as Commander from "../src/commander/Commander.ts";
import * as PlanRuns from "../src/commander/PlanRuns.ts";
import * as PlanStore from "../src/commander/PlanStore.ts";
import * as ServerConfig from "../src/config.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as ProcessRunner from "../src/processRunner.ts";
import * as CommandReceiptStore from "../src/orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../src/orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as EventStore from "../src/orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../src/orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as ThreadViewers from "../src/orchestration-v2/ThreadViewers.ts";
import * as TurnItemPositionStore from "../src/orchestration-v2/TurnItemPositionStore.ts";
import * as ProjectEnrichmentService from "../src/project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../src/project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../src/project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../src/project/T3ProjectFileLoader.ts";
import * as WorkspacePaths from "../src/workspace/WorkspacePaths.ts";
import * as ProjectService from "../src/project/ProjectService.ts";
import * as ProviderRegistryMock from "../src/provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";
import { acrossProjects } from "../src/workflows/acrossProjects.ts";
import { WorkflowAgents, WorkflowAgentError } from "../src/workflows/WorkflowAgents.ts";
import * as WorkflowEngine from "../src/workflows/WorkflowEngine.ts";
import * as WorkflowPages from "../src/workflows/WorkflowPages.ts";
import * as WorkflowRuntime from "../src/workflows/WorkflowRuntime.ts";
import { gitIn, temporaryFolder } from "./RunStepFixtures.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

export type Files = Readonly<Record<string, string>>;
export const writeFiles = (folder: string, files: Files) => {
  for (const [name, text] of Object.entries(files)) {
    const file = NodePath.join(folder, name);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, text);
  }
};
export const commitFiles = (folder: string, message: string, files: Files) => {
  writeFiles(folder, files);
  gitIn(folder, "add", "--all");
  gitIn(folder, "commit", "--quiet", "--message", message);
  return gitIn(folder, "rev-parse", "HEAD").trim();
};
export const makeRepository = (folder: string, files: Files) => {
  NodeFS.mkdirSync(folder, { recursive: true });
  gitIn(folder, "init", "--quiet", "--initial-branch=main");
  return commitFiles(folder, "Start", files);
};

/** What the scripted agent does in its copy, and what it says about it afterwards. */
export interface Work {
  readonly report: Schema.Json;
  readonly ending?: "completed" | "failed";
}
export type Script = (input: { readonly copy: string; readonly prompt: string }) => Work;
/** Writes the files, commits them and reports that commit. */
export const does =
  (files: Files): Script =>
  ({ copy }) => ({
    report: {
      outcome: "done",
      commit: commitFiles(copy, "Follow the library", files),
      summary: "Followed the change.",
    },
  });
export const nothingToDo: Script = () => ({
  report: { outcome: "nothing-to-do", commit: null, summary: "This app does not use it." },
});

export const person: AuthenticatedSession = {
  sessionId: AuthSessionId.make("session-of-the-person"),
  subject: "desktop-bootstrap",
  method: "bearer-access-token",
  scopes: ["orchestration:read", "orchestration:operate", "terminal:operate"],
} as AuthenticatedSession;

export const codex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-30T00:00:00.000Z",
  models: [
    { slug: "codex-test", name: "Codex", isCustom: false, capabilities: null },
    { slug: "review-test", name: "Reviewer", isCustom: false, capabilities: null },
    { slug: "auto", name: "Automatic", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
};

/** Real repositories, checks, workflow engine and database; only the agents are scripted. */
export const makeCommanderMachine = Effect.fn("makeCommanderMachine")(function* (options: {
  readonly library: Files;
  readonly apps: Readonly<Record<string, Files>>;
  readonly checks?: ReadonlyArray<string>;
  readonly environment?: NodeJS.ProcessEnv;
  readonly providers?: ReadonlyArray<ServerProvider>;
}) {
  const home = yield* temporaryFolder;
  const library = NodePath.join(home, "library");
  makeRepository(library, options.library);
  const folders = new Map([["library", library]]);
  for (const [name, files] of Object.entries(options.apps)) {
    const folder = NodePath.join(home, name);
    makeRepository(folder, files);
    folders.set(name, folder);
  }

  const scripts = new Map<string, Script>();
  const started: Array<{
    readonly app: string;
    readonly prompt: string;
    readonly model?: string | undefined;
    readonly mode?: string | undefined;
  }> = [];
  const threads = new Map<
    string,
    { copy: string; work: Work; gate: Deferred.Deferred<void> | undefined }
  >();
  /** Turns of these apps that start now go on until they are released. */
  const held = new Map<string, Deferred.Deferred<void>>();
  const working = new Map<string, Deferred.Deferred<void>>();
  const agents = WorkflowAgents.of({
    start: ({ key, project, prompt, launch, model }) =>
      Effect.gen(function* () {
        const threadId = `thread:${key}`;
        if (!threads.has(threadId)) {
          const app = project!;
          const workspace = launch?.workspace;
          if (workspace?.type !== "worktree") {
            return yield* new WorkflowAgentError({ reason: "A plan's agent needs its own copy." });
          }
          const copy = NodePath.join(home, "copies", String(threads.size));
          gitIn(
            folders.get(app)!,
            "worktree",
            "add",
            "--quiet",
            "-b",
            `work-${threads.size}`,
            copy,
            workspace.baseRef!,
          );
          started.push({ app, prompt, model: model?.model, mode: launch?.runtimeMode });
          const script = scripts.get(app) ?? nothingToDo;
          threads.set(threadId, { copy, gate: held.get(app), work: script({ copy, prompt }) });
          const waiting = working.get(app);
          if (waiting !== undefined) yield* Deferred.succeed(waiting, undefined);
        }
        return { threadId, turnId: key };
      }),
    result: ({ threadId }) =>
      Effect.gen(function* () {
        const { gate, work } = threads.get(threadId)!;
        if (gate !== undefined) yield* Deferred.await(gate);
        return {
          ending: work.ending ?? "completed",
          detail: work.ending === "failed" ? "The agent stopped." : "",
          reply: "",
          ...(work.ending === "failed" ? {} : { output: work.report }),
        };
      }),
    interrupt: () => Effect.succeed("stopped"),
  });

  const layerDatabase = SqlitePersistence.layerFromPath(NodePath.join(home, "state.sqlite"));
  const layerSettings = (workflowsEnabled: boolean) =>
    ServerSettings.layerTest({ workflowsEnabled });
  const layerProjects = ProjectService.layer.pipe(
    Layer.provide(LegacyV1ThreadImporter.layer),
    Layer.provideMerge(
      EventSink.layerFromStores.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            EventStore.layer,
            ProjectStore.layer,
            CommandReceiptStore.layer,
            EffectOutbox.layer,
            TurnItemPositionStore.layer,
            ProjectionStore.layer,
            ThreadViewers.layer,
          ),
        ),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        ProjectEnrichmentService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
                resolve: () => Effect.succeed(null),
              }),
              ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer)),
            ),
          ),
        ),
      ).pipe(Layer.provideMerge(WorkspacePaths.layer)),
    ),
  );
  const layerRegistered = Layer.effectDiscard(
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      for (const [name, workspaceRoot] of folders) {
        const projectId = ProjectId.make(name);
        if (Option.isSome(yield* projects.getById(projectId))) continue;
        yield* projects.create({
          commandId: CommandId.make(`create:${name}`),
          projectId,
          title: name,
          workspaceRoot,
        });
      }
    }),
  ).pipe(Layer.provideMerge(layerProjects));
  const workflowsDir = NodePath.join(home, "workflows");
  const layerRuns = Layer.effect(
    PlanRuns.PlanRuns,
    PlanRuns.makePlanRuns((threadId) => Effect.succeed(threads.get(threadId)?.copy ?? null)),
  );
  const layerRuntime = (workflowsEnabled: boolean) =>
    Layer.effectContext(
      Effect.gen(function* () {
        const store = yield* PlanStore.PlanStore;
        const runs = yield* PlanRuns.PlanRuns;
        const gated = yield* WorkflowRuntime.gate(
          WorkflowRuntime.make(
            Effect.succeed((definitions) =>
              WorkflowEngine.layer(definitions).pipe(
                Layer.provide(Layer.succeed(WorkflowAgents, agents)),
                Layer.provide(
                  Layer.succeed(WorkflowPages.WorkflowPages, WorkflowPages.unavailable),
                ),
                Layer.provide(NodeCrypto.layer),
              ),
            ),
            workflowsDir,
            Effect.succeed(true),
            Effect.map(store.any, (any) => (any ? [acrossProjects(runs)] : [])),
          ),
          workflowsDir,
        );
        yield* gated.turn(workflowsEnabled);
        const settings = yield* ServerSettings.ServerSettingsService;
        const changes = yield* settings.subscribeChanges;
        yield* changes.pipe(
          Stream.runForEach((current) => gated.turn(current.workflowsEnabled)),
          Effect.forkScoped,
        );
        return gated.context;
      }),
    );
  /** One server on the database of this computer. Again is the server after a restart. */
  const server = (workflowsEnabled = true) =>
    Commander.layer.pipe(
      Layer.provideMerge(layerRuntime(workflowsEnabled)),
      Layer.provideMerge(layerRuns),
      Layer.provideMerge(PlanStore.layer),
      Layer.provideMerge(GitVcsDriver.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          ProviderRegistryMock.layer([codex, ...(options.providers ?? [])]),
          ProcessRunner.layer,
          Layer.succeed(HostProcess.Environment, options.environment ?? process.env),
        ),
      ),
      Layer.provideMerge(layerRegistered),
      Layer.provideMerge(layerSettings(workflowsEnabled)),
      Layer.provideMerge(layerDatabase),
      Layer.provideMerge(ServerConfig.layerTest(library, NodePath.join(home, "fox"))),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

  const body: AcrossProjectsPlan = {
    title: "Follow the library",
    when: { project: ProjectId.make("library"), branch: "main" as never, commits: "local" },
    task: "Bring each app to the new version of the library.",
    apps: Object.keys(options.apps).map((name) => ({
      project: ProjectId.make(name),
      name,
      checks: options.checks ?? ["node app.test.mjs"],
    })),
    agent: { instanceId: codex.instanceId, model: "codex-test" },
    mode: "auto-accept-edits",
    limits: { atOnce: 3, minutes: 10, runsPerDay: 24 },
  };
  return {
    home,
    library,
    folders,
    scripts,
    started,
    held,
    working,
    server,
    body,
    workflowsDir,
    threadId: ThreadId.make("thread:commander"),
  };
});

/** Waits until every run of the plan has ended, and gives the newest. */
export const newestRun = Effect.fn("newestRun")(function* (planId: string) {
  const commander = yield* Commander.Commander;
  const list = yield* commander.watch(undefined, person).pipe(
    Stream.filter(({ plans }) => {
      const runs = plans.find((plan) => plan.planId === planId)?.runs ?? [];
      return runs.length > 0 && runs.every(({ state }) => state === "ended");
    }),
    Stream.runHead,
  );
  return Option.getOrThrow(list).plans.find((plan) => plan.planId === planId)!.runs[0]!;
});
export const statuses = (run: PlanRun) =>
  Object.fromEntries(
    run.apps.map(({ name, status, problem }) => [
      name,
      problem === null ? status : `${status}: ${problem}`,
    ]),
  );
