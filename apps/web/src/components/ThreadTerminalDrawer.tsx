import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { seeFocusedTerminalFailure, useAttentionItem } from "../state/attention";
import { attentionReasonLabel } from "../state/attention.logic";
import { CircleAlertIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { useWorkspaceRightPanel } from "./chat/ChatRightPanelContext";
import { readableTerminalPalette, themeRgbToHexColor } from "@t3tools/shared/themeColors";
import { STOCK_TERMINAL_PALETTES } from "@t3tools/shared/themeCollection";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { contextMenuSourceOf } from "../contextMenuSource";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { mSource, msg, T, useGT, useMessages, type M } from "gt-react";
import {
  isAtomCommandInterrupted,
  executeAtomQuery,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
  terminalMessageWrite,
  terminalMessageTarget,
  terminalMessageMatchesTarget,
  readTerminalMessageDraftTarget,
  clearTerminalMessageDraft,
  readTerminalMessageDraft,
  saveTerminalMessageDraft,
  type TerminalOutputCursor,
  type TerminalOutputUpdate,
  type TerminalSessionState,
} from "@t3tools/client-runtime/state/terminal";
import { Maximize2, Plus, Square, SquareSplitHorizontal, Trash2, X } from "lucide-react";
import {
  AuthPreviewOperateScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_TERMINAL_HISTORY_LINES,
  terminalBufferBytes,
  TERMINAL_WRITE_MAX_LENGTH,
  TerminalProcessChangedError,
  type TerminalProgramStatus,
  type TerminalWriteInput,
  AGENT_TERMINAL_ID,
  readNativeTerminalId,
} from "@t3tools/contracts/terminal";
import { getTerminalLabel } from "@t3tools/shared/terminalLabelsCopy";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Button } from "~/components/ui/button";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { readTextFromClipboard, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { type TerminalContextSelection } from "~/lib/terminalContext";
import {
  GhosttyTerminalSurface,
  isRiskyPaste,
  readClipboardImages,
  type GhosttyTerminalSurfaceOptions,
  type TerminalFindMatch,
} from "@t3tools/terminal-ghostty/surface";
import { webGhosttyHost } from "~/terminal/ghostty/host";
import { formatThreadFindCount } from "./chat/threadFind";
import { FindBar } from "./FindBar";
import { type GhosttyColor, type GhosttyTheme } from "@t3tools/terminal-ghostty/core";
import { useOpenInPreferredEditor } from "../editorPreferences";
import { isTerminalUrl, resolveTerminalLinkTarget } from "@t3tools/terminal-ghostty/links";
import {
  isDiffToggleShortcut,
  isTerminalClearHistoryShortcut,
  isTerminalClearShortcut,
  isTerminalFindShortcut,
  resolveShortcutCommand,
  isTerminalNewShortcut,
  isTerminalCycleShortcut,
  terminalCommandJump,
  isTerminalSplitShortcut,
  isTerminalSplitVerticalShortcut,
  isTerminalToggleShortcut,
  isThreadNavigationShortcut,
  terminalDeleteShortcutData,
  terminalNavigationShortcutData,
} from "../keybindings";
import { DEFAULT_THREAD_TERMINAL_HEIGHT, type ThreadTerminalGroup } from "../types";
import { MAX_PANES_PER_TAB, movePane, swapPanes, type PaneDirection } from "../panes/paneTree";
import { PaneSplit } from "../panes/PaneSplit";
import type { PaneLayout } from "../panes/paneTree";
import { normalizeTerminalGroups } from "../terminalUiStateStore";
import { terminalPaneLayout } from "./terminal/terminalPanes";
import { InterruptedCommandOffer } from "./terminal/InterruptedCommandOffer";
import {
  endTerminalRename,
  startTerminalRename,
  terminalRenameKey,
  useTerminalRenameStore,
} from "./terminal/terminalRenameStore";
import { readLocalApi } from "~/localApi";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { confirmTerminalClose } from "~/lib/terminalCloseConfirm";
import { useClientSettings } from "../hooks/useSettings";
import { useRenderedAppearance } from "../hooks/useTheme";
import { useCodePalette } from "../lib/codeThemes";
import { getFileMetadataQueryAtom } from "../hooks/useFileMetadata";
import { FileMetadataThreadContext } from "../hooks/FileMetadataThreadProvider";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { attachedTerminalSessionAtom, canCloseStopProgram } from "../state/terminalSessions";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { previewEnvironment } from "../state/preview";
import { readEnvironmentScope } from "../state/session";
import { useEnvironmentConnectedWithConfig } from "../state/environments";
import { TerminalMessageBox } from "./terminal/TerminalMessageBox";
import { terminalEnvironment } from "../state/terminal";
import { useEnvironmentScope } from "../state/session";
import {
  makeWorkspaceFileDropHandlers,
  type WorkspaceFileDropEntry,
} from "./chat/workspaceFileDrop";
import { confirmTerminalPaste } from "./terminal/confirmTerminalPaste";
import { quoteDroppedPaths, resolveTerminalFile } from "./terminal/terminalFileDrop";
import { TabNameInput } from "./TabNameInput";
import { TerminalProgramIcon } from "./terminal/TerminalProgramIcon";
import { openTerminalLinkInPreview } from "./preview/openTerminalLinkInPreview";
import { useOpenInSystemBrowser } from "../browser/useOpenInSystemBrowser";
import { isLegacyPlainWriteAbort, terminalInputWriter } from "./terminal/terminalInputWriter";
import { useAtomCommand } from "../state/use-atom-command";
import { preventTerminalCloseShortcut } from "../lib/terminalCloseShortcut";
import { observeResize } from "../lib/observeResize";
import { threadShortcutContext } from "./Sidebar.logic";
import {
  consumePendingTerminalFocus,
  focusTerminal,
  focusTerminalViewport,
  registerTerminalFocusTarget,
} from "../lib/terminalFocus";
import { TERMINAL_PALETTE_VARIABLE } from "../themePalette";
import {
  resolveTerminalFontPreference,
  resolveTerminalFontSizePreference,
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
} from "../appearanceFonts";
import { isPressMove } from "~/lib/pressPointer";

const MIN_DRAWER_HEIGHT = 180;
const MAX_DRAWER_HEIGHT_RATIO = 0.75;

interface DrawerLayout {
  viewportHeight: number;
  chatColumnHeight?: number;
  headerHeight?: number;
  composerHeight?: number;
}

function resolveTerminalDrawerMaxHeight(input: DrawerLayout): number {
  const windowCap = Math.max(
    MIN_DRAWER_HEIGHT,
    Math.floor(input.viewportHeight * MAX_DRAWER_HEIGHT_RATIO),
  );
  if (input.chatColumnHeight === undefined) return windowCap;
  // The composer overlays the timeline, so flex layout cannot reserve its
  // height; without this cap a tall drawer pushes it into the header.
  return Math.min(
    windowCap,
    Math.max(0, input.chatColumnHeight - (input.headerHeight ?? 0) - (input.composerHeight ?? 0)),
  );
}

const DRAG_HEIGHT_PROPERTY = "--terminal-drawer-drag-height";

function clampDrawerHeight(height: number, maxHeight: number): number {
  const safeHeight = Number.isFinite(height) ? height : DEFAULT_THREAD_TERMINAL_HEIGHT;
  return Math.min(Math.max(Math.round(safeHeight), MIN_DRAWER_HEIGHT), maxHeight);
}

function chatColumnOf(drawer: HTMLElement | null): HTMLElement | null {
  return drawer?.closest<HTMLElement>("[data-chat-column]") ?? null;
}

function readDrawerLayout(column: HTMLElement | null): Omit<DrawerLayout, "composerHeight"> {
  // The drawer's own window: a thread pop-out has its own height.
  const view = column?.ownerDocument.defaultView ?? (typeof window === "undefined" ? null : window);
  const viewportHeight = view?.innerHeight ?? 0;
  if (!column) return { viewportHeight };
  return {
    viewportHeight,
    chatColumnHeight: column.clientHeight,
    headerHeight: column.querySelector<HTMLElement>("[data-chat-header]")?.offsetHeight ?? 0,
  };
}

function writeSystemMessage(
  terminal: Pick<GhosttyTerminalSurface, "write">,
  message: string,
): void {
  terminal.write(`\r\n[terminal] ${message}\r\n`);
}

export function writeTerminalOutputUpdate(
  terminal: Pick<GhosttyTerminalSurface, "resetAndWrite" | "write">,
  update: TerminalOutputUpdate,
): void {
  if (update.type === "reset") {
    terminal.resetAndWrite(update.data);
  } else if (update.type === "append") {
    terminal.write(update.data);
  }
}

// Full-screen apps such as vim read their own modified arrows; shell motions would break them.
export function terminalPromptNavigationData(
  terminal: Pick<GhosttyTerminalSurface, "isAlternateScreen">,
  event: KeyboardEvent,
  platform?: string,
): string | null {
  return terminal.isAlternateScreen() ? null : terminalNavigationShortcutData(event, platform);
}

// Avoid formatting unbounded scrollback selections on every output update.
const MAX_COMPARED_SELECTION_CELLS = 3_000;

export function synchronizeTerminalOutput(
  terminal: Pick<
    GhosttyTerminalSurface,
    "resetAndWrite" | "write" | "getSelection" | "getSelectionCellCount" | "clearSelection"
  >,
  session: Pick<TerminalSessionState, "output" | "version">,
  cursor: TerminalOutputCursor,
): TerminalOutputCursor {
  if (session.version === 0) return cursor;
  const update = readTerminalOutputUpdate(session.output, cursor);
  if (update.type === "none") return update.cursor;
  const cells = terminal.getSelectionCellCount();
  const compared = cells <= MAX_COMPARED_SELECTION_CELLS;
  const selection = cells > 0 && compared ? terminal.getSelection() : "";
  writeTerminalOutputUpdate(terminal, update);
  if (!compared || (cells > 0 && terminal.getSelection() !== selection)) {
    terminal.clearSelection({ source: "output" });
  }
  return update.cursor;
}

/** Writes what changed between two session notifications: new output, then the error, again after a reset. */
export function synchronizeTerminalSession(
  terminal: Parameters<typeof synchronizeTerminalOutput>[0],
  previous: Pick<TerminalSessionState, "output" | "version" | "error">,
  session: Pick<TerminalSessionState, "output" | "version" | "error">,
  cursor: TerminalOutputCursor,
  resolve: M = mSource,
): TerminalOutputCursor {
  const nextCursor =
    session.version === previous.version && session.output === previous.output
      ? cursor
      : synchronizeTerminalOutput(terminal, session, cursor);
  // An attach failure can change only the error, keeping the last buffer.
  if (
    session.error !== null &&
    (session.error !== previous.error ||
      nextCursor.generation !== cursor.generation ||
      nextCursor.resetVersion !== cursor.resetVersion)
  ) {
    writeSystemMessage(terminal, resolve(session.error));
  }
  return nextCursor;
}

function parseTerminalColor(value: string, fallback: GhosttyColor): GhosttyColor {
  if (typeof document === "undefined") return fallback;

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return fallback;

  context.clearRect(0, 0, 1, 1);
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  if (alpha === 0) return fallback;

  return {
    r: red ?? fallback.r,
    g: green ?? fallback.g,
    b: blue ?? fallback.b,
  };
}

function hexToGhosttyColor(hex: string): GhosttyColor {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

// Read visibility when WASM finishes loading, not when setup starts.
function withLiveVisibility(
  visibleRef: { readonly current: boolean },
  options: Omit<GhosttyTerminalSurfaceOptions, "visible">,
): GhosttyTerminalSurfaceOptions {
  return {
    ...options,
    get visible() {
      return visibleRef.current;
    },
  };
}

function runtimeEnvSignature(runtimeEnv: Record<string, string> | undefined): string {
  if (!runtimeEnv) return "";
  return JSON.stringify(
    Object.entries(runtimeEnv)
      .filter(([key, value]) => key.length > 0 && typeof value === "string")
      .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey)),
  );
}

function normalizeComputedColor(value: string | null | undefined, fallback: string): string {
  const normalizedValue = value?.trim().toLowerCase();
  if (
    !normalizedValue ||
    normalizedValue === "transparent" ||
    normalizedValue === "rgba(0, 0, 0, 0)" ||
    normalizedValue === "rgba(0 0 0 / 0)"
  ) {
    return fallback;
  }
  return value ?? fallback;
}

function readThemeColor(styles: CSSStyleDeclaration, variable: string, fallback: string): string {
  return normalizeComputedColor(styles.getPropertyValue(variable), fallback);
}

function terminalFontOptions(family: string, size: number): { family?: string; size: number } {
  const trimmed = family.trim();
  return trimmed.length > 0 ? { family: trimmed, size } : { size };
}

