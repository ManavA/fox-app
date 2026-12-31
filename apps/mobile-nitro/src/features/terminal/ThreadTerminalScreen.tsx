import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  createTerminalPasteSession,
  encodeTerminalPaste,
  hostPlatformFromOs,
  resolveModifiedTerminalInput,
  type HostPlatform,
  type PendingModifier,
} from "@t3tools/client-runtime/mobile-terminal-input";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  mobileTerminalPrimaryAction,
  terminalMessageWrite,
  terminalMessageTarget,
  terminalMessageMatchesTarget,
  readTerminalMessageDraftTarget,
  clearTerminalMessageDraft,
  readTerminalMessageDraft,
  saveTerminalMessageDraft,
  terminalPresentationSelection,
  type KnownTerminalSession,
} from "@t3tools/client-runtime/state/terminal";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  AGENT_TERMINAL_ID,
  DEFAULT_TERMINAL_ID,
  type TerminalWriteInput,
  readNativeTerminalId,
} from "@t3tools/contracts/terminal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { copyText, randomUUID, t3Platform } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentCatalog, environmentPresentations } from "../../state/environments.ts";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  normalizeTerminalFontSize,
  TERMINAL_FONT_SIZE_STEP,
} from "../../state/preferences.logic.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, readEnvironmentScope } from "../../state/server.ts";
import {
  displayedTerminalAtom,
  terminalEnvironment,
  useAttachedTerminalSession,
  useKnownTerminalSessions,
  setTerminalColors,
} from "../../state/terminal.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  projectAtomOrNone,
} from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { EnvironmentConnectionNotice } from "../../ui/EnvironmentConnectionNotice.tsx";
import { type MenuItem, NavigationBar } from "../../ui/NavigationBar.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { alert, confirm } from "../../ui/uikit.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { useTheme } from "../../ui/theme.ts";
import {
  type PendingTerminalLaunch,
  takePendingTerminalLaunch,
  useInitialTerminalLaunchLocation,
} from "./terminalLaunchContext.ts";
import {
  basename,
  buildTerminalMenuSessions,
  getTerminalStatusLabel,
  nextOpenTerminalId,
  previousLiveTerminalId,
  resolveTerminalSessionLabel,
  type TerminalMenuSession,
} from "./terminalMenu.ts";
import { getMobileTerminalTheme } from "./terminalTheme.ts";
import { cacheTerminalGridSize, getCachedTerminalGridSize } from "./terminalUiState.ts";
import {
  type TerminalAccessoryItem,
  TerminalSurface,
  type TerminalSurfaceHandle,
} from "./TerminalSurface.tsx";
import { useTerminalExitNavigation } from "./useTerminalExitNavigation.ts";

const DEFAULT_TERMINAL_COLS = 80;
const DEFAULT_TERMINAL_ROWS = 24;

type ToolbarAction =
  | { readonly kind: "send"; readonly key: string; readonly label: string; readonly data: string }
  | { readonly kind: "clear"; readonly key: string; readonly label: string }
  | {
      readonly kind: "modifier";
      readonly key: string;
      readonly label: string;
      readonly modifier: PendingModifier;
    };

function inferHostPlatform(environmentLabel: string | null): HostPlatform {
  const value = environmentLabel?.toLowerCase() ?? "";
  if (value.includes("mac") || value.includes("imac") || value.includes("darwin")) return "mac";
  if (value.includes("windows") || value.includes("win")) return "windows";
  if (value.includes("linux") || value.includes("ubuntu") || value.includes("debian")) {
    return "linux";
  }
  return "unknown";
}

function pickRunningTerminalSessionForBootstrap(
  sessions: ReadonlyArray<KnownTerminalSession>,
): KnownTerminalSession | null {
  const running = sessions.filter(
    (session) => session.state.status === "running" || session.state.status === "starting",
  );
  return (
    running.find((session) => session.target.terminalId === DEFAULT_TERMINAL_ID) ??
    running[0] ??
    null
  );
}

function useTerminalAccess(environmentId: EnvironmentId) {
  const result = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const session = AsyncResult.getOrElse(result, () => null);
  const failed = result._tag === "Failure";
  const isAuthenticated = !failed && session?.authenticated === true;
  return {
    checked: session !== null || failed,
    failed,
    isAuthenticated,
    canOperate:
      isAuthenticated && session !== null && sessionGrantsScope(session, AuthTerminalOperateScope),
    canRead:
      isAuthenticated && session !== null && sessionGrantsScope(session, AuthTerminalReadScope),
  };
}

