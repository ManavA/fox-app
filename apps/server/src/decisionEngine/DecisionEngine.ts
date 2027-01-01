// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The settings write uses a single native atomic rename inside the serialized action.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  DecisionSettings,
  DecisionSettingsError,
  DecisionTrial,
  decisionKinds,
  type DecisionAction,
  type DecisionAnswer,
  type DecisionRequest,
  type DecisionStatus,
  type LocalModelStartProblem,
} from "@t3tools/contracts/decisionEngine";
import type { FoxChooseInput, FoxChooseResult } from "@t3tools/contracts/fox";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import { getLocalModel, localModelCatalog } from "./catalog.ts";
import { chooseWithin } from "./chooseName.ts";
import { DecisionEngineCore, shouldEnable } from "./engine.ts";
import { createLocalModelDownloads } from "./modelDownloads.ts";
import { assessLocalModelFit, resolveLocalModelExecution } from "./modelFit.ts";
import { localModelRunnerDownloadBytes } from "./runnerInstaller.ts";
import {
  findLocalModelProgram,
  LocalModelRunner,
  resolveLocalModelProgramIdentity,
} from "./modelRunner.ts";
import { scoreTrial, trialFingerprint } from "./trials.ts";

const SavedState = Schema.Struct({
  settings: DecisionSettings,
  trials: Schema.Array(DecisionTrial),
});
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(SavedState));
const decodeOldSettings = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      settings: DecisionSettings,
    }),
  ),
);
const textModelId = "qwen3.5-4b";
const fingerprintFor = (modelId: string, runnerIdentity: string) => {
  const { id, files, revision } = getLocalModel(modelId);
  return trialFingerprint({ id, files, revision }, runnerIdentity);
};
const isSettingsError = Schema.is(DecisionSettingsError);
const defaults: DecisionSettings = {
  enabled: true,
  modelId: null,
  programPath: null,
  kinds: { "worker-question": "auto", "lesson-relevance": "auto", "check-focus": "auto" },
};

export class DecisionEngine extends Context.Service<
  DecisionEngine,
  {
    readonly revision: Effect.Effect<number>;
    readonly generateText: (input: { prompt: string }, signal: AbortSignal) => Promise<string>;
    readonly decide: (request: DecisionRequest) => Effect.Effect<DecisionAnswer>;
    /** Which name the words mean; empty unless a decision model is on and running. */
    readonly chooseName: (input: FoxChooseInput) => Effect.Effect<FoxChooseResult>;
    readonly status: (canManage: boolean) => Effect.Effect<DecisionStatus, DecisionSettingsError>;
    readonly act: (
      action: DecisionAction,
      canManage: boolean,
    ) => Effect.Effect<DecisionStatus, DecisionSettingsError>;
  }
>()("t3/decisionEngine/DecisionEngine") {}

// Rounded apart, so the two never read the same.
const memoryGB = (bytes: number, round: (value: number) => number) =>
  (round((bytes / 1024 ** 3) * 10) / 10).toFixed(1);

function startProblemMessage(problem: LocalModelStartProblem) {
  return problem.reason === "low-memory"
    ? `Not enough free memory. This model needs ${memoryGB(problem.neededBytes, Math.ceil)} GB and ${memoryGB(problem.freeBytes, Math.floor)} GB is free.`
    : "This local model did not start.";
}