export function terminalThemeFromApp(mountElement?: HTMLElement | null): GhosttyTheme {
  const drawerSurface =
    mountElement?.closest("[data-thread-terminal-drawer]") ??
    document.querySelector("[data-thread-terminal-drawer]") ??
    document.body;
  const drawerStyles = getComputedStyle(drawerSurface);
  const themeStyles = mountElement ? getComputedStyle(mountElement) : drawerStyles;
  const colorScheme = themeStyles.colorScheme;
  const isDark =
    colorScheme === "dark"
      ? true
      : colorScheme === "light"
        ? false
        : document.documentElement.classList.contains("dark");
  const fallbackBackground = isDark ? "rgb(14, 18, 24)" : "rgb(255, 255, 255)";
  const fallbackForeground = isDark ? "rgb(237, 241, 247)" : "rgb(28, 33, 41)";
  const bodyStyles = getComputedStyle(document.body);
  const rootThemeStyles = getComputedStyle(document.documentElement);
  const background = normalizeComputedColor(
    drawerStyles.backgroundColor,
    normalizeComputedColor(bodyStyles.backgroundColor, fallbackBackground),
  );
  const foreground = normalizeComputedColor(
    drawerStyles.color,
    normalizeComputedColor(bodyStyles.color, fallbackForeground),
  );
  const terminalBackground = readThemeColor(
    themeStyles,
    "--terminal-background",
    readThemeColor(rootThemeStyles, "--terminal-background", background),
  );
  const terminalForeground = readThemeColor(
    themeStyles,
    "--terminal-foreground",
    readThemeColor(rootThemeStyles, "--terminal-foreground", foreground),
  );
  const terminalCursor = readThemeColor(
    themeStyles,
    "--terminal-cursor",
    isDark ? "rgb(180, 203, 255)" : "rgb(38, 56, 78)",
  );
  const terminalSelection = readThemeColor(
    themeStyles,
    "--terminal-selection-background",
    isDark ? "rgba(180, 203, 255, 0.25)" : "rgba(37, 63, 99, 0.2)",
  );
  const themePalette = themeStyles.getPropertyValue(TERMINAL_PALETTE_VARIABLE).trim().split(/\s+/);
  const resolvedBackground = parseTerminalColor(
    terminalBackground,
    isDark ? { r: 14, g: 18, b: 24 } : { r: 255, g: 255, b: 255 },
  );
  const backgroundHex = themeRgbToHexColor(resolvedBackground);
  const palette =
    themePalette.length === 16 ? themePalette : STOCK_TERMINAL_PALETTES[isDark ? "dark" : "light"];
  return {
    background: resolvedBackground,
    foreground: parseTerminalColor(
      terminalForeground,
      isDark ? { r: 237, g: 241, b: 247 } : { r: 28, g: 33, b: 41 },
    ),
    cursor: parseTerminalColor(
      terminalCursor,
      isDark ? { r: 180, g: 203, b: 255 } : { r: 38, g: 56, b: 78 },
    ),
    palette: readableTerminalPalette(palette, backgroundHex).map(hexToGhosttyColor),
    selectionBackground: terminalSelection,
  };
}

/** Rows of a selection that hold text, from `rowsText` (one line per row): blank rows dragged over add only newlines. */
export function terminalSelectionLineRange(
  startRow: number,
  rowsText: string,
): {
  lineStart: number;
  lineEnd: number;
} {
  const lines = rowsText.replace(/\r\n/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.length > 0);
  const last = lines.findLastIndex((line) => line.length > 0);
  return {
    lineStart: startRow + 1 + Math.max(0, first),
    lineEnd: startRow + 1 + Math.max(0, last),
  };
}

export type TerminalContextMenuAction =
  | "add-to-chat"
  | "copy"
  | "copy-command-output"
  | "send-command-to-chat"
  | "paste"
  | "write-message"
  | "select-all"
  | "clear"
  | "scroll-to-bottom";

function terminalSelectionMenuItems(
  m: M,
  options?: {
    canAddToChat?: boolean;
  },
): ContextMenuItem<"add-to-chat" | "copy">[] {
  return [
    ...(options?.canAddToChat === false
      ? []
      : ([
          { id: "add-to-chat", label: m(msg("Add to chat")) },
        ] satisfies ContextMenuItem<"add-to-chat">[])),
    { id: "copy", label: m(msg("Copy")) },
  ];
}

function terminalContextMenuItems(
  m: M,
  options: {
    hasSelection: boolean;
    canAddToChat?: boolean;
    readOnly?: boolean;
    /** The command under the pointer, if the shell reports its commands. */
    command?: { readonly hasOutput: boolean } | null;
  },
): ContextMenuItem<TerminalContextMenuAction>[] {
  const { hasSelection, canAddToChat = true } = options;
  return [
    ...terminalSelectionMenuItems(m, { canAddToChat }).map((item) => ({
      ...item,
      disabled: !hasSelection,
    })),
    ...(options.command
      ? ([
          {
            id: "copy-command-output",
            label: m(msg("Copy command output")),
            separatorBefore: true,
            disabled: !options.command.hasOutput,
          },
          ...(canAddToChat
            ? ([
                { id: "send-command-to-chat", label: m(msg("Send command to chat")) },
              ] satisfies ContextMenuItem<TerminalContextMenuAction>[])
            : []),
        ] satisfies ContextMenuItem<TerminalContextMenuAction>[])
      : []),
    {
      id: "paste",
      label: m(msg("Paste")),
      ...(options.readOnly ? { disabled: true } : {}),
      ...(options.command ? { separatorBefore: true } : {}),
    },
    {
      id: "write-message",
      label: m(msg("Write message")),
      ...(options.readOnly ? { disabled: true } : {}),
    },

    { id: "select-all", label: m(msg({ context: "select all terminal text" })`Select all`) },
    { id: "scroll-to-bottom", label: m(msg("Jump to latest")) },
    {
      id: "clear",
      label: m(msg("Clear screen and history")),
      ...(options.readOnly ? { disabled: true } : {}),
    },
  ];
}

const isTerminalProcessChanged = Schema.is(TerminalProcessChangedError);

/**
 * A writable session's attachment identity. A new one is a fresh PTY or
 * reconnect/re-attach that has not seen the surface's grid yet.
 */
function writableSessionGeneration(
  session: TerminalSessionState,
  canOperate: boolean,
): string | null {
  return canOperate && session.version > 0 && session.status === "running"
    ? `${session.output.generation}:${session.attachGeneration}`
    : null;
}

export function shouldHandleTerminalExit(
  current: TerminalSessionState["status"],
  synchronized: TerminalSessionState["status"] | null,
  alreadyHandled: boolean,
  version: number,
): boolean {
  return (
    version > 0 &&
    (current === "closed" || current === "exited") &&
    current !== synchronized &&
    !alreadyHandled
  );
}

export type CloseTerminal = (
  terminalId: string,
  threadRef?: ScopedThreadRef,
  options?: { readonly exited?: boolean },
) => void;

interface TerminalViewportProps {
  advancedTypography: boolean;
  threadRef: ScopedThreadRef;
  threadId: ThreadId;
  terminalId: string;
  terminalLabel: string;
  cwd: string;
  worktreePath?: string | null;
  runtimeEnv?: Record<string, string>;
  providerInstanceId?: ProviderInstanceId;
  onSessionExited: () => void;
  onAddTerminalContext?: (selection: TerminalContextSelection) => void;
  /** Focuses the viewport when it mounts; otherwise focus arrives through `focusTerminal`. */
  autoFocus?: boolean;
  visible: boolean;
  keybindings: ResolvedKeybindingsConfig;
}

interface TerminalLaunchLocation {
  readonly cwd: string;
  readonly worktreePath?: string | null;
  readonly runtimeEnv?: Record<string, string>;
}

export function TerminalViewport(props: TerminalViewportProps) {
  const sessionKey = JSON.stringify([
    props.threadRef.environmentId,
    props.threadId,
    props.terminalId,
    props.cwd,
    props.worktreePath ?? null,
    runtimeEnvSignature(props.runtimeEnv),
  ]);
  return <TerminalSessionViewport key={sessionKey} {...props} />;
}

const loadCommandSyntax = () => import("@t3tools/client-runtime/work-log/command-syntax");

type TerminalFileActivity =
  | { readonly name: string; readonly progress: number }
  | { readonly error: string; readonly paths?: string }
  | null;