/** The thread's workspace folder, its worktree paths and project, for where a shell opens. */
function useTerminalThread(threadRef: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const shell = useAtomValue(environmentThreadShells.threadShellAtom(threadRef));
  const detailProjectId = useAtomValue(
    environmentThreadDetails.threadOutlineAtom(threadRef),
    (thread) => thread?.projection.thread.projectId,
  );
  const detailWorktreePath = useAtomValue(environmentThreadDetails.worktreePathAtom(threadRef));
  const projectId = shell?.projectId ?? detailProjectId ?? null;
  const project = useAtomValue(projectAtomOrNone(threadRef.environmentId, projectId));
  return {
    project,
    threadShellWorktreePath: shell?.worktreePath ?? null,
    threadDetailWorktreePath: detailWorktreePath ?? null,
  };
}

export interface ThreadTerminalInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly terminalId?: string | undefined;
  readonly onSelectTerminalId: (terminalId: string) => void;
  readonly onMaximize: (terminalId: string) => void;
  readonly onClose: () => void;
}

/** apps/mobile's ThreadTerminalRouteScreen: one shell of the thread, full screen or in inspector. */
export function ThreadTerminalScreen(props?: {
  readonly inspector?: ThreadTerminalInspectorProps;
}) {
  const routeParams = useRoute().params as DetailRoutes["ThreadTerminal"];
  const inspector = props?.inspector;
  const environmentId = inspector?.environmentId ?? routeParams.environmentId;
  const threadId = inspector?.threadId ?? routeParams.threadId;
  const rawTerminalId = inspector !== undefined ? inspector.terminalId : routeParams.terminalId;
  const access = useTerminalAccess(environmentId);
  const knownSessions = useKnownTerminalSessions({ environmentId, threadId });
  const requestedTerminalId = rawTerminalId?.trim() ? rawTerminalId : null;
  // A route without a terminal shows the thread's running one. The choice is made once, from the
  // first session list that has one, so the terminal shown does not change under the user.
  const [bootstrapTerminalId, setBootstrapTerminalId] = useState<string | null>(null);
  const runningSession = knownSessions.sessions
    ? (pickRunningTerminalSessionForBootstrap(knownSessions.sessions) ??
      (access.canOperate ? null : (knownSessions.sessions[0] ?? null)))
    : null;
  if (
    requestedTerminalId === null &&
    bootstrapTerminalId === null &&
    runningSession !== null &&
    runningSession.target.terminalId !== DEFAULT_TERMINAL_ID
  ) {
    setBootstrapTerminalId(runningSession.target.terminalId);
  }
  const [view, setView] = useState({
    requestedId: requestedTerminalId,
    presentationId: undefined as string | undefined,
    terminalId: null as string | null,
    loaded: false,
  });
  const nextView = terminalPresentationSelection(view, requestedTerminalId, knownSessions.sessions);
  if (nextView !== view) setView(nextView);
  const presentedTerminalId = knownSessions.sessions?.some(
    (session) => session.target.terminalId === view.terminalId,
  )
    ? view.terminalId
    : null;
  const explicitTerminalId = presentedTerminalId ?? requestedTerminalId ?? bootstrapTerminalId;
  const terminalId = explicitTerminalId ?? DEFAULT_TERMINAL_ID;
  const focused = useIsFocused();
  useLayoutEffect(() => {
    if (!focused) return;
    const target = { environmentId, threadId, terminalId };
    appAtomRegistry.set(displayedTerminalAtom, target);
    return () => {
      if (appAtomRegistry.get(displayedTerminalAtom) === target) {
        appAtomRegistry.set(displayedTerminalAtom, null);
      }
    };
  }, [environmentId, focused, threadId, terminalId]);
  return (
    <ThreadTerminal
      key={`${environmentId}:${threadId}:${terminalId}`}
      environmentId={environmentId}
      threadId={threadId}
      terminalId={terminalId}
      hasExplicitTerminalId={explicitTerminalId !== null}
      access={access}
      knownSessions={knownSessions}
      inspector={inspector}
    />
  );
}

function readLiveTerminalSessions(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  resolve: ReturnType<typeof useMessages>,
): ReadonlyArray<TerminalMenuSession> {
  if (!readEnvironmentScope(environmentId, AuthTerminalReadScope)) return [];
  const result = appAtomRegistry.get(terminalEnvironment.metadata({ environmentId, input: null }));
  return AsyncResult.getOrElse(result, () => [])
    .filter((summary) => summary.threadId === threadId)
    .map((summary) => ({
      terminalId: summary.terminalId,
      cwd: summary.cwd,
      status: summary.status,
      hasRunningSubprocess: summary.hasRunningSubprocess,
      displayLabel: resolveTerminalSessionLabel(summary.terminalId, summary, resolve),
      updatedAt: summary.updatedAt,
    }));
}

