import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProjectId, ThreadId, type RunId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  SavedSkillError,
  type SkillImprovementAction,
  type SkillImprovementEvidence,
  type SkillImprovementMode,
  type SkillImprovementView,
} from "@t3tools/contracts/savedSkills";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as FoxWorkspace from "../project/FoxWorkspace.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderInstanceRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Terminal from "../terminal/Manager.ts";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { LessonMemoryService } from "./LessonMemoryService.ts";
import { lessonFoxdb } from "./lessonFoxdb.ts";
import { createLessonWriter, defaultSkillWriter, lessonWriterSkill } from "./lessonWriting.ts";
import { noticeFinishedWork } from "./improvementEvidence.ts";
import { makeCodexImprovement, type TrialModel } from "./improvementCodex.ts";
import { trialCommand } from "./improvementSandbox.ts";
import type { ExamTask } from "./improvementExam.ts";
import { readImprovementSuggestion } from "./improvementSuggestion.ts";
import { readSkillHistory } from "./improvementHistory.ts";
import { readChatCases, type TrialCase } from "./trialCases.ts";
import * as SavedSkills from "./SavedSkills.ts";
import { makeStoredSkillImprovement } from "./storedSkillImprovement.ts";

export class SkillLearning extends Context.Service<
  SkillLearning,
  {
    readonly view: Effect.Effect<SkillImprovementView, SavedSkillError>;
    readonly setMode: (mode: SkillImprovementMode) => Effect.Effect<void, SavedSkillError>;
    readonly act: (action: SkillImprovementAction) => Effect.Effect<void, SavedSkillError>;
    readonly stop: Effect.Effect<void>;
    readonly suggestion: (projectId: ProjectId) => Effect.Effect<ModelSelection | null>;
  }
>()("t3/savedSkills/SkillLearning") {}