interface TerminalWriteContext {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly threadId: ThreadId;
  readonly terminalId: string;
  readonly terminal: GhosttyTerminalSurface;
  readonly terminalRef: RefObject<GhosttyTerminalSurface | null>;
  readonly session: TerminalSessionState;
  readonly runTerminalWrite: (request: {
    environmentId: ScopedThreadRef["environmentId"];
    input: TerminalWriteInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly setFileActivity: (activity: TerminalFileActivity) => void;
  readonly m: M;
}

async function uploadTerminalFiles({
  environmentId,
  threadId,
  terminalId,
  terminal,
  terminalRef,
  session,
  runTerminalWrite,
  setFileActivity,
  m,
  entries,
  insert,
  configAtom,
  readSession,
  controller,
  uploadController,
}: TerminalWriteContext & {
  readonly entries: readonly WorkspaceFileDropEntry[];
  readonly insert: ((text: string) => boolean) | undefined;
  readonly configAtom: ReturnType<typeof serverEnvironment.configValueAtom>;
  readonly readSession: () => TerminalSessionState;
  readonly controller: AbortController;
  readonly uploadController: RefObject<AbortController | null>;
}) {
  const paths: string[] = [];
  let name = "";
  try {
    for (const entry of entries) {
      name = entry.file.name;
      setFileActivity({ name, progress: 0 });
      paths.push(
        await resolveTerminalFile({
          environmentId,
          threadId,
          entry,
          signal: controller.signal,
          onProgress: (progress) => setFileActivity({ name, progress }),
        }),
      );
      controller.signal.throwIfAborted();
    }
    const config = appAtomRegistry.get(configAtom);
    if (paths.some(isRiskyPaste)) {
      throw new Error(m(msg("The file path contains a control character.")));
    }
    const text = quoteDroppedPaths(
      paths,
      config?.environment.platform.os === "windows" ? "windows" : "posix",
    );
    const current = readSession();
    if (
      terminalRef.current !== terminal ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope) ||
      current.status !== "running" ||
      current.pid !== session.pid ||
      current.sessionGeneration !== session.sessionGeneration ||
      current.hasRunningSubprocess !== session.hasRunningSubprocess ||
      (session.summary?.foregroundPid !== undefined &&
        current.summary?.foregroundPid !== session.summary.foregroundPid)
    ) {
      setFileActivity({ error: m(msg("The terminal program ended or restarted.")), paths: text });
      return;
    }
    if (insert) {
      if (!insert(text)) {
        setFileActivity({ error: m(msg("Could not insert the paths.")), paths: text });
        return;
      }
    } else {
      if (!session.supportsConditionalWrites) {
        // Local files can still be inserted on older servers, as before.
        terminal.paste(text);
      } else {
        const result = await runTerminalWrite({
          environmentId,
          input: {
            threadId,
            terminalId,
            ...terminalMessageTarget(session),
            data: terminal.encodePaste(text),
          },
        });
        if (result._tag !== "Success") {
          setFileActivity({
            error: isTerminalProcessChanged(squashAtomCommandFailure(result))
              ? m(msg("The terminal program ended or restarted."))
              : m(msg("Could not insert the paths.")),
            paths: text,
          });
          return;
        }
      }
    }
    setFileActivity(null);
  } catch (error) {
    const detail = thrownErrorMessage(error, m) ?? m(msg("Upload failed"));
    setFileActivity(
      controller.signal.aborted
        ? null
        : {
            error: m(msg`Could not attach ${{ name }}. ${{ detail }}`),
          },
    );
  } finally {
    uploadController.current = null;
  }
}

async function sendTerminalMessage({
  environmentId,
  threadId,
  terminalId,
  terminal,
  terminalRef,
  session,
  runTerminalWrite,
  setFileActivity,
  m,
  messageText,
  send,
  onSuccess,
  onFinish,
}: TerminalWriteContext & {
  readonly messageText: string;
  readonly send: boolean;
  readonly onSuccess: () => void;
  readonly onFinish: () => void;
}) {
  const view = terminal.input.ownerDocument.defaultView ?? window;
  try {
    if (
      isRiskyPaste(messageText) &&
      !terminal.acceptsPasteAsBlock() &&
      !(await confirmTerminalPaste(messageText, view, { required: true }))
    )
      return;
    if (terminalRef.current !== terminal) return;
    const data = terminal.encodePaste(messageText);
    if (data.length === 0) return;
    if (data.length > TERMINAL_WRITE_MAX_LENGTH) {
      setFileActivity({ error: m(msg("The terminal message is too long.")) });
      return;
    }
    const input = terminalMessageWrite({ threadId, terminalId }, session, data, send);
    if (!input) return;
    const result = await runTerminalWrite({ environmentId, input });
    if (result._tag === "Success") {
      onSuccess();
    } else {
      setFileActivity({ error: m(msg("Could not write the terminal message.")) });
    }
  } finally {
    onFinish();
  }
}

function TerminalSessionViewport({
  advancedTypography,
  threadRef,
  threadId,
  terminalId,
  terminalLabel,
  cwd,
  worktreePath,
  runtimeEnv,
  providerInstanceId,
  onSessionExited,
  onAddTerminalContext,
  autoFocus = false,
  visible,
  keybindings,
}: TerminalViewportProps) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const containerRef = useRef<HTMLDivElement>(null);
  const autoFocusedRef = useRef(false);
  const terminalRef = useRef<GhosttyTerminalSurface | null>(null);
  const copyModeRef = useRef(false);
  const [isFileOver, setIsFileOver] = useState(false);
  const uploadController = useRef<AbortController | null>(null);
  const [fileActivity, setFileActivity] = useState<TerminalFileActivity>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts a transfer when its pane unmounts
  useEffect(() => () => uploadController.current?.abort(), []);
  const [copyMode, setCopyMode] = useState(false);
  const startCopyMode = () => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    copyModeRef.current = true;
    setCopyMode(true);
    if (!terminal.hasSelection()) terminal.selectHistoryRows("current");
  };
  const visibleRef = useRef(visible);
  const sendPrefixRef = useRef<((data: string) => void) | null>(null);
  const clearRef = useRef<(() => void) | null>(null);
  const environmentId = threadRef.environmentId;
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const [messageOpen, setMessageOpen] = useState(false);
  const messageKey = JSON.stringify([environmentId, threadId, terminalId]);
  const [messageText, setMessageText] = useState(() => readTerminalMessageDraft(messageKey));
  const hasTerminalWriteAccess = useEffectEvent(() =>
    readEnvironmentScope(environmentId, AuthTerminalOperateScope),
  );
  const canOpenHostEditor = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canReadFilesystem = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  // The hovered candidate's readings, longest first.
  const [hoveredLink, setHoveredLink] = useState<ReadonlyArray<string> | null>(null);
  const gt = useGT();
  const [find, setFind] = useState<{
    readonly open: boolean;
    readonly focusId: number;
    readonly query: string;
    readonly matches: readonly TerminalFindMatch[];
    readonly active: number;
  }>({ open: false, focusId: 0, query: "", matches: [], active: -1 });
  const showFind = () =>
    setFind((current) => ({ ...current, open: true, focusId: current.focusId + 1 }));
  const openFind = useEffectEvent(showFind);
  const metadataThreadRef = useContext(FileMetadataThreadContext);
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const hostname = useAtomValue(configAtom, (config) => config?.hostname);
  const homeDirectory = useAtomValue(configAtom, (config) => config?.homeDirectory);
  const availableEditors = useAtomValue(configAtom, (config) => config?.availableEditors);
  const readHostname = useEffectEvent(() => hostname);
  const readHomeDirectory = useEffectEvent(() => homeDirectory);
  const linkMetadataQueries = (hoveredLink ?? []).map((text) =>
    canOpenHostEditor && canReadFilesystem
      ? getFileMetadataQueryAtom(
          environmentId,
          resolveTerminalLinkTarget(text, cwd, hostname, homeDirectory),
          cwd,
          metadataThreadRef,
        )
      : null,
  );
  const canActivateTerminalLink = useEffectEvent((text: string) => {
    if (isTerminalUrl(text)) return true;
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
    const exists = (query: (typeof linkMetadataQueries)[number] | undefined) => {
      const metadata = query ? AsyncResult.getOrElse(appAtomRegistry.get(query), () => null) : null;
      return metadata?.kind === "file" || metadata?.kind === "directory";
    };
    const index = hoveredLink?.indexOf(text) ?? -1;
    // A shorter reading stands in only once every longer one is known to be no file.
    return (
      index !== -1 &&
      linkMetadataQueries
        .slice(0, index)
        .every(
          (query) =>
            (!query || AsyncResult.isSuccess(appAtomRegistry.get(query))) && !exists(query),
        ) &&
      exists(linkMetadataQueries[index])
    );
  });
  const validateTerminalLink = useEffectEvent(async (text: string) => {
    if (isTerminalUrl(text)) return true;
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
    )
      return false;
    const query = getFileMetadataQueryAtom(
      environmentId,
      resolveTerminalLinkTarget(text, cwd, hostname, homeDirectory),
      cwd,
      metadataThreadRef,
    );
    if (!query) return false;
    const result = await executeAtomQuery(appAtomRegistry, query, { reportFailure: false });
    return (
      result._tag === "Success" &&
      (result.value?.kind === "file" || result.value?.kind === "directory")
    );
  });
  const openInPreferredEditor = useOpenInPreferredEditor(
    environmentId,
    availableEditors ?? [],
    worktreePath ?? cwd,
  );
  const openTerminalPath = useEffectEvent((target: string) => openInPreferredEditor(target));
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const runTerminalWrite = useAtomCommand(terminalEnvironment.write, {
    reportFailure: false,
  });
  // Recovery keeps the original registry-bound command after this viewport unmounts.
  const retainedTerminalWrite = useRef(runTerminalWrite);
  const runTerminalClear = useAtomCommand(terminalEnvironment.clear, "terminal clear");
  const clearServerHistory = useEffectEvent(() =>
    runTerminalClear({ environmentId, input: { threadId, terminalId } }),
  );
  const runTerminalResize = useAtomCommand(terminalEnvironment.resize, {
    reportFailure: false,
  });
  const hasHandledExitRef = useRef(false);
  const selectionActionRequestIdRef = useRef(0);
  const readKeybindings = useEffectEvent(() => keybindings);
  const readThreadShortcutContext = useEffectEvent(() => threadShortcutContext(threadRef));
  const handleSessionExited = useEffectEvent(() => {
    if (hasTerminalWriteAccess()) onSessionExited();
  });
  const handleAddTerminalContext = useEffectEvent((selection: TerminalContextSelection) => {
    onAddTerminalContext?.(selection);
  });
  const canAddSelectionToChat = useEffectEvent(() => onAddTerminalContext !== undefined);
  const readTerminalLabel = useEffectEvent(() => terminalLabel);
  const terminalFontFamily = useClientSettings((settings) =>
    resolveTerminalFontPreference({
      advanced: advancedTypography,
      code: settings.fontFamilyCode,
      terminal: settings.fontFamilyTerminal,
    }),
  );
  const terminalFontSize = useClientSettings((settings) =>
    resolveTerminalFontSizePreference({
      advanced: advancedTypography,
      code: settings.fontSizeCode,
      terminal: settings.fontSizeTerminal,
    }),
  );
  const cursorStyle = useClientSettings((settings) => settings.terminalCursorStyle);
  const cursorBlink = useClientSettings((settings) => settings.terminalCursorBlink);
  const optionAsAlt = useClientSettings((settings) => settings.terminalOptionAsAlt);
  const readOptionAsAlt = useEffectEvent(() => optionAsAlt);
  const readCursor = useEffectEvent(() => ({ style: cursorStyle, blink: cursorBlink }));
  const showsCommandMarks = useAtomValue(
    configAtom,
    (config) => config?.settings.terminalCommandMarks ?? true,
  );
  const highlightsInput = useAtomValue(
    configAtom,
    (config) => config?.settings.terminalInputHighlighting ?? true,
  );
  const commandPalette = useCodePalette(useRenderedAppearance());
  const inputHighlightRequest = useRef(0);
  const readInputHighlightOptions = useEffectEvent(
    () => [highlightsInput, commandPalette] as const,
  );
  const configureInputHighlighter = useEffectEvent(
    (terminal: GhosttyTerminalSurface, enabled: boolean, palette: typeof commandPalette) => {
      const request = ++inputHighlightRequest.current;
      if (!enabled) {
        terminal.setInputHighlighter(null);
        return;
      }
      void loadCommandSyntax().then(({ commandSyntaxRanges, commandSyntaxChecks }) => {
        if (request !== inputHighlightRequest.current) return;
        terminal.setInputHighlighter((text, missingPrograms) => {
          const checks = commandSyntaxChecks(
            text,
            missingPrograms === undefined ? {} : { missingPrograms },
            "shellscript",
          );
          const quote = checks.find(({ kind }) => kind === "quote");
          const ranges = commandSyntaxRanges(text, undefined, "shellscript");
          return ranges.map(({ start, end, role }) => ({
            start,
            end,
            color: parseTerminalColor(
              checks.some(
                (check) =>
                  check.kind === "missingProgram" && check.start < end && start < check.end,
              )
                ? palette.removed
                : palette[role],
              { r: 145, g: 145, b: 145 },
            ),
            ...(quote &&
              start <= quote.start &&
              quote.start < end && {
                underline: parseTerminalColor(palette.comment, { r: 145, g: 145, b: 145 }),
              }),
          }));
        });
      });
      return () => {
        if (request !== inputHighlightRequest.current) return;
        inputHighlightRequest.current++;
        terminal.setInputHighlighter(null);
      };
    },
  );
  // Fixed for this surface: another size would attach it again.
  const [historyLines] = useState(
    () =>
      appAtomRegistry.get(configAtom)?.settings.terminalHistoryLines ??
      DEFAULT_TERMINAL_HISTORY_LINES,
  );
  const readHistoryLines = useEffectEvent(() => historyLines);
  const readShowsCommandMarks = useEffectEvent(() => showsCommandMarks);
  const terminalFontRef = useRef({ family: terminalFontFamily, size: terminalFontSize });
  // Keyed by the launch (see TerminalViewport), so the atom is fixed for this surface.
  const terminalSessionAtom = attachedTerminalSessionAtom(environmentId, {
    threadId,
    terminalId,
    cwd,
    ...(worktreePath !== undefined ? { worktreePath } : {}),
    ...(runtimeEnv ? { env: runtimeEnv } : {}),
    ...(providerInstanceId ? { providerInstanceId } : {}),
    ...(historyLines > DEFAULT_TERMINAL_HISTORY_LINES
      ? { maxHistoryBytes: terminalBufferBytes(historyLines) }
      : {}),
  });
  // Attaching starts with the viewport, while the WASM surface is still loading;
  // the surface reads the session itself, so output chunks never re-render here.
  useAtomMount(terminalSessionAtom);
  const readTerminalSession = useEffectEvent(() => appAtomRegistry.get(terminalSessionAtom));
  const [messageTarget, setMessageTarget] = useState(() =>
    readTerminalMessageDraftTarget(messageKey),
  );
  const changeMessage = (text: string) => {
    saveTerminalMessageDraft(
      appAtomRegistry,
      terminalEnvironment.metadata({ environmentId, input: null }),
      threadId,
      terminalId,
      messageKey,
      text,
      messageTarget ?? terminalMessageTarget(appAtomRegistry.get(terminalSessionAtom)),
    );
    setMessageText(text);
  };
  const [messageBusy, setMessageBusy] = useState(false);
  const messageWriting = useRef(false);
  const openMessage = (text?: string) => {
    if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return false;
    setMessageTarget(
      readTerminalMessageDraftTarget(messageKey) ??
        terminalMessageTarget(appAtomRegistry.get(terminalSessionAtom)),
    );
    if (text !== undefined) changeMessage(text);
    setMessageOpen(true);
    return true;
  };
  const editPastedMessageFromMenu = useEffectEvent(() => openMessage());
  const editPastedMessage = useEffectEvent((text: string) => openMessage(text));
  const closeMessage = () => {
    setMessageOpen(false);
    terminalRef.current?.focus();
  };
  const messageReady = useAtomValue(
    terminalSessionAtom,
    (session) =>
      session.status === "running" &&
      session.supportsSubmit &&
      session.pid !== null &&
      terminalMessageMatchesTarget(session, messageTarget),
  );
  const interruptedCommand = useAtomValue(
    terminalSessionAtom,
    (session) => session.summary?.interruptedCommand,
  );
  const insertFiles = async (
    entries: readonly WorkspaceFileDropEntry[],
    insert?: (text: string) => boolean,
  ) => {
    const session = appAtomRegistry.get(terminalSessionAtom);
    setIsFileOver(false);
    if (
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope) ||
      session.status !== "running" ||
      session.pid === null ||
      uploadController.current
    )
      return;
    const terminal = terminalRef.current;
    if (!terminal) return;
    const controller = new AbortController();
    uploadController.current = controller;
    return uploadTerminalFiles({
      environmentId,
      threadId,
      terminalId,
      entries,
      insert,
      session,
      terminal,
      terminalRef,
      configAtom,
      readSession: () => appAtomRegistry.get(terminalSessionAtom),
      controller,
      uploadController,
      runTerminalWrite,
      setFileActivity,
      m,
    });
  };
  const pasteTerminalFiles = useEffectEvent(
    (files: File[]) => void insertFiles(files.map((file) => ({ file, directory: false }))),
  );
  const submitMessage = async (send: boolean) => {
    const terminal = terminalRef.current;
    const session = appAtomRegistry.get(terminalSessionAtom);
    if (
      !terminal ||
      !connected ||
      !canOperateTerminal ||
      !messageReady ||
      session.pid === null ||
      !session.supportsSubmit ||
      session.status !== "running" ||
      !terminalMessageMatchesTarget(session, messageTarget) ||
      messageWriting.current
    )
      return;
    messageWriting.current = true;
    setMessageBusy(true);
    return sendTerminalMessage({
      environmentId,
      threadId,
      terminalId,
      terminal,
      terminalRef,
      session,
      messageText,
      send,
      runTerminalWrite,
      setFileActivity,
      m,
      onSuccess: () => {
        if (send) changeMessage("");
        closeMessage();
      },
      onFinish: () => {
        messageWriting.current = false;
        setMessageBusy(false);
      },
    });
  };
  const subscribeTerminalSession = useEffectEvent(
    (listener: (session: TerminalSessionState) => void) =>
      appAtomRegistry.subscribe(terminalSessionAtom, listener),
  );
  // The surface reports a resent grid like any other, so the next report is the retry.
  const resizeRetryGenerationRef = useRef<string | null>(null);
  const resizeTerminal = useEffectEvent(async (cols: number, rows: number) => {
    const generation = writableSessionGeneration(readTerminalSession(), hasTerminalWriteAccess());
    const retry = generation !== null && generation === resizeRetryGenerationRef.current;
    resizeRetryGenerationRef.current = null;
    if (generation === null) return;
    const result = await runTerminalResize({
      environmentId,
      input: { threadId, terminalId, cols, rows },
    });
    // Resend the current grid, not this one: a newer resize may already be queued behind it.
    if (!retry && result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      resizeRetryGenerationRef.current = generation;
      terminalRef.current?.resendSize();
    }
  });
  const outputCursorRef = useRef<TerminalOutputCursor>(INITIAL_TERMINAL_OUTPUT_CURSOR);
  // Null until a surface sees its first session, so one already closed while loading still closes.
  const synchronizedStatusRef = useRef<TerminalSessionState["status"] | null>(null);
  const synchronizeTerminalStatus = useEffectEvent(
    (terminal: GhosttyTerminalSurface, status: TerminalSessionState["status"], version: number) => {
      const synchronized = synchronizedStatusRef.current;
      if (version > 0 && status === "closed") {
        clearTerminalMessageDraft(messageKey);
      }
      if (version > 0 && status === "running") {
        hasHandledExitRef.current = false;
      } else if (
        shouldHandleTerminalExit(status, synchronized, hasHandledExitRef.current, version)
      ) {
        hasHandledExitRef.current = true;
        if (terminalId === AGENT_TERMINAL_ID || readNativeTerminalId(terminalId)) return;
        writeSystemMessage(
          terminal,
          status === "closed" ? m(msg("Terminal closed")) : m(msg("Process exited")),
        );
        if (
          status === "exited" &&
          (uploadController.current || readTerminalMessageDraft(messageKey).length > 0)
        )
          return;
        window.setTimeout(() => {
          if (hasHandledExitRef.current) {
            handleSessionExited();
          }
        }, 0);
      }
      if (version > 0) synchronizedStatusRef.current = status;
    },
  );
  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  const openLinkInSystemBrowser = useEffectEvent((url: string) => openInSystemBrowser(url));
  const openLinkInPreview = useEffectEvent(
    (url: string, forceBrowser: boolean, fallbackToBrowser: () => void) =>
      openTerminalLinkInPreview({ url, threadRef, openPreview, fallbackToBrowser, forceBrowser }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sets the terminal input's readOnly from the operate grant and consumes a pending focus request
  useLayoutEffect(() => {
    if (terminalRef.current) terminalRef.current.input.readOnly = !canOperateTerminal;
    if (canOperateTerminal && visibleRef.current)
      consumePendingTerminalFocus(threadRef, terminalId);
  }, [canOperateTerminal, terminalId, threadRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the imperative terminal's hovered link after filesystem metadata or editor permissions change
  useEffect(() => {
    const refresh = () => terminalRef.current?.refreshLinkActivation();
    const unsubscribes = linkMetadataQueries.flatMap((query) =>
      query ? [appAtomRegistry.subscribe(query, refresh, { immediate: true })] : [],
    );
    if (unsubscribes.length === 0) refresh();
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [linkMetadataQueries]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes visibility into the terminal surface before paint and consumes focus requests made while hidden
  useLayoutEffect(() => {
    visibleRef.current = visible;
    terminalRef.current?.setVisible(visible);
    // A request made while this viewport was hidden could not focus it.
    if (visible) consumePendingTerminalFocus(threadRef, terminalId);
  }, [terminalId, threadRef, visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies font family and size changes to the live Ghostty terminal surface
  useEffect(() => {
    const current = terminalFontRef.current;
    if (current.family === terminalFontFamily && current.size === terminalFontSize) return;
    terminalFontRef.current = { family: terminalFontFamily, size: terminalFontSize };
    void terminalRef.current?.setFont(terminalFontOptions(terminalFontFamily, terminalFontSize));
  }, [terminalFontFamily, terminalFontSize]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies cursor setting changes to the live Ghostty terminal surface
  useEffect(() => {
    terminalRef.current?.setCursor({ style: cursorStyle, blink: cursorBlink });
  }, [cursorStyle, cursorBlink]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- redraws the live Ghostty terminal surface when command marks are turned on or off
  useEffect(() => {
    terminalRef.current?.setCommandMarks(showsCommandMarks);
  }, [showsCommandMarks]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the syntax palette and setting to the terminal canvas
  useEffect(() => {
    const terminal = terminalRef.current;
    if (terminal) return configureInputHighlighter(terminal, highlightsInput, commandPalette);
  }, [highlightsInput, commandPalette]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the Option key setting to the live Ghostty terminal surface
  useEffect(() => {
    terminalRef.current?.setOptionAsAlt(optionAsAlt);
  }, [optionAsAlt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- creates the Ghostty terminal in the mount node and subscribes it to the terminal session
  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    const localApi = readLocalApi();
    let cancelled = false;
    let teardown: (() => void) | null = null;
    let setupTerminal: GhosttyTerminalSurface | null = null;
    let setupCleanups: Array<() => void> = [];

    const setup = async (): Promise<(() => void) | null> => {
      const setupFont = terminalFontRef.current;
      const terminalOptions = withLiveVisibility(visibleRef, {
        host: webGhosttyHost,
        theme: terminalThemeFromApp(mount),
        historyLines: readHistoryLines(),
        font: terminalFontOptions(setupFont.family, setupFont.size),
        onData: (data) => {
          if (!copyModeRef.current) handleData(data);
        },
        onBinary: (data) =>
          void sendTerminalInput(data, readMessages()(msg("Terminal write failed")), "binary"),
        onReply: (data) =>
          void sendTerminalInput(data, readMessages()(msg("Terminal write failed")), "reply"),
        onResize: (cols, rows) => void resizeTerminal(cols, rows),
        onSelectionChange: () => {},
        beforeKey: (event) => handleBeforeKey(event),
        onPasteFiles: pasteTerminalFiles,
        confirmPaste: async (text) => {
          if (!hasTerminalWriteAccess()) return false;
          const before = readTerminalSession();
          let edited = false;
          const confirmed = await confirmTerminalPaste(
            text,
            mount.ownerDocument.defaultView ?? window,
            {
              edit: () => {
                edited = editPastedMessage(text);
              },
            },
          );
          if (edited) return "edit";
          const after = readTerminalSession();
          return (
            confirmed &&
            before.pid === after.pid &&
            before.sessionGeneration === after.sessionGeneration
          );
        },
        onLinkActivate: (text, event) => handleLinkActivate(text, event),
        canActivateLink: (text) => canActivateTerminalLink(text),
        validateLink: (text) => validateTerminalLink(text),
        onLinkHover: (text, ...fallbacks) =>
          setHoveredLink(text !== null && !isTerminalUrl(text) ? [text, ...fallbacks] : null),
        // Surface listeners start before WASM loading finishes and the terminal handler exists.
        onContextMenu: (event) => {
          if (terminalRef.current) void showTerminalContextMenu(event);
        },
      });
      const terminal = await GhosttyTerminalSurface.create(mount, terminalOptions);
      if (cancelled) {
        terminal.dispose();
        return null;
      }
      terminal.setVisible(visibleRef.current);
      // Re-read theme changes during WASM loading, before the observer was installed.
      terminal.setTheme(terminalThemeFromApp(mount));
      terminal.setCursor(readCursor());
      terminal.setCommandMarks(readShowsCommandMarks());
      configureInputHighlighter(terminal, ...readInputHighlightOptions());
      terminal.setOptionAsAlt(readOptionAsAlt());
      setupTerminal = terminal;
      terminalRef.current = terminal;
      terminal.input.setAttribute("data-workspace-focus-default", "");
      terminal.input.readOnly = !hasTerminalWriteAccess();
      // Reapply font settings hydrated during loading, when terminalRef was null.
      const currentFont = terminalFontRef.current;
      if (currentFont.family !== setupFont.family || currentFont.size !== setupFont.size) {
        void terminal.setFont(terminalFontOptions(currentFont.family, currentFont.size));
      }
      const latestSession = readTerminalSession();
      terminal.setSharedGrid(latestSession.grid);
      const initialOutput = readTerminalOutputUpdate(
        latestSession.output,
        INITIAL_TERMINAL_OUTPUT_CURSOR,
      );
      if (initialOutput.type === "reset" && initialOutput.data.length > 0) {
        writeTerminalOutputUpdate(terminal, initialOutput);
      }
      outputCursorRef.current = initialOutput.cursor;
      if (latestSession.error !== null)
        writeSystemMessage(terminal, readMessages()(latestSession.error));
      synchronizedStatusRef.current = null;
      synchronizeTerminalStatus(terminal, latestSession.status, latestSession.version);
      // Read and subscribe in one synchronous step so no output lands between them.
      let previousSession = latestSession;
      let resizeGeneration = writableSessionGeneration(latestSession, hasTerminalWriteAccess());
      setupCleanups.push(
        subscribeTerminalSession((session) => {
          const nextResizeGeneration = writableSessionGeneration(session, hasTerminalWriteAccess());
          if (nextResizeGeneration !== resizeGeneration) {
            resizeGeneration = nextResizeGeneration;
            // The first fit can precede authorization/attach; replay the grid for each writable session, including
            // reconnects.
            if (nextResizeGeneration !== null) terminal.resendSize();
          }
          const previous = previousSession;
          if (
            previous.version > 0 &&
            session.version === 0 &&
            session.error === null &&
            session.status !== "error"
          ) {
            return;
          }
          previousSession = session;
          terminal.setSharedGrid(session.grid);
          synchronizeTerminalStatus(terminal, session.status, session.version);
          outputCursorRef.current = synchronizeTerminalSession(
            terminal,
            previous,
            session,
            outputCursorRef.current,
            readMessages(),
          );
        }),
      );
      const clearSelectionAction = () => {
        selectionActionRequestIdRef.current += 1;
      };
      setupCleanups.push(clearSelectionAction);

      const readSelectionAction = (): {
        clipboardText: string;
        selection: TerminalContextSelection;
      } | null => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal || !activeTerminal.hasSelection()) {
          return null;
        }
        const selectionText = activeTerminal.getSelection();
        const selectionPosition = activeTerminal.getSelectionPosition();
        const normalizedText = selectionText.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
        if (!selectionPosition || normalizedText.length === 0) {
          return null;
        }
        const { lineStart, lineEnd } = terminalSelectionLineRange(
          selectionPosition.start.y,
          activeTerminal.getSelectionRows(),
        );
        return {
          clipboardText: selectionText,
          selection: {
            terminalId,
            terminalLabel: readTerminalLabel(),
            lineStart,
            lineEnd,
            text: normalizedText,
          },
        };
      };

      const addSelectionToChat = (clipboardText: string) => {
        // Output keeps moving the selected rows while a menu is open, so take
        // the line numbers now, and only if the same text is still selected.
        const current = readSelectionAction();
        if (current?.clipboardText !== clipboardText) return;
        handleAddTerminalContext(current.selection);
        terminalRef.current?.clearSelection();
        terminalRef.current?.focus();
      };

      const reportIfCurrent = (requestId: number, error: unknown, fallback: string) => {
        if (requestId !== selectionActionRequestIdRef.current) return;
        const activeTerminal = terminalRef.current;
        if (activeTerminal) {
          writeSystemMessage(activeTerminal, thrownErrorMessage(error, readMessages()) ?? fallback);
        }
      };

      const focusIfCurrent = (requestId: number) => {
        if (requestId === selectionActionRequestIdRef.current) {
          terminalRef.current?.focus();
        }
      };

      const copySelection = async (text: string, requestId: number) => {
        try {
          await writeTextToClipboard(text, {
            target: "terminal selection",
            unavailableMessage: msg(
              "Clipboard API is unavailable while copying terminal selection.",
            ),
            failureMessage: msg("Failed to copy terminal selection to the clipboard."),
          });
        } catch (error) {
          reportIfCurrent(
            requestId,
            error,
            readMessages()(msg("Unable to copy terminal selection")),
          );
        }
        focusIfCurrent(requestId);
      };

      const pasteFromClipboard = async (requestId: number) => {
        if (!hasTerminalWriteAccess()) return;
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) return;
        try {
          // Let the surface own clipboard reads so paste shortcuts can supersede an in-flight menu paste.
          await activeTerminal.pasteFromClipboard(
            async () => {
              const text = await readTextFromClipboard({
                target: "terminal input",
                unavailableMessage: msg(
                  "Clipboard API is unavailable while reading terminal input.",
                ),
                failureMessage: msg("Failed to read terminal input from the clipboard."),
              });
              return (
                text || readClipboardImages(mount.ownerDocument.defaultView?.navigator.clipboard)
              );
            },
            () => requestId === selectionActionRequestIdRef.current,
          );
        } catch (error) {
          reportIfCurrent(requestId, error, readMessages()(msg("Unable to read the clipboard")));
          return;
        }
        focusIfCurrent(requestId);
      };

      const showTerminalContextMenu = async (event: MouseEvent) => {
        if (!localApi || !terminalRef.current) return;
        // Prevent default before awaits; Electron's text menu offers a permanently disabled Paste over the canvas.
        event.preventDefault();
        clearSelectionAction();
        const selectionAction = readSelectionAction();
        // Output keeps coming while the menu is open, so take the text now.
        const command = readShowsCommandMarks() ? terminalRef.current.commandAt(event) : null;
        const commandOutput = command?.output?.() ?? "";
        const commandText = command?.text() ?? null;
        const requestId = selectionActionRequestIdRef.current;
        let clicked: TerminalContextMenuAction | null;
        try {
          clicked = await localApi.contextMenu.show(
            terminalContextMenuItems(readMessages(), {
              hasSelection: selectionAction !== null,
              canAddToChat: canAddSelectionToChat(),
              readOnly: !hasTerminalWriteAccess(),
              command: command && { hasOutput: commandOutput.length > 0 },
            }),
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        } catch (error) {
          reportIfCurrent(
            requestId,
            error,
            readMessages()(msg("Unable to open the terminal context menu")),
          );
          focusIfCurrent(requestId);
          return;
        }
        if (requestId !== selectionActionRequestIdRef.current || clicked === null) {
          return;
        }
        switch (clicked) {
          case "add-to-chat":
            if (selectionAction && canAddSelectionToChat()) {
              addSelectionToChat(selectionAction.clipboardText);
            }
            return;
          case "copy":
            if (selectionAction) await copySelection(selectionAction.clipboardText, requestId);
            return;
          case "copy-command-output":
            await copySelection(commandOutput, requestId);
            return;
          case "send-command-to-chat":
            if (commandText !== null && command) {
              handleAddTerminalContext({
                terminalId,
                terminalLabel: readTerminalLabel(),
                lineStart: command.row + 1,
                lineEnd: command.row + commandText.split("\n").length,
                text: commandText,
              });
            }
            return;
          case "write-message":
            editPastedMessageFromMenu();
            return;
          case "paste":
            await pasteFromClipboard(requestId);
            return;
          case "clear":
            await clearTerminal();
            focusIfCurrent(requestId);
            return;
          case "select-all":
            terminalRef.current?.selectAll();
            focusIfCurrent(requestId);
            return;
          case "scroll-to-bottom":
            terminalRef.current?.scrollToBottom();
            focusIfCurrent(requestId);
            return;
        }
      };

      const canWriteInput = () => readEnvironmentScope(environmentId, AuthTerminalOperateScope);
      const writeInputChunk = (
        data: string,
        kind?: "binary" | "reply",
        options?: Pick<TerminalWriteInput, "bracketedPaste" | "plainWrite" | "expectedPid">,
      ) =>
        retainedTerminalWrite.current({
          environmentId,
          input: {
            threadId,
            terminalId,
            data,
            ...(kind === undefined ? {} : { [kind]: true }),
            ...options,
          },
        });
      const sendTerminalInput = (
        data: string,
        fallbackError: string,
        kind?: "binary" | "reply",
      ) => {
        // The server rejects input until the shell runs, and each rejection would print an error.
        // Input belongs to the shell and surface it was typed into; a restart the client has seen drops what is left.
        const session = readTerminalSession();
        const generation = writableSessionGeneration(session, hasTerminalWriteAccess());
        const lifecycleVersion = session.lifecycleVersion;
        if (generation === null) return;
        const writeInput = terminalInputWriter(
          JSON.stringify([environmentId, threadId, terminalId]),
        );
        let reported = false;
        const report = (message: string) => {
          if (reported || terminalRef.current !== terminal) return;
          reported = true;
          writeSystemMessage(terminal, message);
        };
        return writeInput(
          data,
          async (chunk, framing, cancelled) => {
            if (terminalRef.current !== terminal) return "not-dispatched";
            const currentSession = appAtomRegistry.get(terminalSessionAtom);
            if (
              currentSession.lifecycleVersion !== lifecycleVersion ||
              writableSessionGeneration(currentSession, canWriteInput()) !== generation
            ) {
              return "not-dispatched";
            }
            const expectedPid =
              framing && session.supportsConditionalWrites ? session.pid : undefined;
            if (expectedPid === null) return "not-dispatched";
            const result = await writeInputChunk(chunk, kind, {
              ...(kind ? {} : framing),
              ...(expectedPid === undefined ? {} : { expectedPid }),
            });
            if (result._tag === "Success") return true;
            const error = squashAtomCommandFailure(result);
            if (isTerminalProcessChanged(error)) return "not-dispatched";
            const latestSession =
              terminalRef.current === terminal ? appAtomRegistry.get(terminalSessionAtom) : null;
            const staleSession =
              latestSession !== null &&
              latestSession.version > 0 &&
              (latestSession.lifecycleVersion !== lifecycleVersion ||
                latestSession.status === "closed" ||
                latestSession.status === "exited");
            if (
              terminalRef.current === terminal &&
              !isAtomCommandInterrupted(result) &&
              !cancelled?.() &&
              !staleSession
            ) {
              report(thrownErrorMessage(error, readMessages()) ?? fallbackError);
            }
            return false;
          },
          // The attachment's PID stays with the paste even after the viewport detaches.
          async (bracketed) => {
            if (kind || session.pid === null) return true;
            const expectedPid = session.supportsConditionalWrites ? session.pid : undefined;
            const pidGuard = expectedPid === undefined ? {} : { expectedPid };
            if (!bracketed) {
              // A full resync advances lifecycleVersion even when the same PTY still holds the paste.
              if (terminalRef.current === terminal) {
                const current = appAtomRegistry.get(terminalSessionAtom);
                if (current.version > 0) {
                  if (current.status === "closed" || current.status === "exited") return true;
                  if (current.pid !== null && current.pid !== session.pid) return true;
                }
              }
              const result = await writeInputChunk("", undefined, {
                plainWrite: "abort",
                ...pidGuard,
              });
              if (result._tag === "Success" || isLegacyPlainWriteAbort(result)) return true;
              return isTerminalProcessChanged(squashAtomCommandFailure(result));
            }
            if (!canWriteInput()) return false;
            if (!session.supportsConditionalWrites) {
              const attached =
                terminalRef.current === terminal ? appAtomRegistry.get(terminalSessionAtom) : null;
              if (attached && attached.version > 0) {
                if (attached.status === "closed" || attached.status === "exited") return true;
                if (attached.pid !== null && attached.pid !== session.pid) return true;
              }
              const metadata = appAtomRegistry.get(
                terminalEnvironment.metadata({ environmentId, input: null }),
              );
              if (!AsyncResult.isSuccess(metadata)) return false;
              const current = metadata.value.find(
                (item) => item.threadId === threadId && item.terminalId === terminalId,
              );
              if (current?.pid == null) return false;
              if (attached) {
                // An unguarded write needs both streams to agree the original PTY is running.
                if (attached.status !== "running" || attached.pid !== current.pid) return false;
              } else if (current.pid !== session.pid || current.status === "exited") {
                return true;
              }
              if (current.status !== "running" || current.pid !== session.pid) return false;
            }
            const result = await writeInputChunk("\x1b[201~", undefined, {
              bracketedPaste: "abort",
              ...pidGuard,
            });
            if (result._tag === "Success") return true;
            const error = squashAtomCommandFailure(result);
            if (isTerminalProcessChanged(error)) return true;
            if (!isAtomCommandInterrupted(result)) {
              report(
                thrownErrorMessage(error, readMessages()) ??
                  readMessages()(msg("Failed to close interrupted paste")),
              );
            }
            return false;
          },
          () =>
            report(
              readMessages()(
                msg("Terminal paste interrupted. Paste again when the terminal is ready."),
              ),
            ),
        );
      };

      function handleBeforeKey(event: KeyboardEvent): boolean {
        if (copyModeRef.current) {
          event.preventDefault();
          event.stopPropagation();
          const terminal = terminalRef.current;
          switch (event.key) {
            case "Escape":
              copyModeRef.current = false;
              setCopyMode(false);
              terminal?.clearSelection();
              break;
            case "/":
              openFind();
              break;
            case "Enter": {
              const text = terminal?.getSelection();
              if (text) void copySelection(text, ++selectionActionRequestIdRef.current);
              copyModeRef.current = false;
              setCopyMode(false);
              terminal?.clearSelection();
              break;
            }
            case "ArrowUp":
              terminal?.selectHistoryRows("previous", event.shiftKey);
              break;
            case "ArrowDown":
              terminal?.selectHistoryRows("next", event.shiftKey);
              break;
            case "PageUp":
              terminal?.selectHistoryRows("page-up", event.shiftKey);
              break;
            case "PageDown":
              terminal?.selectHistoryRows("page-down", event.shiftKey);
              break;
            case "Home":
              terminal?.selectHistoryRows("first", event.shiftKey);
              break;
            case "End":
              terminal?.selectHistoryRows("last", event.shiftKey);
              break;
          }
          return false;
        }
        const currentKeybindings = readKeybindings();
        const options = { context: { ...readThreadShortcutContext(), terminalFocus: true } };
        if (preventTerminalCloseShortcut(event, currentKeybindings)) {
          return false;
        }
        if (
          resolveShortcutCommand(event, currentKeybindings, options) === "terminal.writeMessage" &&
          editPastedMessageFromMenu()
        ) {
          event.preventDefault();
          event.stopPropagation();
          return false;
        }
        if (isTerminalFindShortcut(event)) {
          event.preventDefault();
          event.stopPropagation();
          openFind();
          return false;
        }
        const jump = terminalCommandJump(event, currentKeybindings, options);
        if (jump && readShowsCommandMarks() && !terminalRef.current?.isAlternateScreen()) {
          event.preventDefault();
          event.stopPropagation();
          terminalRef.current?.jumpToCommand(jump);
          return false;
        }
        if (
          isTerminalToggleShortcut(event, currentKeybindings, options) ||
          isTerminalSplitShortcut(event, currentKeybindings, options) ||
          isTerminalSplitVerticalShortcut(event, currentKeybindings, options) ||
          isTerminalNewShortcut(event, currentKeybindings, options) ||
          isTerminalCycleShortcut(event, currentKeybindings, options) ||
          isDiffToggleShortcut(event, currentKeybindings, options) ||
          // Match Sidebar's context, or a key it will reject skips the shell.
          isThreadNavigationShortcut(event, currentKeybindings, options)
        ) {
          return false;
        }

        const activeTerminal = terminalRef.current;
        const navigationData = activeTerminal
          ? terminalPromptNavigationData(activeTerminal, event)
          : null;
        if (navigationData !== null) {
          event.preventDefault();
          event.stopPropagation();
          void sendTerminalInput(navigationData, readMessages()(msg("Failed to move cursor")));
          return false;
        }

        const deleteData = terminalDeleteShortcutData(event);
        if (deleteData !== null) {
          event.preventDefault();
          event.stopPropagation();
          void sendTerminalInput(
            deleteData,
            readMessages()(msg("Failed to delete terminal input")),
          );
          return false;
        }

        const clearsHistory = isTerminalClearHistoryShortcut(event);
        if (!clearsHistory && !isTerminalClearShortcut(event)) return true;
        event.preventDefault();
        event.stopPropagation();
        void (clearsHistory ? clearTerminal() : redrawScreen());
        return false;
      }

      sendPrefixRef.current = handleData;
      setupCleanups.push(() => {
        sendPrefixRef.current = null;
      });
      clearRef.current = () => void clearTerminal();

      const redrawScreen = () =>
        sendTerminalInput("\u000c", readMessages()(msg("Failed to clear terminal")));

      const clearTerminal = async () => {
        if (!hasTerminalWriteAccess()) return;
        // A full-screen program owns its screen, and the history under it is not in view.
        if (!terminalRef.current?.isAlternateScreen()) {
          await clearServerHistory();
        }
        // The shell or program draws its prompt again.
        void redrawScreen();
      };

      function handleLinkActivate(text: string, event: MouseEvent): void {
        if (
          !isTerminalUrl(text) &&
          !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
        )
          return;
        const latestTerminal = terminalRef.current;
        if (!latestTerminal) return;
        if (isTerminalUrl(text)) {
          if (!localApi) {
            writeSystemMessage(
              latestTerminal,
              readMessages()(msg("Opening links is unavailable in this browser.")),
            );
            return;
          }
          const fallbackToBrowser = () => {
            void openLinkInSystemBrowser(text).catch((error: unknown) => {
              writeSystemMessage(
                latestTerminal,
                thrownErrorMessage(error, readMessages()) ??
                  readMessages()(msg("Unable to open link")),
              );
            });
          };
          if (!readEnvironmentScope(environmentId, AuthPreviewOperateScope)) {
            fallbackToBrowser();
            return;
          }
          void openLinkInPreview(text, event.metaKey || event.ctrlKey, fallbackToBrowser).catch(
            (error: unknown) => {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: readMessages()(msg("Unable to open link")),
                  description:
                    thrownErrorMessage(error, readMessages()) ??
                    readMessages()(msg("An error occurred.")),
                }),
              );
            },
          );
          return;
        }
        const target = resolveTerminalLinkTarget(text, cwd, readHostname(), readHomeDirectory());
        void (async () => {
          const result = await openTerminalPath(target);
          if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
            return;
          }
          const error = squashAtomCommandFailure(result);
          writeSystemMessage(
            latestTerminal,
            thrownErrorMessage(error, readMessages()) ?? readMessages()(msg("Unable to open path")),
          );
        })();
      }

      function handleData(data: string): void {
        void sendTerminalInput(data, readMessages()(msg("Terminal write failed")));
      }

      const themeObserver = new MutationObserver(() => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) return;
        activeTerminal.setTheme(terminalThemeFromApp(containerRef.current));
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
      setupCleanups.push(() => themeObserver.disconnect());

      const fitTimer = window.setTimeout(() => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) return;
        const wasAtBottom = activeTerminal.isAtBottom();
        activeTerminal.fit();
        if (wasAtBottom) {
          activeTerminal.scrollToBottom();
        }
      }, 30);
      setupCleanups.push(() => window.clearTimeout(fitTimer));

      // Focusing can synchronously emit input through onData.
      if (
        hasTerminalWriteAccess() &&
        visibleRef.current &&
        mount.contains(mount.ownerDocument.activeElement)
      ) {
        terminal.focus();
      }

      const cleanups = setupCleanups;
      setupCleanups = [];
      setupTerminal = null;
      return () => {
        for (const cleanup of cleanups.toReversed()) cleanup();
        if (terminalRef.current === terminal) terminalRef.current = null;
        terminal.dispose();
      };
    };

    void setup()
      .then((nextTeardown) => {
        if (cancelled) {
          nextTeardown?.();
          return;
        }
        teardown = nextTeardown;
      })
      .catch((error: unknown) => {
        for (const cleanup of setupCleanups.toReversed()) cleanup();
        setupCleanups = [];
        if (terminalRef.current === setupTerminal) terminalRef.current = null;
        setupTerminal?.dispose();
        setupTerminal = null;
        if (cancelled) return;
        const message =
          thrownErrorMessage(error, readMessages()) ??
          readMessages()(msg("Unable to initialize libghostty-vt"));
        mount.textContent = readMessages()(
          msg`${{ message }}. Close and reopen the terminal to retry.`,
        );
      });

    return () => {
      cancelled = true;
      const hadFocus = mount.contains(mount.ownerDocument.activeElement);
      teardown?.();
      if (hasTerminalWriteAccess() && hadFocus && mount.isConnected) {
        mount.focus({ preventScroll: true });
      }
    };
  }, [cwd, environmentId, terminalId, terminalSessionAtom, threadId]);

  const attachContainer = (mount: HTMLDivElement) => {
    containerRef.current = mount;
    const focus = () =>
      focusTerminalViewport({
        mount,
        surface: terminalRef.current,
        canOperate: readEnvironmentScope(environmentId, AuthTerminalOperateScope),
        visible: visibleRef.current,
      });
    // Once per viewport: a re-attached ref (a fresh callback identity) must not
    // pull focus back on every render of a chatty terminal. As a request, it
    // waits for the grant or for the viewport to show when it cannot focus yet.
    if (autoFocus && !autoFocusedRef.current) {
      autoFocusedRef.current = true;
      focusTerminal(threadRef, terminalId);
    }
    const unregister = registerTerminalFocusTarget({
      threadRef,
      terminalId,
      element: mount,
      isVisible: () => visibleRef.current,
      focus,
      actions: {
        sendPrefix: (data) => sendPrefixRef.current?.(data),
        find: showFind,
        writeMessage: () => openMessage(),
        copyMode: startCopyMode,
        clear: () => clearRef.current?.(),
        selectAll: () => terminalRef.current?.selectAll(),
        scrollToBottom: () => terminalRef.current?.scrollToBottom(),
        jumpToCommand: (direction) => terminalRef.current?.jumpToCommand(direction) ?? false,
      },
    });
    const seen = () => seeFocusedTerminalFailure(threadRef, terminalId);
    mount.addEventListener("focusin", seen);
    return () => {
      mount.removeEventListener("focusin", seen);
      unregister();
      containerRef.current = null;
    };
  };
  const changeFindQuery = (query: string) => {
    const terminal = terminalRef.current;
    const matches = terminal?.findMatches(query) ?? [];
    terminal?.highlightMatches(query);
    // The newest match first, nearest the prompt.
    const active = matches.length - 1;
    if (active >= 0) terminal?.revealMatch(matches[active]!, query);
    else if (find.active >= 0) terminal?.clearSelection();
    setFind((current) => ({ ...current, query, matches, active }));
  };
  const stepFind = (forward: boolean) => {
    const terminal = terminalRef.current;
    if (!terminal || find.query.length === 0) return;
    // Output since the last step can add or move matches, so search again from the current one.
    const current = find.matches[find.active];
    const matches = terminal.findMatches(find.query);
    const at =
      matches === find.matches
        ? find.active
        : current
          ? matches.findIndex(
              (match) =>
                match.row > current.row ||
                (match.row === current.row && match.index >= current.index),
            )
          : -1;
    const after = at === -1 ? matches.length : at;
    const exact =
      at !== -1 && matches[at]!.row === current?.row && matches[at]!.index === current.index;
    const next = forward ? (exact ? after + 1 : after) : after - 1;
    const active = matches.length === 0 ? -1 : (next + matches.length) % matches.length;
    if (active >= 0) terminal.revealMatch(matches[active]!, find.query);
    setFind((state) => ({ ...state, matches, active }));
  };
  const closeFind = () => {
    const terminal = terminalRef.current;
    terminal?.clearFindCache();
    terminal?.highlightMatches("");
    // A selected match would turn the next Ctrl+C into a copy.
    if (find.active >= 0) terminal?.clearSelection();
    setFind((current) => ({ ...current, open: false, query: "", matches: [], active: -1 }));
    terminal?.focus();
  };
  const findTotal = find.matches.length;
  const fileDrop = () =>
    makeWorkspaceFileDropHandlers({
      setDragActive: setIsFileOver,
      onUnreadyImages: () => setFileActivity({ error: m(msg("Some images could not be read.")) }),
      addEntries: (entries) => {
        terminalRef.current?.focus();
        void insertFiles(entries);
      },
    });
  return (
    <div
      className="relative flex h-full w-full flex-col"
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.stopPropagation();
        if (canOperateTerminal) fileDrop().onDragEnter(event);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.stopPropagation();
        event.preventDefault();
        if (canOperateTerminal) fileDrop().onDragOver(event);
      }}
      onDragLeave={(event) => {
        event.stopPropagation();
        fileDrop().onDragLeave(event);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.stopPropagation();
        event.preventDefault();
        if (canOperateTerminal) fileDrop().onDrop(event);
      }}
      onKeyDown={(event) => {
        const native = event.nativeEvent;
        if (event.defaultPrevented || native.isComposing || native.keyCode === 229) return;
        if (!isTerminalFindShortcut(native)) return;
        event.preventDefault();
        event.stopPropagation();
        showFind();
      }}
    >
      {interruptedCommand !== undefined && canOperateTerminal ? (
        <InterruptedCommandOffer
          threadRef={threadRef}
          terminalId={terminalId}
          command={interruptedCommand}
          onDone={() => terminalRef.current?.focus()}
        />
      ) : null}
      <div
        ref={attachContainer}
        tabIndex={-1}
        className="relative min-h-0 flex-1 overflow-hidden bg-(--terminal-background)"
      />
      {messageOpen ? (
        <TerminalMessageBox
          text={messageText}
          sendShortcut={sendShortcut}
          ready={connected && canOperateTerminal && messageReady}
          sending={messageBusy}
          busy={messageBusy || (fileActivity !== null && "progress" in fileActivity)}
          onChange={changeMessage}
          onClose={closeMessage}
          onSubmit={(send) => void submitMessage(send)}
          onFiles={(entries, insert) => void insertFiles(entries, insert)}
        />
      ) : null}

      {fileActivity ? (
        <div
          className={cn(
            "absolute inset-x-2 z-20 flex items-center gap-2 rounded-md border bg-background px-2 text-xs",
            messageOpen ? "top-2" : "bottom-2",
          )}
        >
          {"error" in fileActivity ? (
            <>
              <span role="status">{fileActivity.error}</span>
              {fileActivity.paths ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    if (fileActivity.paths)
                      void writeTextToClipboard(fileActivity.paths).catch(() => {});
                  }}
                >{gt`Copy path`}</Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setFileActivity(null)}
              >{gt`Close`}</Button>
            </>
          ) : (
            <>
              <span className="truncate" role="status">
                {fileActivity.name}
              </span>
              <progress aria-label={gt`Upload progress`} value={fileActivity.progress} max={1} />
              <Button
                size="xs"
                variant="ghost"
                onClick={() => uploadController.current?.abort()}
              >{gt`Cancel`}</Button>
            </>
          )}
        </div>
      ) : null}

      {isFileOver ? (
        <div className="pointer-events-none absolute inset-1 z-10 flex items-center justify-center rounded-md border border-dashed border-primary/60 bg-primary/5">
          <span
            role="status"
            className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
          >
            {gt`Drop to insert the path`}
          </span>
        </div>
      ) : null}
      {copyMode && !find.open ? (
        <span
          role="status"
          className="pointer-events-none absolute end-2 top-1 rounded-sm bg-card px-1.5 text-xs"
        >
          {gt`Copy mode`}
        </span>
      ) : null}
      {find.open ? (
        <FindBar
          label={gt`Find in terminal`}
          query={find.query}
          countLabel={find.query ? formatThreadFindCount(find.active, findTotal) : ""}
          noResults={find.query.length > 0 && findTotal === 0}
          navigationDisabled={findTotal === 0}
          focusRequestId={find.focusId}
          onQueryChange={changeFindQuery}
          onStep={stepFind}
          onClose={closeFind}
          // Over the drawer's buttons, which share this corner.
          className="top-2 right-2"
        />
      ) : null}
    </div>
  );
}

