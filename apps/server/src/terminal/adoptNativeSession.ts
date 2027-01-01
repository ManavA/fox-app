import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import {
  NATIVE_TERMINAL_AGENTS,
  nativeAgentMatchesProvider,
  readNativeTerminalId,
  ThreadTerminalUnavailableError,
  type TerminalAdoptNativeInput,
  type ThreadTerminalUnavailableReason,
} from "@t3tools/contracts/terminal";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import { nativeImportedUserText } from "../project/AgentSessionScanner.ts";
import * as AcpRegistrySessions from "../provider/AcpRegistrySessions.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "./Manager.ts";
import { findDefaultChatModel } from "@t3tools/shared/model";

export const makeAdoptNativeSession = Effect.gen(function* () {
  const terminals = yield* TerminalManager.TerminalManager;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const sessions = yield* AcpRegistrySessions.AcpRegistrySessions;
  const threadLaunch = yield* ThreadLaunch.ThreadLaunchService;
  const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
  const history = yield* AgentSessionImporter.NativeHistoryImporter;
  const settings = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;

  return Effect.fn("terminal.adoptNativeSession")(function* (input: TerminalAdoptNativeInput) {
    const unavailable = (reason: ThreadTerminalUnavailableReason, cause?: unknown) =>
      new ThreadTerminalUnavailableError({ threadId: input.threadId, reason, cause });
    const failed = Effect.mapError((cause: unknown) => unavailable("start-failed", cause));
    const native = readNativeTerminalId(input.terminalId);
    if (native === null) return yield* unavailable("unsupported");
    const project = yield* sessions.project(input.projectId).pipe(failed);

    return yield* terminals
      .handoffNative(input, (session) =>
        Effect.gen(function* () {
          if (
            path.resolve(session.cwd) !==
            path.resolve(session.worktreePath ?? project.workspaceRoot)
          ) {
            return yield* unavailable("unsupported");
          }
          const matching = (yield* providers.getProviders).filter((provider) =>
            nativeAgentMatchesProvider(
              native.agent,
              provider,
              session.modelSelection?.instanceId ?? session.providerInstanceId,
            ),
          );
          if (matching.length !== 1) return yield* unavailable("unsupported");
          const provider = matching[0]!;
          const { instanceId, driver } = provider;
          const owner = yield* sessions
            .findOwner({ driver, instanceId, sessionId: session.id })
            .pipe(failed);
          const threadId = owner ?? ThreadId.make(`import:${instanceId}:${session.id}`);
          const recorded =
            owner === null
              ? yield* history.readRecordedSession({
                  source: driver,
                  providerInstanceId: instanceId,
                  sessionId: session.id,
                  cwd: session.cwd,
                  since: Number.NEGATIVE_INFINITY,
                })
              : undefined;
          if (owner === null) {
            const selection = session.modelSelection;
            const model =
              selection === undefined
                ? findDefaultChatModel(provider.models, ({ slug }) => ({ driver, slug }))
                : provider.models.find(({ slug }) => slug === selection.model);
            if (model === undefined) return yield* unavailable("unsupported");
            const nativeTitle = nativeImportedUserText(driver, session.title).trim();
            const mode =
              recorded?.runtimeMode ??
              resolveProjectSettings(yield* settings.getSettings.pipe(failed), project.id, project)
                .settings.defaultRuntimeMode;
            yield* startup
              .enqueueCommand(
                threadLaunch.launch({
                  commandId: CommandId.make(`terminal-adopt:${threadId}`),
                  threadId,
                  projectId: input.projectId,
                  title:
                    nativeTitle || recorded?.title || NATIVE_TERMINAL_AGENTS[native.agent].label,
                  modelSelection: selection ?? { instanceId, model: model.slug },
                  runtimeMode: clampManagedRuntimeMode(settings.managedPolicy, mode) ?? mode,
                  interactionMode: "default",
                  workspaceStrategy:
                    session.worktreePath === null
                      ? { type: "root" }
                      : { type: "existing_worktree", worktreePath: session.worktreePath },
                  importedNativeThread: {
                    ref: { driver, nativeId: session.id, strength: "strong" },
                  },
                  createdBy: "user",
                  creationSource: "web",
                }),
              )
              .pipe(failed);
          }
          yield* history
            .importNativeHistory({
              threadId,
              workspaceRoot: session.cwd,
              preferRecord: true,
              ...(recorded === undefined ? {} : { recorded }),
            })
            .pipe(Effect.mapError((cause) => unavailable("history-unavailable", cause)));
          return { threadId };
        }),
      )
      .pipe(
        Effect.mapError((cause) => {
          switch (cause._tag) {
            case "ThreadTerminalUnavailableError":
              return cause;
            case "TerminalProgramBusyError":
              return unavailable("turn-running");
            case "TerminalNotRunningError":
              return unavailable("still-closing");
            case "TerminalSessionLookupError":
              return unavailable("no-session");
            default:
              return unavailable("start-failed", cause);
          }
        }),
      );
  });
});