const codexId = ProviderInstanceId.make("codex");
const decodeCodex = Schema.decodeUnknownOption(CodexSettings);
const busyStatuses = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const skills = yield* SavedSkills.SavedSkills;
  const lessons = yield* LessonMemoryService;
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const scope = yield* Effect.scope;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderInstanceRegistry;
  const background = yield* BackgroundPolicy.BackgroundPolicy;
  const host = yield* HostPowerMonitor.HostPowerMonitor;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const terminal = yield* Terminal.TerminalManager;
  const fox = yield* FoxWorkspace.FoxWorkspace;
  const runner = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const fs = yield* FileSystem.FileSystem;
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  const setupLearning = Effect.fn("SkillLearning.setup")(function* () {
    if (platform !== "linux" && platform !== "darwin") return { reason: "platform" } as const;
    const codex = yield* makeCodexImprovement(stateDir).pipe(Effect.option);
    if (codex._tag === "None") return { reason: "trial-storage" } as const;
    const reason = yield* Effect.gen(function* () {
      const temp = yield* fs
        .makeTempDirectoryScoped()
        .pipe(Effect.flatMap(fs.realPath), Effect.option);
      if (temp._tag === "None") return "trial-storage" as const;
      const tools = yield* codex.value.tools.node;
      if (!tools) return "node" as const;
      if (!(yield* codex.value.tools.codex)) return "codex-setup" as const;
      const cwd = temp.value;
      const probe = yield* runner
        .run({
          ...trialCommand(
            platform,
            { kind: "judge", cwd, home, temp: cwd, writable: false, tools },
            ["/bin/sh", "-c", "command -v node >/dev/null || exit 127; exec node --version"],
          ),
          cwd,
          timeout: "3 seconds",
        })
        .pipe(Effect.option);
      if (probe._tag === "Some" && probe.value.code === 127) return "node" as const;
      if (probe._tag === "None" || probe.value.code !== 0) {
        return platform === "linux" ? ("bubblewrap" as const) : ("mac-sandbox" as const);
      }
    }).pipe(Effect.scoped);
    return reason ? ({ reason } as const) : ({ codex: codex.value } as const);
  });
  const setup = yield* setupLearning();
  let trialModel: TrialModel | undefined;
  const codex = setup.codex;
  const localWriter = createLessonWriter(env.FOX_LEARNING_MODEL_URL);
  let requested: string | undefined;

  const idle = Effect.gen(function* () {
    const policy = yield* background.snapshot;
    if (
      policy.hostPower.stale ||
      policy.hostPower.idle !== "true" ||
      policy.hostPower.onBattery !== "false" ||
      policy.leases.some((lease) => lease.recentlyInteracted) ||
      !(yield* background.shouldRunHostWork)
    ) {
      return false;
    }
    const live = yield* store.listActiveThreads(undefined, true);
    for (const { id } of live) {
      const shell = yield* store.getThreadShell(id);
      if (shell && (shell.activeRunId !== null || busyStatuses.has(shell.status))) return false;
    }
    return !(yield* terminal.hasAnyActiveSubprocess);
  }).pipe(Effect.orElseSucceed(() => false));

  const history = (project: ProjectId) =>
    readSkillHistory(store, project).pipe(Effect.orElseSucceed(() => []));
  const pastTasks = new Map<ProjectId, number>();
  let activeExam: readonly ExamTask[] = [];
  let activeCases: readonly TrialCase[] = [];
  let activeEvidence: readonly SkillImprovementEvidence[] = [];

  const account = Effect.gen(function* () {
    if (setup.reason) return { reason: setup.reason } as const;
    if (
      env.CODEX_HOME !== undefined ||
      (yield* fs.exists("/etc/codex").pipe(Effect.orElseSucceed(() => true)))
    ) {
      return { reason: "codex-setup" } as const;
    }
    const server = yield* settings.getSettings.pipe(Effect.option);
    if (server._tag === "None") return { reason: "codex-setup" } as const;
    const configured = server.value.providerInstances[codexId];
    const config = decodeCodex(configured?.config ?? {});
    const instance = yield* providers.getInstance(codexId);
    if (
      (configured?.environment?.length ?? 0) > 0 ||
      config._tag === "None" ||
      config.value.setupMode === "managed" ||
      config.value.homePath ||
      config.value.shadowHomePath ||
      config.value.binaryPath !== "codex" ||
      config.value.launchArgs.length > 0 ||
      !instance ||
      !instance.enabled ||
      instance.driverKind !== "codex"
    ) {
      return { reason: "codex-setup" } as const;
    }
    const snapshot = yield* instance.snapshot.getSnapshot;
    const { auth, usageLimits } = snapshot;
    if (
      auth.status !== "authenticated" ||
      auth.type !== "chatgpt" ||
      auth.endpoint ||
      auth.endpointUnknown ||
      !(yield* fs
        .exists(path.join(home, ".codex", "auth.json"))
        .pipe(Effect.orElseSucceed(() => false)))
    ) {
      return { reason: "codex-sign-in" } as const;
    }
    if (!snapshot.models.some(({ slug }) => slug === DEFAULT_MODEL)) {
      return { reason: "codex-setup" } as const;
    }
    if (
      !usageLimits ||
      usageLimits.unavailable ||
      usageLimits.needsUsageAccess ||
      usageLimits.zeroSpendCap ||
      (yield* Clock.currentTimeMillis) - Date.parse(usageLimits.checkedAt) > 15 * 60_000
    ) {
      return { reason: "codex-usage" } as const;
    }
    const windows = usageLimits.windows.filter(
      ({ modelIds }) => !modelIds || modelIds.includes(DEFAULT_MODEL),
    );
    return { usedPercent: windows.map(({ usedPercent }) => usedPercent) };
  });
  const loop = yield* makeStoredSkillImprovement(stateDir, skills, {
    initialWriter: {
      name: lessonWriterSkill,
      description: "Write improvements",
      instructions: defaultSkillWriter,
    },
    readiness: Effect.fn("SkillImprovement.readiness")(function* (projectId, local) {
      trialModel = undefined;
      if (!codex || !(yield* idle)) return;
      if (local) {
        trialModel = yield* Effect.promise((signal) => localWriter.find(signal));
        return trialModel && { idle: true, billing: "local" as const, usedPercent: [] };
      }
      const project = Option.getOrUndefined(
        yield* projects.getById(projectId).pipe(Effect.orElseSucceed(Option.none)),
      );
      if (
        !project ||
        (project.defaultModelSelection &&
          (project.defaultModelSelection.instanceId !== codexId ||
            project.defaultModelSelection.model !== DEFAULT_MODEL))
      ) {
        return;
      }
      const status = yield* account;
      if (status.reason) return;
      return { idle: true, billing: "subscription" as const, usedPercent: status.usedPercent };
    }),
    cases: Effect.fn("SkillImprovement.cases")(function* (projectId, pinned) {
      const project = yield* projects.getById(projectId).pipe(Effect.orElseSucceed(Option.none));
      activeExam =
        codex && Option.isSome(project)
          ? yield* codex.exam(project.value.workspaceRoot, pinned)
          : [];
      if (pinned === undefined) pastTasks.set(projectId, activeExam.length);
      activeCases =
        codex && Option.isSome(project)
          ? yield* readChatCases(store, projectId, project.value.workspaceRoot).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.map((found) => found.filter((item) => typeof item === "object")),
              Effect.orElseSucceed(() => []),
              Effect.flatMap(codex.provenCases),
            )
          : [];
      activeEvidence = (yield* history(projectId))
        .filter(({ hidden }) => !hidden)
        .flatMap((task) => task.evidence);
      return [
        ...activeExam.map((task) => ({
          id: task.id,
          finishedAt: task.finishedAt,
          hidden: task.hidden,
          exam: true,
          checks: 1 + (task.protectedTests?.length ?? 0),
        })),
        ...activeCases.map(({ id, hidden, finishedAt }) => ({ id, hidden, finishedAt })),
      ];
    }),
    evidence: () => Effect.sync(() => activeEvidence),
    prepareTrial: (startsRound) =>
      trialModel
        ? Effect.succeed(true)
        : (codex?.prepareTrial(startsRound) ?? Effect.succeed(false)),
    propose: ({ skill, evidence, writerInstructions }) =>
      Effect.promise((signal) =>
        localWriter.propose(skill, evidence, writerInstructions ?? defaultSkillWriter, signal),
      ),
    screen: (input) => Effect.promise((signal) => localWriter.screen(input, signal)),
    replay: ({ task, skill }) => {
      const examTask = activeExam.find(({ id }) => id === task.id);
      if (codex && examTask) return codex.replayExam(examTask, skill, trialModel);
      const recorded = activeCases.find(({ id }) => id === task.id);
      return codex && recorded ? codex.playCase(recorded, skill, trialModel) : Effect.succeed({});
    },
    unassisted: (task) => {
      const examTask = activeExam.find(({ id }) => id === task.id);
      return codex && examTask
        ? codex.replayExam(
            examTask,
            { name: "baseline", description: "", instructions: "" },
            trialModel,
          )
        : Effect.succeed({});
    },
  });

  const tick = Effect.fn("SkillImprovement.tick")(
    function* () {
      const view = yield* loop.view;
      if (view.mode === "off" || !(yield* idle)) return;
      const pending = view.entries.find(
        ({ status, writer }) => !writer && (status === "waiting" || status === "ready"),
      );
      if (pending) {
        if (
          pending.status === "waiting" &&
          (view.mode === "automatic" || pending.id === requested) &&
          (yield* loop.tryProposal(pending.id))
        ) {
          requested = undefined;
        }
        return;
      }
      for (const skill of yield* skills.list) {
        if (skill.projectId === null || skill.name === lessonWriterSkill) continue;
        if (yield* loop.monitor(skill.projectId, skill.name)) return;
        if (yield* loop.round(skill.projectId, skill.name)) return;
      }
    },
    (effect) => Effect.ignore(effect),
  );

  // Failing to read the mode leaves learning off.
  const initial = yield* loop.view.pipe(Effect.option);
  let learning = initial._tag === "Some" && initial.value.mode !== "off";
  yield* lessons.enable(learning);
  let enabledAt = yield* Clock.currentTimeMillis;
  const processedRuns = new Map<RunId, OrchestrationV2Run["status"]>();
  const pendingRuns = new Map<RunId, OrchestrationV2Run>();
  const memory = lessonFoxdb(fox, environmentId);
  let job: Fiber.Fiber<void> | undefined;
  let modelTest: Fiber.Fiber<void> | undefined;
  let discoverAfter = 0;
  const stop = Effect.gen(function* () {
    const current = job;
    const probing = modelTest;
    yield* loop.stop;
    if (probing) yield* Fiber.interrupt(probing);
    if (current) yield* Fiber.interrupt(current);
  });
  const learn = Effect.fn("SkillLearning.learn")(
    function* () {
      if (!(yield* idle)) return;
      const pending = pendingRuns.values().next();
      if (!pending.done && learning) {
        const { id, threadId } = pending.value;
        yield* Effect.gen(function* () {
          const { thread, runs, turnItems } = yield* store.getThreadRecords(
            threadId,
            ["runs", "turnItems"],
            {
              runIds: [id],
              turnItemRunIds: [id],
              turnItemTypes: ["user_message", "command_execution"],
            },
          );
          const run = runs[0];
          if (!run || thread.lineage.sideChat || thread.delegatedFrom || thread.historyOrigin)
            return;
          const project = yield* projects.getById(thread.projectId);
          if (project._tag === "None") return;
          const root = path.normalize(thread.worktreePath ?? project.value.workspaceRoot);
          const items = turnItems.filter(
            (item) =>
              item.type !== "command_execution" ||
              item.cwd === undefined ||
              path.normalize(item.cwd) === root,
          );
          const undone = run.status === "rolled_back";
          const observation = noticeFinishedWork(run, items, undone);
          if (!observation) return;
          yield* lessons.observe(
            {
              projectId: thread.projectId,
              threadId,
              runId: id,
              checks: observation.checks,
              undone,
              evidence: observation.evidence.map(({ id, kind }) => ({ id, kind })),
            },
            loop.writerInstructions(thread.projectId).pipe(
              Effect.filterOrElse(
                (instructions) => instructions !== undefined,
                () =>
                  skills
                    .readSnapshot(thread.projectId, lessonWriterSkill)
                    .pipe(Effect.map((skill) => skill?.instructions)),
              ),
              Effect.orElseSucceed(() => undefined),
            ),
            idle,
          );
        }).pipe(Effect.ignore);
        if (!(yield* idle)) return;
        if (pendingRuns.get(id) === pending.value) pendingRuns.delete(id);
        processedRuns.set(id, pending.value.status);
        if (processedRuns.size > 200) {
          const oldest = processedRuns.keys().next();
          if (!oldest.done) processedRuns.delete(oldest.value);
        }
      }
      if (yield* idle) {
        const now = yield* Clock.currentTimeMillis;
        if (learning && now >= discoverAfter && (yield* lessons.model) === undefined) {
          discoverAfter = now + 60_000;
          yield* lessons.test;
        }
        yield* lessons.sync(memory);
      }
      yield* tick();
    },
    (effect) => Effect.ignore(effect),
  );
  yield* forkParked(
    Effect.forever(
      Effect.sleep("30 seconds").pipe(
        Effect.andThen(
          Effect.gen(function* () {
            if (job || modelTest) return;
            job = yield* learn().pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  job = undefined;
                }),
              ),
              Effect.forkIn(scope),
            );
          }),
        ),
      ),
    ),
  );
  yield* forkParked(
    Effect.forever(
      Effect.sleep("1 second").pipe(
        Effect.andThen(
          Effect.gen(function* () {
            if (job && !(yield* idle)) yield* stop;
          }),
        ),
      ),
    ),
  );
  yield* forkParked(
    threads.streamReactorEvents("lifecycle").pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          if (event.type !== "run.updated" && event.type !== "run.created") return;
          const run = event.payload;
          if (busyStatuses.has(run.status)) yield* stop;
          if (
            !learning ||
            (run.status !== "completed" && run.status !== "rolled_back") ||
            run.completedAt === null ||
            DateTime.toEpochMillis(run.completedAt) < enabledAt ||
            processedRuns.get(run.id) === run.status
          )
            return;
          if (pendingRuns.size >= 100) {
            const oldest = pendingRuns.keys().next();
            if (!oldest.done) pendingRuns.delete(oldest.value);
          }
          pendingRuns.set(run.id, run);
        }),
      ),
      Effect.ignore,
    ),
  );

  yield* forkParked(
    host.streamChanges.pipe(
      Stream.runForEach((snapshot) =>
        snapshot.stale || snapshot.idle !== "true" || snapshot.onBattery !== "false"
          ? stop
          : Effect.void,
      ),
    ),
  );

  const act = Effect.fn("SkillImprovement.act")(function* ({ id, action }: SkillImprovementAction) {
    switch (action) {
      case "test-model": {
        if (!learning) return;
        if (modelTest) {
          yield* Fiber.await(modelTest);
          return;
        }
        if (job) yield* Fiber.interrupt(job);
        if (!learning) return;
        const fiber = yield* lessons.test.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              modelTest = undefined;
            }),
          ),
          Effect.forkIn(scope),
        );
        modelTest = fiber;
        yield* Fiber.await(fiber);
        return;
      }
      case "use-lesson":
        yield* lessons.act(id, "use");
        return;
      case "disable-lesson":
      case "forget-lesson":
        yield* lessons.act(id, action === "disable-lesson" ? "disable" : "forget");
        yield* lessons.retry;
        yield* lessons.sync(memory).pipe(Effect.ignore, Effect.forkIn(scope));
        return;
      case "allow-tests":
      case "stop-tests":
        yield* loop.setTests(action === "allow-tests");
        return;
      case "improve-writer":
      case "leave-writer":
        yield* loop.setImproveWriter(action === "improve-writer");
        return;
      case "test-locally":
      case "test-with-codex":
        yield* loop.setLocalTests(action === "test-locally");
        return;
      case "try": {
        const view = yield* loop.view;
        if (
          view.mode !== "off" &&
          view.tests.allowed &&
          view.entries.some(
            (entry) => entry.id === id && entry.status === "waiting" && !entry.writer,
          )
        ) {
          requested = id;
        }
        return;
      }
      case "dismiss":
        if (requested === id) requested = undefined;
        if (!(yield* loop.drop(id))) {
          return yield* new SavedSkillError({ reason: "proposal-not-pending" });
        }
        return;
      case "keep":
      case "undo": {
        yield* action === "keep" ? loop.keep(id) : loop.undo(id);
      }
    }
  });

  const suggestion = Effect.fn("SkillImprovement.suggestion")(function* (projectId: ProjectId) {
    const view = yield* loop.view.pipe(Effect.option);
    if (view._tag === "None" || view.value.mode === "off") return null;
    const model = yield* readImprovementSuggestion(runner, yield* history(projectId));
    if (!model) return null;
    const instance = yield* providers.getInstance(model.instanceId);
    if (!instance?.enabled) return null;
    const snapshot = yield* instance.snapshot.getSnapshot;
    return snapshot.status === "ready" && snapshot.models.some(({ slug }) => slug === model.model)
      ? model
      : null;
  });

  return SkillLearning.of({
    view: Effect.gen(function* () {
      const view = yield* loop.view;
      const { reason } = view.tests.local ? setup : yield* account;
      const unavailable = !view.tests.local && codex?.signInRequired() ? "codex-sign-in" : reason;
      const localModel = yield* lessons.model;
      const items = yield* Effect.forEach(yield* lessons.lessons, (lesson) =>
        projects.getById(ProjectId.make(lesson.projectId)).pipe(
          Effect.map((project) =>
            Option.map(project, ({ title }) => ({
              id: lesson.id,
              project: title,
              text: lesson.text,
              effect: lesson.effect,
              disabled: lesson.disabled,
              on: lesson.on,
              tested: lesson.tested === true,
              removing: lesson.removing,
              uses: lesson.uses,
              ...(lesson.command.startsWith("node --test ")
                ? { source: "repository" as const }
                : {}),
              ...(lesson.sources[0] ? { threadId: ThreadId.make(lesson.sources[0].threadId) } : {}),
            })),
          ),
          Effect.orElseSucceed(Option.none),
        ),
      );
      return {
        ...view,
        tests: {
          ...view.tests,
          ...(pastTasks.size === 0 ? {} : { pastTasks: Math.max(...pastTasks.values()) }),
        },
        lessons: items.flatMap((item) => (item._tag === "Some" ? [item.value] : [])),
        ...(localModel === undefined ? {} : { localModel }),
        ...(unavailable === undefined ? {} : { unavailable }),
        ...(requested === undefined ? {} : { requestedId: requested }),
      };
    }),
    stop,
    suggestion,
    setMode: Effect.fn("SkillImprovement.setMode")(function* (mode) {
      yield* loop.setMode(mode);
      if (!learning && mode !== "off") enabledAt = yield* Clock.currentTimeMillis;
      learning = mode !== "off";
      yield* lessons.enable(learning);
      if (!learning) {
        requested = undefined;
        pendingRuns.clear();
        processedRuns.clear();
        yield* stop;
      }
    }),
    act,
  });
});

export const layer = Layer.effect(SkillLearning, make);