interface ThreadTerminalDrawerProps {
  mode?: "drawer" | "panel";
  showTerminalSidebar?: boolean;
  threadRef: ScopedThreadRef;
  threadId: ThreadId;
  cwd: string;
  worktreePath?: string | null;
  runtimeEnv?: Record<string, string>;
  visible?: boolean;
  height: number;
  /** Space the chat column keeps for the composer overlay; only read in drawer mode. */
  composerHeight?: number;
  terminalIds: string[];
  activeTerminalId: string;
  terminalGroups: ThreadTerminalGroup[];
  activeTerminalGroupId: string;
  onSplitTerminal: () => void;
  onNewTerminal: () => void;
  onHideTerminal?: () => void;
  toggleShortcutLabel?: string | undefined;
  splitShortcutLabel?: string | undefined;
  newShortcutLabel?: string | undefined;
  closeShortcutLabel?: string | undefined;
  onActiveTerminalChange: (terminalId: string) => void;
  onDropPaneBetweenGroups?: (source: string, target: string, side: PaneDirection | "swap") => void;
  onMovePaneToTab?: (groupId: string, terminalId: string) => void;
  onPaneLayoutChange: (groupId: string, layout: PaneLayout) => void;
  onRenameTerminal?: (terminalId: string, name: string) => void;
  onCloseTerminal: CloseTerminal;
  onHeightChange: (height: number) => void;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  keybindings: ResolvedKeybindingsConfig;
  terminalLabelsById?: ReadonlyMap<string, string>;
  terminalProgramsById?: ReadonlyMap<string, TerminalProgramStatus>;
  terminalLaunchLocationsById?: ReadonlyMap<string, TerminalLaunchLocation>;
}