const make = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const now = () => clock.currentTimeMillisUnsafe();
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const path = NodePath.join(stateDir, "decision-engine.json");
  const detectExecution = () => resolveLocalModelExecution(stateDir, platform, architecture);
  const initial = yield* Effect.promise(async () => {
    try {
      const raw = await NodeFSP.readFile(path, "utf8");
      try {
        return decode(raw);
      } catch {
        return { ...decodeOldSettings(raw), trials: [] };
      }
    } catch {
      return { settings: defaults, trials: [] };
    }
  });
  let revision = 0;
  let settings = initial.settings;
  let trials = initial.trials;
  let actions = Promise.resolve();
  const core = new DecisionEngineCore(1_500, now);
  const downloads = createLocalModelDownloads(stateDir, platform, architecture);
  const runner = new LocalModelRunner();
  let activeTrial: { controller: AbortController; work: Promise<void> } | undefined;
  let trialError: string | null = null;
  let trialStartProblem: LocalModelStartProblem | undefined;
  let nextStart = 0;
  let shutDown = false;
  let changingSettings = false;
  let textActive = false;
  let hardware: { at: number; value: ReturnType<typeof detectExecution> } | undefined;

  const readHardware = (force = false) => {
    if (force || !hardware || now() - hardware.at > 15_000) {
      hardware = { at: now(), value: detectExecution() };
    }
    return hardware.value;
  };
  const save = async (nextSettings: DecisionSettings, nextTrials: readonly DecisionTrial[]) => {
    await NodeFSP.writeFile(
      `${path}.tmp`,
      JSON.stringify({ settings: nextSettings, trials: nextTrials }),
      {
        mode: 0o600,
      },
    );
    await NodeFSP.rename(`${path}.tmp`, path);
    settings = nextSettings;
    trials = nextTrials;
    revision++;
  };
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    const current = actions.then(action);
    actions = current.then(
      () => {},
      () => {},
    );
    return current;
  };
  const stopTrial = () => {
    activeTrial?.controller.abort();
  };
  const fitFor = async (modelId: string, force = false) => {
    const [detected, download] = await Promise.all([
      readHardware(force),
      downloads.status(modelId),
    ]);
    const { freeMemoryBytes, ...hardware } = detected.hardware;
    const fit = assessLocalModelFit(getLocalModel(modelId), {
      ...hardware,
      ...(freeMemoryBytes !== undefined && !runner.ready(modelId) ? { freeMemoryBytes } : {}),
      diskBytes:
        detected.hardware.diskBytes === null
          ? null
          : detected.hardware.diskBytes + download.downloadedBytes,
    });
    return { fit, download, execution: detected };
  };
  const startModel = async (modelId: string, allowed: () => boolean) => {
    if (shutDown || !allowed() || !getLocalModel(modelId).ready) return false;
    if (runner.ready(modelId)) return true;
    runner.startProblem = undefined;
    const { fit, download, execution } = await fitFor(modelId, true);
    if (shutDown || !allowed() || download.state !== "installed") return false;
    if (!fit.compatible) {
      const { freeMemoryBytes, memoryBytes } = execution.hardware;
      if (
        freeMemoryBytes !== undefined &&
        freeMemoryBytes < fit.requiredMemoryBytes &&
        memoryBytes !== null &&
        memoryBytes * 0.75 >= fit.requiredMemoryBytes
      ) {
        runner.startProblem = {
          reason: "low-memory",
          neededBytes: fit.requiredMemoryBytes,
          freeBytes: freeMemoryBytes,
        };
      }
      return false;
    }
    return runner.start({
      id: modelId,
      dataDir: stateDir,
      mode: modelId === textModelId ? "text" : "decision",
      programPath: settings.programPath,
      memoryBytes: fit.requiredMemoryBytes,
      freeMemory: execution.freeMemory,
      deviceArgs: execution.deviceArgs,
      ...(execution.runnerBackend ? { runnerBackend: execution.runnerBackend } : {}),
      ...(execution.deviceEnv ? { deviceEnv: execution.deviceEnv } : {}),
      acquire: (signal) => downloads.acquire(modelId, signal),
    });
  };
  const generateText = async ({ prompt }: { prompt: string }, signal: AbortSignal) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    while (textActive || activeTrial || changingSettings) {
      deadline.throwIfAborted();
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    deadline.throwIfAborted();
    if (shutDown) throw new Error("Fox is shutting down.");
    textActive = true;
    const cancel = () => {
      void runner.stop();
    };
    try {
      if (!runner.ready(textModelId)) {
        await runner.stop();
        deadline.throwIfAborted();
        deadline.addEventListener("abort", cancel, { once: true });
        if (!(await startModel(textModelId, () => !deadline.aborted && !changingSettings))) {
          throw new Error(
            runner.startProblem
              ? startProblemMessage(runner.startProblem)
              : "Download the local text model in Settings before using it.",
          );
        }
      }
      deadline.throwIfAborted();
      return await runner.chat(
        textModelId,
        {
          system: "Follow the requested format. Return only the text requested.",
          prompt,
          maxTokens: 2_048,
        },
        deadline,
      );
    } finally {
      deadline.removeEventListener("abort", cancel);
      textActive = false;
      nextStart = 0;
    }
  };
  const runTrial = (modelId: string) => {
    if (activeTrial || textActive)
      throw new DecisionSettingsError({ message: "The local model runner is busy." });
    trialError = null;
    trialStartProblem = undefined;
    const controller = new AbortController();
    const work = (async () => {
      if (!runner.ready(modelId)) await runner.stop();
      controller.signal.throwIfAborted();
      if (!(await startModel(modelId, () => !controller.signal.aborted && !textActive))) {
        const problem = runner.startProblem;
        if (!controller.signal.aborted) trialStartProblem = problem;
        throw new DecisionSettingsError({
          message: problem
            ? startProblemMessage(problem)
            : runner.state === "missing"
              ? "The program that runs local models is missing."
              : "Fox could not start this local model. Check its download.",
        });
      }
      const identity = runner.identity(modelId);
      if (!identity) throw new Error("The trial runner stopped.");
      const fingerprint = fingerprintFor(modelId, identity);
      const results: DecisionTrial[] = [];
      for (const kind of decisionKinds) {
        const ask = (request: DecisionRequest, signal: AbortSignal) =>
          runner.ask(modelId, request, signal);
        const rules = await scoreTrial(core, kind, "development", undefined, controller.signal);
        const heldOutRules = await scoreTrial(core, kind, "heldOut", undefined, controller.signal);
        const model = await scoreTrial(core, kind, "development", ask, controller.signal);
        const heldOutModel = await scoreTrial(core, kind, "heldOut", ask, controller.signal);
        let enabledByTrial = shouldEnable(rules, model) && shouldEnable(heldOutRules, heldOutModel);
        if (enabledByTrial) {
          const repeat = await scoreTrial(core, kind, "development", ask, controller.signal);
          const repeatHeldOut = await scoreTrial(core, kind, "heldOut", ask, controller.signal);
          enabledByTrial = shouldEnable(rules, repeat) && shouldEnable(heldOutRules, repeatHeldOut);
        }
        results.push({
          modelId,
          kind,
          fingerprint,
          rules,
          model,
          heldOut: { rules: heldOutRules, model: heldOutModel },
          enabledByTrial,
          at: now(),
        });
      }
      await serialize(async () => {
        if (!controller.signal.aborted) {
          await save(settings, [
            ...trials.filter((result) => result.modelId !== modelId),
            ...results,
          ]);
        }
      });
    })()
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          trialError = isSettingsError(error)
            ? error.message
            : "Fox could not complete the local model trial.";
      })
      .finally(async () => {
        if (modelId !== settings.modelId) await runner.stop();
        if (activeTrial?.controller === controller) activeTrial = undefined;
      });
    activeTrial = { controller, work };
  };

  const status = async (canManage: boolean): Promise<DecisionStatus> => {
    const { hardware: detected, runnerBackend } = await readHardware();
    const models = await Promise.all(
      localModelCatalog
        .filter((model) => model.ready)
        .map(async (entry) => {
          const { fit, download } = await fitFor(entry.id);
          return { entry, fit, download };
        }),
    );
    const program = await findLocalModelProgram(settings.programPath, stateDir, runnerBackend);
    const runnerState =
      runner.state === "stopped" || runner.state === "missing"
        ? program
          ? "stopped"
          : "missing"
        : runner.state;
    const identity =
      trials.length > 0 && program
        ? await resolveLocalModelProgramIdentity(
            settings.programPath,
            stateDir,
            runnerBackend,
          ).catch(() => undefined)
        : undefined;
    return {
      canManage,
      trialError,
      ...(trialStartProblem ? { trialStartProblem } : {}),
      hardware: detected,
      models,
      runner: runnerState,
      runnerDownloadBytes: program
        ? 0
        : localModelRunnerDownloadBytes(platform, architecture, runnerBackend),
      settings: canManage ? settings : { ...settings, programPath: null },
      trialRunning: activeTrial !== undefined,
      trials: trials.filter(
        (trial) =>
          identity &&
          trial.modelId &&
          models.some(({ entry }) => entry.id === trial.modelId) &&
          trial.fingerprint === fingerprintFor(trial.modelId, identity),
      ),
      recent: core.recent(),
    };
  };

  const perform = async (action: DecisionAction) => {
    switch (action.action) {
      case "enabled":
        await save({ ...settings, enabled: action.enabled }, trials);
        if (!action.enabled) {
          stopTrial();
          if (!textActive) await runner.stop();
        }
        return;
      case "kind":
        await save(
          { ...settings, kinds: { ...settings.kinds, [action.kind]: action.mode } },
          trials,
        );
        return;
      case "program":
        if (
          action.programPath !== null &&
          (!NodePath.isAbsolute(action.programPath) || action.programPath.includes("\0"))
        ) {
          throw new DecisionSettingsError({ message: "Enter an absolute path to llama-server." });
        }
        stopTrial();
        await runner.stop();
        await save({ ...settings, programPath: action.programPath }, trials);
        nextStart = 0;
        return;
    }
    const { modelId } = action;
    const model = localModelCatalog.find((entry) => entry.id === modelId && entry.ready);
    if (!model) throw new DecisionSettingsError({ message: "This model is unavailable in Fox." });
    switch (action.action) {
      case "download": {
        const { execution, fit } = await fitFor(modelId, true);
        if (fit.rating === "does-not-fit")
          throw new DecisionSettingsError({ message: fit.reason ?? "This model does not fit." });
        await downloads.start(modelId, settings.programPath, execution.runnerBackend);
        return;
      }
      case "model-off":
        if (settings.modelId === modelId) {
          await save({ ...settings, enabled: false }, trials);
          stopTrial();
          if (!textActive) await runner.stop();
        }
        return;
      case "cancel":
        await downloads.cancel(modelId);
        return;
      case "remove":
        await downloads.remove(modelId);
        if (settings.modelId === modelId || trials.some((trial) => trial.modelId === modelId)) {
          await save(
            { ...settings, modelId: settings.modelId === modelId ? null : settings.modelId },
            trials.filter((trial) => trial.modelId !== modelId),
          );
        }
        return;
      case "try":
      case "select": {
        if (activeTrial || textActive)
          throw new DecisionSettingsError({ message: "The local model runner is busy." });
        if (modelId === textModelId)
          throw new DecisionSettingsError({ message: "Choose the local text model in Providers." });
        if ((await downloads.status(modelId)).state !== "installed") {
          throw new DecisionSettingsError({ message: "Download this model first." });
        }
        const select = action.action === "select" || settings.modelId === null;
        if (select && settings.modelId !== modelId) {
          await runner.stop();
          nextStart = 0;
        }
        if (select)
          await save(
            {
              ...settings,
              modelId,
              enabled: settings.enabled || action.action === "select",
              kinds:
                action.action !== "select"
                  ? settings.kinds
                  : action.force
                    ? { "worker-question": "on", "lesson-relevance": "on", "check-focus": "on" }
                    : defaults.kinds,
            },
            trials,
          );
        if (action.action === "try") runTrial(modelId);
      }
    }
  };

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      shutDown = true;
      stopTrial();
      await Promise.all([runner.dispose(), downloads.shutdown()]);
      await activeTrial?.work;
    }),
  );

  const decide = Effect.fn("DecisionEngine.decide")((request: DecisionRequest) =>
    Effect.promise(() => {
      const generation = revision;
      const modelId = settings.modelId;
      const mode = settings.kinds[request.kind];
      const allowed = () =>
        generation === revision &&
        settings.enabled &&
        !activeTrial &&
        !textActive &&
        !changingSettings &&
        !shutDown;
      const hasTrial = trials.some(
        (trial) => trial.kind === request.kind && trial.modelId === modelId,
      );
      return core.decide(
        request,
        modelId &&
          modelId !== textModelId &&
          allowed() &&
          (mode === "on" || (mode === "auto" && hasTrial))
          ? async (input, signal) => {
              if (!runner.ready(modelId)) {
                if (now() >= nextStart) {
                  nextStart = now() + 5_000;
                  void (async () => {
                    if (runner.ready(textModelId)) await runner.stop();
                    await startModel(modelId, allowed);
                  })().catch(() => undefined);
                }
                return undefined;
              }
              if (mode === "auto") {
                const identity = runner.identity(modelId);
                if (!identity) return undefined;
                const fingerprint = fingerprintFor(modelId, identity);
                const trial = trials.find(
                  (entry) => entry.kind === request.kind && entry.fingerprint === fingerprint,
                );
                if (!trial) {
                  if (now() >= nextStart) {
                    nextStart = now() + 120_000;
                    runTrial(modelId);
                  }
                  return undefined;
                }
                if (!trial.enabledByTrial) return undefined;
              }
              if (!allowed()) return undefined;
              return runner.ask(modelId, input, signal);
            }
          : undefined,
        true,
        allowed,
      );
    }),
  );
  const chooseName = Effect.fn("DecisionEngine.chooseName")((input: FoxChooseInput) =>
    Effect.promise(async () => {
      const { enabled, modelId } = settings;
      const isFree = !activeTrial && !textActive && !changingSettings && !shutDown;
      if (!enabled || modelId === null || modelId === textModelId || !isFree) return { likely: [] };
      return { likely: await chooseWithin((signal) => runner.chooseName(modelId, input, signal)) };
    }),
  );
  return DecisionEngine.of({
    chooseName,
    revision: Effect.sync(() => revision),
    generateText,
    decide,
    status: Effect.fn("DecisionEngine.status")((canManage: boolean) =>
      Effect.tryPromise({
        try: () => status(canManage),
        catch: () =>
          new DecisionSettingsError({ message: "Fox could not read local model status." }),
      }),
    ),
    act: Effect.fn("DecisionEngine.act")((action: DecisionAction, canManage: boolean) =>
      Effect.tryPromise({
        try: async () => {
          if (!canManage)
            throw new DecisionSettingsError({
              message: "Manage local models from the host’s desktop app or startup link.",
            });
          await serialize(async () => {
            revision++;
            changingSettings = true;
            try {
              await perform(action);
            } finally {
              changingSettings = false;
            }
          });
          return status(canManage);
        },
        catch: (cause) =>
          isSettingsError(cause)
            ? cause
            : new DecisionSettingsError({
                message:
                  action.action === "remove"
                    ? "Fox could not remove this model. Stop it first if it is running."
                    : "Fox could not complete this action.",
              }),
      }),
    ),
  });
});

export const layer = Layer.effect(DecisionEngine, make);