function ThreadTerminal(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly terminalId: string;
  readonly hasExplicitTerminalId: boolean;
  readonly access: ReturnType<typeof useTerminalAccess>;
  readonly knownSessions: ReturnType<typeof useKnownTerminalSessions>;
  readonly inspector?: ThreadTerminalInspectorProps | undefined;
}) {
  const { environmentId, threadId, terminalId, access } = props;
  const { canOperate, canRead } = access;
  const {
    sessions: knownSessions,
    isPending: sessionsPending,
    error: sessionsError,
  } = props.knownSessions;
  const m = useMessages();
  const locale = useFormattingLocale();
  const fontSizeFormat = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const appearance = theme.appearance;
  const typography = useAppearanceTypography();
  const activeThemeId = useAtomValue(preferencesAtom, (p) =>
    appearance === "dark" ? p.darkThemeId : p.lightThemeId,
  );
  const fontSize = typography.appearance.terminalFontSize;
  const terminalTheme = getMobileTerminalTheme(activeThemeId, appearance);
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const isEnvironmentReady = presentation?.connection.phase === "connected";
  const environmentLabel = presentation?.entry.target.label ?? m(msg("Environment"));
  const { project, threadShellWorktreePath, threadDetailWorktreePath } = useTerminalThread({
    environmentId,
    threadId,
  });
  const workspaceRoot = project?.workspaceRoot ?? null;
  const terminalKey = `${environmentId}:${threadId}:${terminalId}`;
  const activeKnownSession =
    knownSessions?.find((session) => session.target.terminalId === terminalId) ?? null;
  const hasTerminalTarget = props.hasExplicitTerminalId || activeKnownSession !== null;
  const interruptedCommand = activeKnownSession?.state.summary?.interruptedCommand;
  const answerInterrupted = (action: "run" | "dismiss") =>
    void runAtomCommand(appAtomRegistry, terminalEnvironment.interruptedCommand, {
      environmentId,
      input: { threadId, terminalId, action },
    });

  // Any new positive value triggers a capture; it only ever increases.
  const [captureRequest, setCaptureRequest] = useState(0);
  const [keyboardFocusRequest, setKeyboardFocusRequest] = useState(0);
  const [pendingModifier, setPendingModifier] = useState<PendingModifier | null>(null);
  const surface = useRef<TerminalSurfaceHandle>(null);

  const [pendingLaunch] = useState<PendingTerminalLaunch | null>(() =>
    takePendingTerminalLaunch({ environmentId, threadId, terminalId }),
  );
  const [initialAttachGridSize] = useState(
    () =>
      getCachedTerminalGridSize({ environmentId, threadId, terminalId }) ?? {
        cols: DEFAULT_TERMINAL_COLS,
        rows: DEFAULT_TERMINAL_ROWS,
      },
  );
  const messageKey = JSON.stringify([environmentId, threadId, terminalId]);
  const [messageOpen, setMessageOpen] = useState(false);
  const [messageTarget, setMessageTarget] = useState(() =>
    readTerminalMessageDraftTarget(messageKey),
  );
  const [message, setMessage] = useState(() => readTerminalMessageDraft(messageKey));
  const [messageBusy, setMessageBusy] = useState(false);
  const messageEditVersion = useRef(0);
  const [pasteSession] = useState(createTerminalPasteSession);
  const isAgentTerminal = terminalId === AGENT_TERMINAL_ID;
  const canReturnToFox = useAtomValue(
    terminalEnvironment.returnThread.permissionAtom(isAgentTerminal ? environmentId : null),
  );
  const [returningToFox, setReturningToFox] = useState(false);
  const exitNavigation = useTerminalExitNavigation({
    environmentId,
    threadId,
    readFallbackTerminalId: () =>
      isAgentTerminal
        ? null
        : previousLiveTerminalId({
            sessions: readLiveTerminalSessions(environmentId, threadId, m),
            exitedTerminalId: terminalId,
          }),
    onSwitchTerminal: props.inspector?.onSelectTerminalId,
    onClose: props.inspector?.onClose,
  });
  const [terminalSessionDriver] = useState(() =>
    terminalEnvironment.createSession({
      target: { environmentId, threadId, terminalId },
      gridSize: initialAttachGridSize,
      initialInput: pendingLaunch?.initialInput,
      canOperate: () => readEnvironmentScope(environmentId, AuthTerminalOperateScope),
      onExit: () => {
        if (!isAgentTerminal && !readTerminalMessageDraft(messageKey)) exitNavigation.exited();
      },
      onLiveChange: (live) => {
        if (live) exitNavigation.restarted();
        pasteSession.reset(live);
      },
    }),
  );
  useLayoutEffect(() => {
    setTerminalColors({
      foreground: terminalTheme.foreground,
      background: terminalTheme.background,
    });
    terminalSessionDriver.reportColors();
  }, [terminalSessionDriver, terminalTheme.background, terminalTheme.foreground]);
  const launchLocation = useInitialTerminalLaunchLocation({
    targetKey: terminalKey,
    pendingLaunch,
    isAuthenticated: access.isAuthenticated,
    canRead,
    canOperate,
    hasLoadedSessions: knownSessions !== null,
    location:
      workspaceRoot !== null
        ? {
            terminalLocation: activeKnownSession?.state.summary ?? null,
            activeSessionLocation: activeKnownSession?.state.summary ?? null,
            workspaceRoot,
            threadShellWorktreePath,
            threadDetailWorktreePath,
          }
        : null,
  });
  const terminalAttachInput = useMemo(
    () =>
      launchLocation !== null && isEnvironmentReady
        ? {
            threadId,
            terminalId,
            cwd: launchLocation.cwd,
            worktreePath: launchLocation.worktreePath,
            cols: initialAttachGridSize.cols,
            rows: initialAttachGridSize.rows,
            ...(pendingLaunch?.env ? { env: pendingLaunch.env } : {}),
            ...(pendingLaunch ? { stopOnSettle: pendingLaunch.stopOnSettle ?? false } : {}),
            ...(pendingLaunch ? { restartIfNotRunning: true } : {}),
          }
        : null,
    [
      initialAttachGridSize,
      isEnvironmentReady,
      launchLocation,
      pendingLaunch,
      threadId,
      terminalId,
    ],
  );
  const observing = !canOperate && canRead && hasTerminalTarget;
  const terminal = useAttachedTerminalSession({
    environmentId,
    terminal: canOperate ? terminalAttachInput : observing ? { threadId, terminalId } : null,
  });
  useAtomMount(
    terminalSessionDriver.driver(
      canOperate
        ? terminalAttachInput === null
          ? null
          : { kind: "attached", input: terminalAttachInput }
        : observing
          ? { kind: "observing" }
          : null,
    ),
  );
  const changeMessage = (text: string) => {
    messageEditVersion.current += 1;
    saveTerminalMessageDraft(
      appAtomRegistry,
      terminalEnvironment.metadata({ environmentId: environmentId, input: null }),
      threadId,
      terminalId,
      messageKey,
      text,
      messageTarget ?? terminalMessageTarget(terminal),
    );
    setMessage(text);
  };
  const openMessage = () => {
    setMessageTarget(readTerminalMessageDraftTarget(messageKey) ?? terminalMessageTarget(terminal));
    setMessageOpen(true);
  };
  const canSendMessage =
    isEnvironmentReady &&
    terminal.status === "running" &&
    terminal.supportsSubmit &&
    terminalMessageMatchesTarget(terminal, messageTarget);
  const isRunning = terminal.status === "running" || terminal.status === "starting";
  const cwd = terminal.summary?.cwd ?? workspaceRoot;
  const hostOs = presentation?.serverConfig?.environment.platform.os ?? null;
  const hostPlatform =
    hostPlatformFromOs(hostOs) ?? inferHostPlatform(presentation?.entry.target.label ?? null);
  const terminalLabel = resolveTerminalSessionLabel(terminalId, terminal.summary, m);

  const toolbarActions = useMemo<ReadonlyArray<ToolbarAction>>(() => {
    const modifiers: ReadonlyArray<ToolbarAction> =
      hostPlatform === "mac"
        ? [
            { kind: "modifier", key: "cmd", label: "CMD", modifier: "meta" },
            { kind: "modifier", key: "ctrl", label: "CTRL", modifier: "ctrl" },
          ]
        : [
            { kind: "modifier", key: "ctrl", label: "CTRL", modifier: "ctrl" },
            { kind: "modifier", key: "alt", label: "ALT", modifier: "meta" },
          ];
    return [
      { kind: "send", key: "up", label: "↑", data: "\u001b[A" },
      { kind: "send", key: "down", label: "↓", data: "\u001b[B" },
      { kind: "send", key: "left", label: "←", data: "\u001b[D" },
      { kind: "send", key: "right", label: "→", data: "\u001b[C" },
      { kind: "send", key: "esc", label: "esc", data: "\u001b" },
      ...modifiers,
      { kind: "send", key: "tab", label: "tab", data: "\t" },
      { kind: "clear", key: "clear", label: "CLEAR" },
      { kind: "send", key: "tilde", label: "~", data: "~" },
      { kind: "send", key: "pipe", label: "|", data: "|" },
      { kind: "send", key: "slash", label: "/", data: "/" },
      { kind: "send", key: "dash", label: "-", data: "-" },
    ];
  }, [hostPlatform]);
  const accessory: ReadonlyArray<TerminalAccessoryItem> = canOperate
    ? [
        ...toolbarActions.map((action) => ({
          key: action.key,
          label: action.label,
          active: action.kind === "modifier" && pendingModifier === action.modifier,
        })),
        {
          key: "paste",
          systemImage: "doc.on.clipboard",
          accessibilityLabel: m(msg({ context: "verb" })`Paste`),
          trailing: true,
        },
        {
          key: "dismiss",
          systemImage: "keyboard.chevron.compact.down",
          accessibilityLabel: m(msg("Dismiss keyboard")),
          trailing: true,
        },
      ]
    : [];

  const menuSessions = buildTerminalMenuSessions(
    {
      knownSessions: knownSessions ?? [],
      workspaceRoot,
      currentSession: {
        terminalId,
        cwd: cwd ?? null,
        status: terminal.status,
        hasRunningSubprocess: terminal.hasRunningSubprocess,
        displayLabel: terminalLabel,
        updatedAt: terminal.updatedAt,
      },
    },
    m,
  );

  const writeInput = async (
    data: string,
    plainWrite?: TerminalWriteInput["plainWrite"],
    reply = false,
  ): Promise<boolean> => {
    if (!isRunning || !readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return false;
    const result = await runAtomCommand(appAtomRegistry, terminalEnvironment.write, {
      environmentId,
      input: {
        threadId,
        terminalId,
        data,
        ...(plainWrite ? { plainWrite } : {}),
        ...(reply ? { reply } : {}),
      },
    });
    return result._tag === "Success";
  };

  const sendMessage = async (send: boolean) => {
    if (
      messageBusy ||
      !message.trim() ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    )
      return;
    const input = terminalMessageWrite(
      { threadId, terminalId },
      terminal,
      encodeTerminalPaste(message),
      send,
    );
    if (!input) {
      alert(m(msg("The terminal message is too long.")), "");
      return;
    }
    const version = messageEditVersion.current;
    setMessageBusy(true);
    try {
      if (
        /[\r\n]/.test(message) &&
        !(await confirm({
          title: m(msg("Paste this text into the terminal?")),
          message: m(
            msg(
              "It has line breaks or control characters, and the program may run each line as you paste.",
            ),
          ),
          confirmText: m(msg("Paste")),
        }))
      )
        return;
      const result = await runAtomCommand(appAtomRegistry, terminalEnvironment.write, {
        environmentId,
        input,
      });
      if (result._tag === "Success" && messageEditVersion.current === version) {
        if (send) changeMessage("");
        setMessageOpen(false);
      }
    } finally {
      setMessageBusy(false);
    }
  };
  const pasteText = (readText: () => Promise<string>) =>
    pasteSession.paste({
      readText,
      write: writeInput,
      onReadError: (cause) => {
        console.error(
          `Failed to read the clipboard for a paste into terminal ${terminalId}.`,
          cause,
        );
      },
    });
  const readClipboard = async () => (await t3Platform().pastedText()) ?? "";

  const writeModifiedInput = (data: string) => {
    if (pendingModifier === null) {
      void pasteSession.write(data, writeInput);
      return;
    }
    setPendingModifier(null);
    const resolved = resolveModifiedTerminalInput({
      data,
      modifier: pendingModifier,
      hostPlatform,
    });
    if (resolved.kind === "paste") {
      void pasteText(readClipboard);
      return;
    }
    void pasteSession.write(resolved.data, writeInput);
  };

  const handleResize = (size: { readonly cols: number; readonly rows: number }) => {
    cacheTerminalGridSize({ environmentId, threadId, terminalId }, size);
    terminalSessionDriver.reportGridSize(size);
  };

  const replaceTerminal = (nextTerminalId: string) => {
    if (nextTerminalId === terminalId) return;
    if (props.inspector !== undefined) {
      props.inspector.onSelectTerminalId(nextTerminalId);
      return;
    }
    navigation.replace("ThreadTerminal", { environmentId, threadId, terminalId: nextTerminalId });
  };

  const openNewTerminal = () => {
    if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    replaceTerminal(
      nextOpenTerminalId({
        listedTerminalIds: menuSessions.map((session) => session.terminalId),
        activeRouteTerminalId: terminalId,
        ...(knownSessions === null || !readEnvironmentScope(environmentId, AuthTerminalReadScope)
          ? { uniqueSuffix: randomUUID() }
          : {}),
      }),
    );
  };

  const returnToFox = async () => {
    if (
      returningToFox ||
      !isAgentTerminal ||
      !appAtomRegistry.get(terminalEnvironment.returnThread.permissionAtom(environmentId))
    )
      return;

    setReturningToFox(true);
    try {
      const result = await runAtomCommand(
        appAtomRegistry,
        terminalEnvironment.returnThread,
        {
          environmentId,
          input: { threadId },
        },
        { reportFailure: false },
      );
      if (result._tag === "Success") exitNavigation.exited();
      else if (result._tag === "Failure") {
        alert(
          m(msg("Could not return to Fox")),
          errorDisplayMessage(squashAtomCommandFailure(result), m) ?? "",
        );
      }
    } finally {
      setReturningToFox(false);
    }
  };

  const closeTerminal = async () => {
    if (isAgentTerminal) return;
    const confirmed = await confirm({
      title: m(msg`Close terminal "${{ label: terminalLabel }}"?`),
      message: m(msg("This stops the running process and clears its history.")),
      confirmText: m(msg("Confirm")),
      destructive: true,
    });
    if (!confirmed || !readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    const result = await runAtomCommand(appAtomRegistry, terminalEnvironment.close, {
      environmentId,
      input: { threadId, terminalId, deleteHistory: true },
    });
    if (result._tag === "Success") {
      clearTerminalMessageDraft(messageKey);
      exitNavigation.exited();
    } else alert(m(msg("Couldn't close terminal")), m(msg("Check the connection and try again.")));
  };

  const setFontSize = (direction: -1 | 1) =>
    void savePreferences({
      terminalFontSize: normalizeTerminalFontSize(fontSize + direction * TERMINAL_FONT_SIZE_STEP),
    });

  const handleAccessoryAction = (key: string) => {
    if (key === "dismiss") {
      surface.current?.dismissKeyboard();
      return;
    }
    // Input from the bar bypasses the native field, so a syllable it holds must not be recomposed.
    surface.current?.resetInput();
    if (key === "paste") {
      setPendingModifier(null);
      void pasteText(readClipboard);
      return;
    }
    const action = toolbarActions.find((candidate) => candidate.key === key);
    if (action === undefined) return;
    if (action.kind === "modifier") {
      setPendingModifier((current) => (current === action.modifier ? null : action.modifier));
      return;
    }
    if (action.kind === "clear") {
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
      setPendingModifier(null);
      void runAtomCommand(appAtomRegistry, terminalEnvironment.clear, {
        environmentId,
        input: { threadId, terminalId },
      });
      return;
    }
    writeModifiedInput(action.data);
  };

  const showsSurface =
    isEnvironmentReady &&
    access.checked &&
    (canRead || canOperate) &&
    !(canOperate && launchLocation === null) &&
    (canOperate || hasTerminalTarget) &&
    !(terminal.error !== null && (!canOperate || terminal.status === "error"));

  const menuItems: ReadonlyArray<MenuItem> = isEnvironmentReady
    ? [
        ...(mobileTerminalPrimaryAction(terminalId, canReturnToFox) === "return"
          ? [
              {
                id: "terminal-return",
                title: m(msg("Continue in Fox view")),
                icon: "bubble.left",
                disabled: returningToFox,
                onPress: () => void returnToFox(),
              },
            ]
          : []),
        {
          id: "write-message",
          title: m(msg("Write message")),
          icon: "bubble.left",
          disabled: !canOperate,
          onPress: openMessage,
        },
        ...(showsSurface
          ? [
              {
                id: "terminal-attach-output",
                title: m(msg("Attach visible output")),
                icon: "text.badge.plus",
                onPress: () => setCaptureRequest((current) => current + 1),
              },
            ]
          : []),
        {
          id: "terminal-font-decrease",
          title: m(
            msg`A- ${{ size: fontSizeFormat.format(Math.max(MIN_TERMINAL_FONT_SIZE, fontSize - TERMINAL_FONT_SIZE_STEP)) }} pt`,
          ),
          icon: "textformat.size.smaller",
          disabled: fontSize <= MIN_TERMINAL_FONT_SIZE,
          onPress: () => setFontSize(-1),
        },
        {
          id: "terminal-font-increase",
          title: m(
            msg`A+ ${{ size: fontSizeFormat.format(Math.min(MAX_TERMINAL_FONT_SIZE, fontSize + TERMINAL_FONT_SIZE_STEP)) }} pt`,
          ),
          icon: "textformat.size.larger",
          disabled: fontSize >= MAX_TERMINAL_FONT_SIZE,
          onPress: () => setFontSize(1),
        },
        ...menuSessions.map((session) => ({
          id: `terminal-session:${session.terminalId}`,
          title: session.displayLabel,
          icon: "terminal",
          subtitle: [
            getTerminalStatusLabel(
              { status: session.status, hasRunningSubprocess: session.hasRunningSubprocess },
              m,
            ),
            basename(session.cwd),
          ]
            .filter(Boolean)
            .join(" · "),
          selected: session.terminalId === terminalId,
          onPress: () => replaceTerminal(session.terminalId),
        })),
        {
          id: "terminal-new",
          title: m(msg("Open new terminal")),
          icon: "plus",
          subtitle: basename(workspaceRoot)
            ? m(msg`Start another shell in ${{ folder: basename(workspaceRoot) }}`)
            : m(msg("Start another shell in this workspace")),
          disabled: !canOperate,
          onPress: openNewTerminal,
        },
        ...(!isAgentTerminal
          ? [
              {
                id: "terminal-close",
                title: m(msg("Close terminal")),
                icon: "trash",
                destructive: true,
                disabled: !canOperate,
                onPress: () => void closeTerminal(),
              },
            ]
          : []),
      ]
    : [];

  const content = (() => {
    if (workspaceRoot === null) {
      return (
        <TerminalMessage
          title={m(msg("Terminal unavailable"))}
          detail={m(
            msg(
              "This chat does not have a workspace root yet, so there is nowhere to open a shell.",
            ),
          )}
        />
      );
    }
    if (!isEnvironmentReady) {
      return presentation === null ? (
        <TerminalSpinner />
      ) : (
        <EnvironmentConnectionNotice
          environmentLabel={environmentLabel}
          connection={presentation.connection}
          resource="terminal"
          onRetry={() => {
            const enabled = appAtomRegistry
              .get(environmentCatalog.catalogValueAtom)
              .entries.get(environmentId)?.enabled;
            // A retry does nothing while the environment is switched off.
            void (enabled === false
              ? runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, {
                  environmentId,
                  enabled: true,
                })
              : runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId));
          }}
        />
      );
    }
    if (!access.checked) {
      return (
        <TerminalMessage
          title={m(msg("Checking terminal access"))}
          detail={m(msg("Waiting for this connection's permissions."))}
        />
      );
    }
    if (!canRead && !canOperate) {
      return (
        <TerminalMessage
          title={
            access.failed
              ? m(msg("Could not check terminal access"))
              : m(msg("Terminal access unavailable"))
          }
          detail={m(msg("This connection does not have permission to view terminals."))}
        />
      );
    }
    if (canOperate && launchLocation === null) {
      return sessionsError !== null ? (
        <TerminalMessage title={m(msg("Could not load terminals"))} detail={sessionsError} />
      ) : (
        <TerminalMessage
          title={m(msg("Loading terminals"))}
          detail={m(msg("Reading existing terminal sessions."))}
        />
      );
    }
    if (!canOperate && !hasTerminalTarget) {
      return sessionsPending ? (
        <TerminalMessage
          title={m(msg("Loading terminals"))}
          detail={m(msg("Reading existing terminal sessions."))}
        />
      ) : sessionsError !== null ? (
        <TerminalMessage title={m(msg("Could not load terminals"))} detail={sessionsError} />
      ) : (
        <TerminalMessage
          title={m(msg("No terminal sessions"))}
          detail={m(msg("Existing terminals will appear here when another client opens one."))}
        />
      );
    }
    if (terminal.error !== null && (!canOperate || terminal.status === "error")) {
      const { summary } = terminal;
      const canRetry =
        canOperate &&
        summary?.status === "error" &&
        summary.programName === undefined &&
        readNativeTerminalId(terminalId) === null;
      return (
        <TerminalMessage
          title={m(msg("Terminal unavailable"))}
          detail={terminal.error}
          onRetry={
            canRetry && terminalAttachInput
              ? () => {
                  const { cwd, worktreePath, cols, rows } = terminalAttachInput;
                  void runAtomCommand(appAtomRegistry, terminalEnvironment.open, {
                    environmentId,
                    input: { threadId, terminalId, cwd, worktreePath, cols, rows },
                  });
                }
              : undefined
          }
        />
      );
    }
    return (
      <TerminalSurface
        handle={surface}
        terminalKey={terminalKey}
        output={terminal.version === 0 ? null : terminal.output}
        grid={terminal.grid}
        fontSize={fontSize}
        fontFamily={typography.nativeMonoFont}
        theme={terminalTheme}
        appearance={appearance}
        readOnly={!canOperate}
        autoFocus={canOperate && !messageOpen}
        focusRequest={isRunning && canOperate ? keyboardFocusRequest : 0}
        captureRequest={captureRequest}
        accessory={accessory}
        onInput={(data, reply) => {
          if (!isRunning || !canOperate || data.length === 0) return;
          if (reply) {
            void writeInput(data, undefined, true);
            return;
          }
          writeModifiedInput(data);
        }}
        onPaste={(text) => {
          if (!isRunning || !canOperate) return;
          surface.current?.resetInput();
          setPendingModifier(null);
          void pasteText(async () => text);
        }}
        onResize={handleResize}
        onCapture={(text) => {
          if (!text.trim()) {
            alert(m(msg("No terminal output")), m(msg("There is no visible output to attach.")));
            return;
          }
          surface.current?.dismissKeyboard();
          navigation.push("ThreadTerminalOutput", {
            environmentId,
            threadId,
            terminalId,
            terminalLabel,
            text,
          });
        }}
        onAccessoryAction={handleAccessoryAction}
      />
    );
  })();

  return (
    <View
      layout={{ flex: 1 }}
      style={{ background: showsSurface ? terminalTheme.background : theme.screen }}
    >
      <NavigationBar
        title={{
          text: m(msg({ context: "screen title" })`Terminal`),
          subtitle: isEnvironmentReady
            ? `${getTerminalStatusLabel(
                { status: terminal.status, hasRunningSubprocess: terminal.hasRunningSubprocess },
                m,
              )} · ${project?.title ?? terminalLabel}`
            : (project?.title ?? ""),
        }}
        {...((showsSurface && canOperate) || props.inspector !== undefined
          ? {
              actions: {
                items: [
                  ...(showsSurface && canOperate
                    ? [{ id: "keyboard", title: m(msg("Show keyboard")), systemImage: "keyboard" }]
                    : []),
                  ...(props.inspector !== undefined
                    ? [
                        {
                          id: "maximize",
                          title: m(msg("Expand")),
                          systemImage: "arrow.up.left.and.arrow.down.right",
                        },
                      ]
                    : []),
                ],
                onSelect: (id) => {
                  if (id === "maximize") props.inspector?.onMaximize(terminalId);
                  else setKeyboardFocusRequest((current) => current + 1);
                },
              },
            }
          : {})}
        {...(menuItems.length === 0
          ? {}
          : { menu: { title: m(msg("Terminal options")), items: menuItems } })}
      />
      {interruptedCommand !== undefined && canOperate && showsSurface ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingLeft: 12,
            paddingRight: 8,
          }}
          style={{ background: theme.screen }}
        >
          <Text layout={{ flex: 1 }} fontSize={14} color={theme.muted} numberOfLines={1}>
            {m(msg`${{ command: interruptedCommand }} was running`)}
          </Text>
          <Button compact label={m(msg("Run again"))} onPress={() => answerInterrupted("run")} />
          <Button compact label={m(msg("Dismiss"))} onPress={() => answerInterrupted("dismiss")} />
        </View>
      ) : null}
      {showsSurface && (terminal.sharing?.lastInputDevice || terminal.sharing?.followingSize) ? (
        <View layout={{ paddingHorizontal: 8, paddingVertical: 4 }}>
          {terminal.sharing.lastInputDevice ? (
            <Text fontSize={12} color={theme.muted} numberOfLines={1}>
              {m(msg`Last input from ${{ device: terminal.sharing.lastInputDevice }}`)}
            </Text>
          ) : null}
          {terminal.sharing.followingSize ? (
            <Text fontSize={12} color={theme.muted} numberOfLines={1}>
              {m(msg("Following another device’s size"))}
            </Text>
          ) : null}
        </View>
      ) : null}
      {content}
      {messageOpen ? (
        <View layout={{ padding: 8, gap: 8 }} style={{ background: theme.screen }}>
          <TextInput
            ref={focusMessageInput}
            multiline
            defaultValue={message}
            placeholder={m(msg("Terminal message"))}
            onTextChanged={(change) => changeMessage(change.text)}
            layout={{ height: 86 }}
          />
          <View
            layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 4 }}
          >
            {!canSendMessage && message ? (
              <Button compact label={m(msg("Copy"))} onPress={() => copyText(message)} />
            ) : null}
            <Button compact label={m(msg("Close"))} onPress={() => setMessageOpen(false)} />
            <Button
              compact
              label={m(msg("Insert without sending"))}
              disabled={!canSendMessage || !message.trim() || messageBusy}
              onPress={() => void sendMessage(false)}
            />
            <Button
              compact
              tone="primary"
              label={m(msg("Send"))}
              disabled={!canSendMessage || !message.trim() || messageBusy}
              onPress={() => void sendMessage(true)}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function focusMessageInput(input: import("nitro-ui-renderer").TextInputRef | null) {
  input?.focus();
}

function TerminalSpinner() {
  const insets = useSafeArea("left", "right");
  return (
    <View
      layout={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <ActivityIndicator />
    </View>
  );
}

function TerminalMessage(props: {
  readonly title: string;
  readonly detail: string;
  readonly onRetry?: (() => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea("left", "right");
  return (
    <View
      layout={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingTop: 24,
        paddingBottom: 24,
        paddingLeft: insets.left + 24,
        paddingRight: insets.right + 24,
      }}
    >
      <Text fontSize={16} fontWeight="semibold" color={theme.foreground} textAlign="center">
        {props.title}
      </Text>
      <Text fontSize={14} color={theme.muted} textAlign="center" numberOfLines={0}>
        {props.detail}
      </Text>
      {props.onRetry ? (
        <Button compact label={m(msg("Try again"))} onPress={props.onRetry} />
      ) : null}
    </View>
  );
}