function FloatingTerminalToolbar({ children }: { children: ReactNode }) {
  return (
    <div
      data-floating-terminal-toolbar=""
      className="pointer-events-none absolute right-2 top-2 z-20 opacity-0 group-hover/terminal-drawer:opacity-100 group-focus-within/terminal-drawer:opacity-100"
    >
      <div className="inline-flex items-center overflow-hidden rounded-md border border-border/80 bg-background shadow-xs group-hover/terminal-drawer:pointer-events-auto group-focus-within/terminal-drawer:pointer-events-auto">
        {children}
      </div>
    </div>
  );
}

interface TerminalActionButtonProps {
  label: string;
  className: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}

function TerminalActionButton({
  label,
  className,
  onClick,
  children,
  disabled,
}: TerminalActionButtonProps) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={
          <button
            type="button"
            className={cn(className, disabled && "opacity-64 cursor-not-allowed")}
            onClick={disabled ? undefined : onClick}
            aria-label={label}
            aria-disabled={disabled}
          />
        }
      >
        {children}
      </PopoverTrigger>
      <PopoverPopup
        tooltipStyle
        side="bottom"
        sideOffset={6}
        align="center"
        className="pointer-events-none select-none"
      >
        {label}
      </PopoverPopup>
    </Popover>
  );
}

function TerminalPanes({
  layout,
  retainedPanes,
  groupByTerminalId,
  activeGroup,
  onDropPaneBetweenGroups,
  onMovePaneToTab,
  activeTerminalId,
  terminalLabelById,
  resolveLaunchLocation,
  onActiveTerminalChange,
  onCloseTerminal,
  onLayoutChange,
  advancedTypography,
  threadRef,
  threadId,
  onAddTerminalContext,
  visible,
  keybindings,
}: {
  layout: PaneLayout;
  retainedPanes: readonly string[];
  groupByTerminalId: ReadonlyMap<string, ThreadTerminalGroup>;
  activeGroup: ThreadTerminalGroup;
  onDropPaneBetweenGroups: ThreadTerminalDrawerProps["onDropPaneBetweenGroups"];
  onMovePaneToTab: ThreadTerminalDrawerProps["onMovePaneToTab"];
  activeTerminalId: string;
  terminalLabelById: ReadonlyMap<string, string>;
  resolveLaunchLocation: (terminalId: string) => TerminalLaunchLocation;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: CloseTerminal;
  onLayoutChange: (layout: PaneLayout) => void;
  advancedTypography: boolean;
  threadRef: ScopedThreadRef;
  threadId: ThreadId;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  visible: boolean;
  keybindings: ResolvedKeybindingsConfig;
}) {
  const gt = useGT();
  return (
    <PaneSplit
      layout={layout}
      active={activeTerminalId}
      retainedPanes={retainedPanes}
      {...(visible &&
      (activeGroup.terminalIds.length > 1 ||
        (onDropPaneBetweenGroups && groupByTerminalId.size > 1))
        ? {
            reorder: {
              focus: onActiveTerminalChange,
              canDrop: (source, destination) => {
                const group = groupByTerminalId.get(source);
                if (!group) return false;
                if (destination.kind === "tab")
                  return !!onMovePaneToTab && group.terminalIds.length > 1;
                return (
                  group === activeGroup ||
                  (!!onDropPaneBetweenGroups &&
                    (destination.side === "swap" ||
                      activeGroup.terminalIds.length < MAX_PANES_PER_TAB))
                );
              },
              drop: (source, destination) => {
                const group = groupByTerminalId.get(source);
                if (!group) return;
                if (destination.kind === "tab") {
                  onMovePaneToTab?.(group.id, source);
                  return;
                }
                const { target, side } = destination;
                if (group !== activeGroup) {
                  onDropPaneBetweenGroups?.(source, target, side);
                  return;
                }
                const root =
                  side === "swap"
                    ? swapPanes(layout.root, source, target)
                    : movePane(layout.root, source, target, side);
                if (root === layout.root) return;
                onLayoutChange({ ...layout, root });
                onActiveTerminalChange(source);
              },
            },
          }
        : {})}
      onLayoutChange={onLayoutChange}
      renderPane={(terminalId, isShown) => {
        const { cwd, worktreePath, runtimeEnv } = resolveLaunchLocation(terminalId);
        return (
          <div
            data-active-terminal={terminalId === activeTerminalId ? "" : undefined}
            className="h-full"
            onPointerDownCapture={() => {
              if (terminalId !== activeTerminalId) onActiveTerminalChange(terminalId);
            }}
          >
            <TerminalViewport
              advancedTypography={advancedTypography}
              threadRef={threadRef}
              threadId={threadId}
              terminalId={terminalId}
              terminalLabel={terminalLabelById.get(terminalId) ?? gt`Terminal`}
              cwd={cwd}
              {...(worktreePath !== undefined ? { worktreePath } : {})}
              {...(runtimeEnv ? { runtimeEnv } : {})}
              onSessionExited={() => onCloseTerminal(terminalId, threadRef, { exited: true })}
              onAddTerminalContext={onAddTerminalContext}
              visible={visible && isShown}
              keybindings={keybindings}
            />
          </div>
        );
      }}
    />
  );
}

function TerminalSidebarGroup({
  threadRef,
  terminalGroup,
  activeTerminalId,
  showHeader,
  terminalLabelById,
  terminalProgramsById,
  closeShortcutLabel,
  canOperateTerminal,
  onActiveTerminalChange,
  onCloseTerminal,
  onRenameTerminal,
}: {
  threadRef: ScopedThreadRef;
  terminalGroup: ThreadTerminalGroup;
  activeTerminalId: string;
  showHeader: boolean;
  terminalLabelById: ReadonlyMap<string, string>;
  terminalProgramsById: ReadonlyMap<string, TerminalProgramStatus> | undefined;
  closeShortcutLabel: string | undefined;
  canOperateTerminal: boolean;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string) => void;
  onRenameTerminal: ((terminalId: string, name: string) => void) | undefined;
}) {
  const gt = useGT();
  const renamingKey = useTerminalRenameStore((state) => state.key);
  const openTabMenu = async (event: ReactMouseEvent, terminalId: string) => {
    const api = readLocalApi();
    if (!api || !onRenameTerminal) return;
    event.preventDefault();
    const action = await api.contextMenu.show(
      [
        { id: "rename", label: gt`Rename` },
        { id: "close", label: gt`Close` },
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (action === "rename") startTerminalRename(threadRef, terminalId);
    if (action === "close") onCloseTerminal(terminalId);
  };
  const isGroupActive = terminalGroup.terminalIds.includes(activeTerminalId);
  const groupActiveTerminalId = isGroupActive
    ? activeTerminalId
    : (terminalGroup.terminalIds[0] ?? activeTerminalId);
  const terminalCount = terminalGroup.terminalIds.length;
  const isSplitGroup = terminalCount > 1;
  const groupLabel = !isSplitGroup
    ? gt({ context: "terminal group with one terminal" })`Single`
    : terminalGroup.zoomed
      ? gt({ context: "one terminal of a split fills the tab" })`Full size`
      : gt({ context: "terminals that share a tab" })`Split`;
  const GroupIcon = !isSplitGroup
    ? Square
    : terminalGroup.zoomed
      ? Maximize2
      : SquareSplitHorizontal;

  return (
    <div className="pb-0.5">
      {showHeader && (
        <button
          type="button"
          className={`flex h-[22px] w-full cursor-pointer items-center gap-1 rounded px-1.5 text-2xs ${
            isGroupActive
              ? "bg-accent/50 text-foreground"
              : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
          }`}
          onClick={() => onActiveTerminalChange(groupActiveTerminalId)}
        >
          <GroupIcon className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">{groupLabel}</span>
          <span className="text-muted-foreground/70 text-3xs tabular-nums">{terminalCount}</span>
        </button>
      )}

      <div className="flex flex-col gap-0.5">
        {terminalGroup.terminalIds.map((terminalId) => {
          const isActive = terminalId === activeTerminalId;
          const terminalLabel = terminalLabelById.get(terminalId) ?? gt`Terminal`;
          const program = terminalProgramsById?.get(terminalId);
          const closeTerminalLabel =
            isActive && closeShortcutLabel
              ? gt`Close ${{ terminal: terminalLabel }} (${{ shortcut: closeShortcutLabel }})`
              : gt`Close ${{ terminal: terminalLabel }}`;
          return (
            <div
              key={terminalId}
              onContextMenu={(event) => void openTabMenu(event, terminalId)}
              onClick={(event) => {
                if (event.target === event.currentTarget) onActiveTerminalChange(terminalId);
              }}
              className={cn(
                "group/tab flex h-6 w-full cursor-pointer items-center gap-0.5 rounded-md pl-1.5 text-xs",
                isActive
                  ? "bg-accent text-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              {canOperateTerminal ? (
                <PanelTabCloseButton
                  label={closeTerminalLabel}
                  onClick={() => onCloseTerminal(terminalId)}
                  tooltip={closeTerminalLabel}
                >
                  <TerminalProgramIcon status={program} />
                </PanelTabCloseButton>
              ) : (
                <TerminalProgramIcon status={program} />
              )}
              {renamingKey === terminalRenameKey(threadRef, terminalId) ? (
                <TabNameInput
                  label={gt`Terminal name`}
                  name={terminalLabel}
                  className="mr-1 flex-1"
                  onFinish={(name) => {
                    endTerminalRename();
                    if (name !== terminalLabel) onRenameTerminal?.(terminalId, name);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 self-stretch pr-2 text-left"
                  aria-pressed={isActive}
                  data-terminal-drag-name={terminalId}
                  onClick={() => onActiveTerminalChange(terminalId)}
                  onDoubleClick={() => {
                    if (canOperateTerminal && onRenameTerminal) {
                      startTerminalRename(threadRef, terminalId);
                    }
                  }}
                >
                  <TerminalAttentionMark threadRef={threadRef} terminalId={terminalId} />
                  <span className="min-w-0 flex-1 truncate">{terminalLabel}</span>
                  {program?.state === "working" && program.progress !== null ? (
                    <span aria-hidden className="text-3xs text-muted-foreground tabular-nums">
                      {program.progress}%
                    </span>
                  ) : null}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TerminalAttentionMark({
  threadRef,
  terminalId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly terminalId: string;
}) {
  const item = useAttentionItem(threadRef, terminalId);
  const m = useMessages();
  if (!item) return null;
  const label = attentionReasonLabel(item.reason, item.name, m);
  return (
    <SharedTooltipTrigger label={label} render={<span />}>
      <CircleAlertIcon aria-hidden className="size-3.5 text-warning-foreground" />
      <span className="sr-only">{label}</span>
    </SharedTooltipTrigger>
  );
}

export default function ThreadTerminalDrawer({
  mode = "drawer",
  showTerminalSidebar,
  threadRef,
  threadId,
  cwd,
  worktreePath,
  runtimeEnv,
  visible = true,
  height,
  composerHeight = 0,
  terminalIds,
  activeTerminalId,
  terminalGroups,
  activeTerminalGroupId,
  onSplitTerminal,
  onNewTerminal,
  onHideTerminal,
  toggleShortcutLabel,
  splitShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
  onActiveTerminalChange,
  onPaneLayoutChange,
  onDropPaneBetweenGroups,
  onMovePaneToTab,
  onRenameTerminal,
  onCloseTerminal,
  onHeightChange,
  onAddTerminalContext,
  keybindings,
  terminalLabelsById,
  terminalProgramsById,
  terminalLaunchLocationsById,
}: ThreadTerminalDrawerProps) {
  const view = useOwnerWindow();
  const gt = useGT();
  const messages = useMessages();
  const canOperateTerminal = useEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);
  const terminalArea = workspaceAreaProps("terminal", 5, gt`Terminal`);
  const isPanel = mode === "panel";
  const workspace = useWorkspaceRightPanel();
  const workspaceToolbar = isPanel && workspace !== null;
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const drawerRef = useRef<HTMLElement | null>(null);
  const [drawerLayout, setDrawerLayout] = useState(() => readDrawerLayout(null));
  const maxDrawerHeight = resolveTerminalDrawerMaxHeight({ ...drawerLayout, composerHeight });
  const drawerHeight = clampDrawerHeight(height, maxDrawerHeight);
  // A drag only writes the drawer's style; the store hears the height once, at
  // pointerup. The custom property outranks the rendered height while it is set.
  const resizeStateRef = useRef<{
    pointerId: number;
    pointerType: string;
    startY: number;
    startHeight: number;
    height: number;
    drawer: HTMLElement | null;
  } | null>(null);

  const normalizedTerminalIds = (() => {
    const normalizedIds: string[] = [];
    const seen = new Set<string>();
    for (const id of terminalIds) {
      const trimmedId = id.trim();
      if (trimmedId.length === 0 || seen.has(trimmedId)) continue;
      seen.add(trimmedId);
      normalizedIds.push(trimmedId);
    }
    return normalizedIds;
  })();
  const terminalOrder = new Map(normalizedTerminalIds.map((id, index) => [id, index]));
  const groupRank = (group: ThreadTerminalGroup) =>
    Math.min(...group.terminalIds.map((id) => terminalOrder.get(id)!));
  const resolvedTerminalGroups = normalizeTerminalGroups(
    terminalGroups,
    normalizedTerminalIds,
  ).toSorted((left, right) => groupRank(left) - groupRank(right));
  const groupByTerminalId = new Map(
    resolvedTerminalGroups.flatMap((group) => group.terminalIds.map((id) => [id, group] as const)),
  );
  const groupIndexByTerminalId = (() => {
    const next = new Map<string, number>();
    for (const [index, terminalGroup] of resolvedTerminalGroups.entries()) {
      for (const terminalId of terminalGroup.terminalIds) next.set(terminalId, index);
    }
    return next;
  })();
  const terminalLabelById = (() => {
    const next = new Map<string, string>();
    for (const terminalId of normalizedTerminalIds) {
      next.set(
        terminalId,
        terminalLabelsById?.get(terminalId) ?? getTerminalLabel(terminalId, messages),
      );
    }
    return next;
  })();

  const resolvedActiveTerminalId =
    normalizedTerminalIds.length === 0
      ? ""
      : normalizedTerminalIds.includes(activeTerminalId)
        ? activeTerminalId
        : (normalizedTerminalIds[0] ?? "");

  const groupIndexById = resolvedTerminalGroups.findIndex(
    (terminalGroup) => terminalGroup.id === activeTerminalGroupId,
  );
  const resolvedActiveGroupIndex =
    groupIndexById >= 0
      ? groupIndexById
      : (groupIndexByTerminalId.get(resolvedActiveTerminalId) ?? 0);

  const activeTerminalGroup = resolvedTerminalGroups[resolvedActiveGroupIndex];
  const currentPanes = activeTerminalGroup?.terminalIds ?? [];
  const [visitedPanes, setVisitedPanes] = useState(currentPanes);
  const retainedPanes = [...new Set([...visitedPanes, ...currentPanes])].filter((id) =>
    terminalOrder.has(id),
  );
  if (
    retainedPanes.length !== visitedPanes.length ||
    retainedPanes.some((id, index) => id !== visitedPanes[index])
  )
    setVisitedPanes(retainedPanes);
  const onlyTerminalLabel = terminalLabelById.get(resolvedActiveTerminalId) ?? "";
  const isRenamingOnlyTerminal =
    useTerminalRenameStore((state) => state.key) ===
    terminalRenameKey(threadRef, resolvedActiveTerminalId);
  const hasTerminalSidebar = showTerminalSidebar ?? normalizedTerminalIds.length > 1;
  const showGroupHeaders =
    resolvedTerminalGroups.length > 1 ||
    resolvedTerminalGroups.some((terminalGroup) => terminalGroup.terminalIds.length > 1);
  const resolveTerminalLaunchLocation = (terminalId: string): TerminalLaunchLocation =>
    terminalLaunchLocationsById?.get(terminalId) ?? {
      cwd,
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(runtimeEnv ? { runtimeEnv } : {}),
    };
  const splitTerminalActionLabel = splitShortcutLabel
    ? gt`Split Terminal (${{ shortcut: splitShortcutLabel }})`
    : gt`Split Terminal`;
  const newTerminalActionLabel = newShortcutLabel
    ? gt`New Terminal (${{ shortcut: newShortcutLabel }})`
    : gt`New Terminal`;
  const closeTerminalActionLabel = closeShortcutLabel
    ? gt`Close Terminal (${{ shortcut: closeShortcutLabel }})`
    : gt`Close Terminal`;
  const hideTerminalButton = onHideTerminal && (
    <TerminalActionButton
      className={
        hasTerminalSidebar
          ? "inline-flex h-full items-center border-l border-border/70 px-1 text-foreground/90 transition-colors hover:bg-accent/70"
          : "p-1 text-foreground/90 transition-colors hover:bg-accent"
      }
      onClick={onHideTerminal}
      label={
        toggleShortcutLabel
          ? gt`Hide Terminal (${{ shortcut: toggleShortcutLabel }})`
          : gt`Hide Terminal`
      }
    >
      <X className="size-3.25" />
    </TerminalActionButton>
  );
  const onSplitTerminalAction = () => {
    if (canOperateTerminal) onSplitTerminal();
  };
  const onNewTerminalAction = () => {
    if (!canOperateTerminal) return;
    onNewTerminal();
  };
  const confirmCloseTerminal = (terminalId: string) => {
    if (!canOperateTerminal) return;
    const label = terminalLabelById.get(terminalId) ?? getTerminalLabel(terminalId, messages);
    const canStopProgram = canCloseStopProgram(threadRef, [terminalId]);
    void confirmTerminalClose([label], view, canStopProgram).then((confirmed) => {
      if (confirmed && readEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope)) {
        onCloseTerminal(terminalId, threadRef);
      }
    });
  };

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeStateRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startY: event.clientY,
      startHeight: drawerHeight,
      height: drawerHeight,
      drawer: event.currentTarget.parentElement,
    };
  };

  const handleResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const resizeState = resizeStateRef.current;
    if (!resizeState || !isPressMove(resizeState, event)) return;
    event.preventDefault();
    const clampedHeight = clampDrawerHeight(
      resizeState.startHeight + (resizeState.startY - event.clientY),
      maxDrawerHeight,
    );
    if (clampedHeight === resizeState.height) {
      return;
    }
    resizeState.height = clampedHeight;
    resizeState.drawer?.style.setProperty(DRAG_HEIGHT_PROPERTY, `${clampedHeight}px`);
  };

  const handleResizePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const resizeState = resizeStateRef.current;
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    resizeStateRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeState.drawer?.style.removeProperty(DRAG_HEIGHT_PROPERTY);
    // A drag that ends where it started keeps the stored preference, which may
    // be taller than the capped height the drag started from.
    if (resizeState.height === resizeState.startHeight || resizeState.height === height) return;
    onHeightChange(resizeState.height);
  };

  const drawerLayoutRef = useRef(drawerLayout);
  const updateDrawerLayout = useEffectEvent(
    (column: HTMLElement | null, source: "window" | "column") => {
      const layout = readDrawerLayout(column);
      const previous = drawerLayoutRef.current;
      const heightBudgetChanged =
        layout.viewportHeight !== previous.viewportHeight ||
        layout.chatColumnHeight !== previous.chatColumnHeight ||
        layout.headerHeight !== previous.headerHeight;
      // The column also reports width-only changes, such as every frame of a
      // right panel drag; the surface refits itself for those.
      if (!heightBudgetChanged && source === "column") return;
      drawerLayoutRef.current = layout;
      const resizeState = resizeStateRef.current;
      if (resizeState) {
        const liveHeight = clampDrawerHeight(
          resizeState.height,
          resolveTerminalDrawerMaxHeight({ ...layout, composerHeight }),
        );
        if (liveHeight !== resizeState.height) {
          resizeState.height = liveHeight;
          resizeState.drawer?.style.setProperty(DRAG_HEIGHT_PROPERTY, `${liveHeight}px`);
        }
      }
      if (heightBudgetChanged) setDrawerLayout(layout);
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the drawer before visible paint and observes window and chat column resizes while visible
  useLayoutEffect(() => {
    if (!visible) {
      return;
    }
    // The column and window may have resized while the drawer was hidden and
    // not listening, so measure before the first visible paint.
    const column = isPanel ? null : chatColumnOf(drawerRef.current);
    const onWindowResize = () => updateDrawerLayout(column, "window");
    onWindowResize();
    const header = column?.querySelector<HTMLElement>("[data-chat-header]");
    const stopObserving = column
      ? observeResize(header ? [column, header] : column, () =>
          updateDrawerLayout(column, "column"),
        )
      : undefined;
    view.addEventListener("resize", onWindowResize);
    return () => {
      stopObserving?.();
      view.removeEventListener("resize", onWindowResize);
    };
  }, [isPanel, visible, view]);

  const resizeHandle = isPanel ? null : (
    <div
      className="absolute inset-x-0 top-0 z-20 h-1.5 cursor-row-resize touch-none any-pointer-coarse:h-4"
      onPointerDown={handleResizePointerDown}
      onPointerMove={handleResizePointerMove}
      onPointerUp={handleResizePointerEnd}
      onPointerCancel={handleResizePointerEnd}
      onLostPointerCapture={handleResizePointerEnd}
    />
  );

  const drawerClassName = cn(
    "group/terminal-drawer relative flex min-w-0 flex-col overflow-hidden bg-background",
    isPanel ? "h-full flex-1" : "z-45 shrink-0 border-t border-foreground/17",
  );

  if (normalizedTerminalIds.length === 0) {
    return (
      <aside
        ref={drawerRef}
        {...(!isPanel && visible ? terminalArea : {})}
        data-thread-terminal-drawer
        data-terminal-owner={isPanel ? "right-panel" : "drawer"}
        className={drawerClassName}
        style={isPanel ? undefined : { height: `var(${DRAG_HEIGHT_PROPERTY}, ${drawerHeight}px)` }}
      >
        {resizeHandle}
        {hideTerminalButton && (
          <FloatingTerminalToolbar>{hideTerminalButton}</FloatingTerminalToolbar>
        )}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-6 text-center text-sm text-muted-foreground">
          <p>
            <T>No terminal sessions for this thread yet.</T>
          </p>
          <Button
            size="xs"
            variant="outline"
            onClick={onNewTerminalAction}
            disabled={!canOperateTerminal}
          >
            {newTerminalActionLabel}
          </Button>
        </div>
      </aside>
    );
  }

  const toolbar = (
    <>
      {!hasTerminalSidebar && isRenamingOnlyTerminal ? (
        <TabNameInput
          label={gt`Terminal name`}
          name={onlyTerminalLabel}
          className="mx-1 w-40 text-xs"
          onFinish={(name) => {
            endTerminalRename();
            if (name !== onlyTerminalLabel) onRenameTerminal?.(resolvedActiveTerminalId, name);
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) {
                focusTerminal(threadRef, resolvedActiveTerminalId);
              }
            });
          }}
        />
      ) : null}
      <TerminalActionButton
        disabled={!canOperateTerminal}
        className="p-1 text-foreground/90 transition-colors hover:bg-accent"
        onClick={onSplitTerminalAction}
        label={splitTerminalActionLabel}
      >
        <SquareSplitHorizontal className="size-3.25" />
      </TerminalActionButton>
      <TerminalActionButton
        disabled={!canOperateTerminal}
        className="p-1 text-foreground/90 transition-colors hover:bg-accent"
        onClick={onNewTerminalAction}
        label={newTerminalActionLabel}
      >
        <Plus className="size-3.25" />
      </TerminalActionButton>
      <TerminalActionButton
        disabled={!canOperateTerminal}
        className="p-1 text-foreground/90 transition-colors hover:bg-accent"
        onClick={() => confirmCloseTerminal(resolvedActiveTerminalId)}
        label={closeTerminalActionLabel}
      >
        <Trash2 className="size-3.25" />
      </TerminalActionButton>
      {hideTerminalButton}
    </>
  );

  return (
    <aside
      ref={drawerRef}
      {...(!isPanel && visible ? terminalArea : {})}
      data-thread-terminal-drawer
      data-terminal-owner={isPanel ? "right-panel" : "drawer"}
      className={drawerClassName}
      style={isPanel ? undefined : { height: `var(${DRAG_HEIGHT_PROPERTY}, ${drawerHeight}px)` }}
    >
      {resizeHandle}

      {workspaceToolbar
        ? visible && workspace.paneActionsMount && createPortal(toolbar, workspace.paneActionsMount)
        : !hasTerminalSidebar && <FloatingTerminalToolbar>{toolbar}</FloatingTerminalToolbar>}

      <div className="min-h-0 w-full flex-1">
        <div
          className={cn(
            "flex h-full min-h-0 bg-(--terminal-background)",
            hasTerminalSidebar && "gap-1.5",
          )}
        >
          <div className="min-w-0 flex-1">
            {activeTerminalGroup ? (
              <TerminalPanes
                layout={terminalPaneLayout(activeTerminalGroup)}
                retainedPanes={retainedPanes}
                groupByTerminalId={groupByTerminalId}
                activeGroup={activeTerminalGroup}
                onDropPaneBetweenGroups={onDropPaneBetweenGroups}
                onMovePaneToTab={onMovePaneToTab}
                activeTerminalId={resolvedActiveTerminalId}
                terminalLabelById={terminalLabelById}
                resolveLaunchLocation={resolveTerminalLaunchLocation}
                onActiveTerminalChange={onActiveTerminalChange}
                onCloseTerminal={onCloseTerminal}
                onLayoutChange={(layout) => onPaneLayoutChange(activeTerminalGroup.id, layout)}
                advancedTypography={advancedTypography}
                threadRef={threadRef}
                threadId={threadId}
                onAddTerminalContext={onAddTerminalContext}
                visible={visible}
                keybindings={keybindings}
              />
            ) : null}
          </div>

          {hasTerminalSidebar && (
            <aside
              data-terminal-tab-drop=""
              className="flex w-36 min-w-36 flex-col border border-border/70 bg-muted/10"
            >
              {!workspaceToolbar && (
                <div className="flex h-[22px] items-stretch justify-end border-b border-border/70">
                  <div className="inline-flex h-full items-stretch any-pointer-coarse:relative any-pointer-coarse:z-30">
                    {toolbar}
                  </div>
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1">
                {(isPanel && activeTerminalGroup
                  ? [activeTerminalGroup]
                  : resolvedTerminalGroups
                ).map((terminalGroup) => (
                  <TerminalSidebarGroup
                    key={terminalGroup.id}
                    threadRef={threadRef}
                    terminalGroup={terminalGroup}
                    activeTerminalId={resolvedActiveTerminalId}
                    showHeader={showGroupHeaders}
                    terminalLabelById={terminalLabelById}
                    terminalProgramsById={terminalProgramsById}
                    closeShortcutLabel={closeShortcutLabel}
                    canOperateTerminal={canOperateTerminal}
                    onActiveTerminalChange={onActiveTerminalChange}
                    onCloseTerminal={confirmCloseTerminal}
                    onRenameTerminal={onRenameTerminal}
                  />
                ))}
              </div>
            </aside>
          )}
        </div>
      </div>
    </aside>
  );
}
