import { describeRequestKind } from "@t3tools/client-runtime/state/thread-requests";
import { shareLocalMutes, workspaceNotificationsMuted } from "../workspace/workspaceTabPreferences";
import {
  attentionItemsAtom,
  chatNeedsAtom,
  type ChatNeed,
  type ChatNeeds,
} from "../state/attention";
import { allGoalsAtom } from "./goal/threadGoals";
import { isGoalOver, type Goal } from "@t3tools/contracts/goal";
import { redactSecrets } from "@t3tools/shared/redactSecrets";
import { sidebarRaceStatusesAtom } from "../state/raceStatuses";
import { attentionReasonLabel, type AttentionReason } from "../state/attention.logic";
import { openAttentionChat } from "../lib/openAttention";
import { showAttentionList } from "./peek/attentionListNavigation";
import { DesktopApprovalCommand, DesktopApprovalDirectory } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { readEnvironmentScope } from "../state/session";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { orchestrationEnvironment } from "../state/orchestration";
import { getMessages, msg, mSource } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import {
  type EnvironmentThreadShell,
  type SubagentRequest,
  presentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { askedOnComputer, firstTextLine } from "@t3tools/client-runtime/state/agent-list";
import {
  createAttentionAlerts,
  type AttentionAlertKind,
} from "@t3tools/client-runtime/state/attention-alerts";
import { isShownUnderParent, subagentRequest } from "@t3tools/client-runtime/state/threads";
import type { AnyRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { alertKinds, alertMode } from "../alertSettings";
import * as Option from "effect/Option";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import { threadIsFocusedInPeek } from "../agentPeekStore";
import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { notificationText } from "../lib/broadcastNotification";
import { isWindowsPlatform } from "../lib/utils";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { environmentSummaries } from "../state/presentation";
import { environmentShell } from "../state/shell";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../state/threads";
import {
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";
import { isThreadPoppedOut, isThreadPopoutFocused } from "../threadPopoutStore";
import { toastManager } from "./ui/toast";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScope,
} from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import { environmentProjects } from "../state/projects";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

const isApprovalCommand = Schema.is(DesktopApprovalCommand);
const isApprovalDirectory = Schema.is(DesktopApprovalDirectory);

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly need: ChatNeed | undefined;
  readonly child: boolean;
  readonly rolledUpRequest: SubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: ThreadListStatus;
  readonly reason: AttentionReason | null;
  readonly goal: Goal | undefined;
}

type AlertNotification = Pick<Notification, "close">;
type ToastId = ReturnType<typeof toastManager.add>;
interface AlertDelivery {
  readonly environmentId: EnvironmentId;
  readonly state: NotificationState;
  readonly thread: EnvironmentThreadShell;
  readonly kind: AttentionAlertKind;
}

const RESTING_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/** No run is working or queued, and no background work holds the last run's completion. */
const isAtRest = (thread: OrchestrationV2ThreadShell) =>
  RESTING_STATUSES.has(thread.status) && (thread.pendingBackgroundTasks ?? []).length === 0;

/** Whether the row shows a run that ended after the one in the older row. A rollback shows an earlier one. */
const hasNewerResult = (older: OrchestrationV2ThreadShell, row: OrchestrationV2ThreadShell) =>
  row.latestRunId !== older.latestRunId &&
  (row.latestRunCompletedAt?.epochMilliseconds ?? -Infinity) >
    (older.latestRunCompletedAt?.epochMilliseconds ?? -Infinity);

/** Stands in for a resting side chat's prior state once a newer result lands. */
const NOTHING_ANNOUNCED: ThreadNotificationObservation = {
  attention: null,
  requestId: null,
  settled: false,
  completedAt: null,
  backgroundWake: false,
};

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  /** Side chats at rest since first seen. Their rows stay underived until a new run shows. */
  readonly restingSideChats: Map<ThreadId, OrchestrationV2ThreadShell>;
  reconnecting: boolean;
  /** What the last look at the chats read. */
  needs?: ChatNeeds;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

/**
 * Turns thread status transitions in every connected environment into sounds, in-app toasts,
 * and desktop notifications, and keeps the dock badge in step with the unread ones.
 */
export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const pending = new Map<
    string,
    {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      notification: AlertNotification;
      visitedAtMs: number;
    }
  >();
  const badged = new Set<string>();
  const approvalLoads = new Map<string, () => void>();
  const releaseApproval = (key: string) => {
    approvalLoads.get(key)?.();
    approvalLoads.delete(key);
  };
  const refreshRemaining = new WeakMap<
    AlertNotification,
    (withdraw: (key: string) => boolean) => void
  >();
  const macDesktop = window.desktopBridge?.getClientPlatform() === "darwin";
  let attentionCount: number | null = null;
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  const sharedMutes = new Set<string>();
  let notificationSequence = 0;
  let scopedProjectKeys: ReadonlySet<string> | null = null;
  const inProjectScope = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) =>
    !useUiStateStore.getState().sidebarExcludedEnvironmentIds.includes(environmentId) &&
    (scopedProjectKeys === null || scopedProjectKeys.has(`${environmentId}:${thread.projectId}`));

  const activeThread = () =>
    (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
  /** The thread in the open tab of the route thread's panel. */
  const activePanelThreadId = (byThreadKey = useRightPanelStore.getState().byThreadKey) => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return null;
    const activeRef = { environmentId, threadId };
    if (isThreadPoppedOut(activeRef)) return null;
    const surface = selectActiveRightPanelSurface(byThreadKey, activeRef);
    return surface?.kind === "thread" ? surface.threadId : null;
  };
  /** Whether the main window shows the thread: on its own route, or a side chat as the open panel tab. */
  const isOnScreen = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const active = activeThread();
    if (active.environmentId !== environmentId || active.threadId === undefined) return false;
    if (active.threadId === thread.id) return true;
    return thread.lineage.sideChat === true && activePanelThreadId() === thread.id;
  };
  const visitedAtMs = (thread: EnvironmentThreadShell) =>
    thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : Number.NEGATIVE_INFINITY;
  const forgetNotification = (notification: AlertNotification) => {
    const count = badged.size;
    for (const [tag, entry] of pending) {
      if (entry.notification !== notification) continue;
      pending.delete(tag);
      badged.delete(tag);
    }
    if (count !== badged.size && !macDesktop) setNotificationBadge(badged.size);
  };
  const closeNotification = (notification: AlertNotification) => {
    forgetNotification(notification);
    notification.close();
  };
  const trackNotification = (
    environmentId: EnvironmentId,
    thread: EnvironmentThreadShell,
    notification: AlertNotification,
  ) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    const previous = pending.get(tag);
    if (previous) closeNotification(previous.notification);
    pending.set(tag, {
      environmentId,
      threadId: thread.id,
      notification,
      visitedAtMs: visitedAtMs(thread),
    });
    badged.add(tag);
    if (!macDesktop) setNotificationBadge(badged.size);
  };
  const closeVisitedPending = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    const entry = pending.get(tag);
    if (entry === undefined || !(visitedAtMs(thread) > entry.visitedAtMs)) return;
    // Refocusing the already-open thread also marks it visited.
    if (macDesktop) {
      if (
        (document.hasFocus() && isOnScreen(environmentId, thread)) ||
        isThreadPopoutFocused(entry)
      )
        return;
    }
    closeNotification(entry.notification);
  };
  // Toast ids by thread key, so hiding or opening a thread, or removing its environment, closes them.
  const openToasts = new Map<string, Array<ToastId>>();
  const forgetToast = (key: string, toastId: ToastId) => {
    const remaining = (openToasts.get(key) ?? []).filter((id) => id !== toastId);
    if (remaining.length === 0) openToasts.delete(key);
    else openToasts.set(key, remaining);
  };
  const refreshToast = new Map<ToastId, (withdraw: (key: string) => boolean) => void>();
  const closeToasts = (shouldClose: (key: string) => boolean, keepRemaining = false) => {
    const matching = new Set<ToastId>();
    for (const [key, toastIds] of openToasts) {
      if (shouldClose(key)) for (const toastId of toastIds) matching.add(toastId);
    }
    for (const toastId of matching) {
      for (const key of openToasts.keys()) forgetToast(key, toastId);
      const refresh = refreshToast.get(toastId);
      refreshToast.delete(toastId);
      toastManager.close(toastId);
      if (keepRemaining) refresh?.(shouldClose);
    }
  };
  const closeMatchingNotifications = (
    shouldClose: (key: string) => boolean,
    keepRemaining = false,
  ) => {
    closeToasts(shouldClose, keepRemaining);
    const matching = new Set<AlertNotification>();
    for (const entry of pending.values()) {
      if (shouldClose(threadKey(entry))) matching.add(entry.notification);
    }
    for (const notification of matching) closeNotification(notification);
    if (keepRemaining) {
      for (const notification of matching) refreshRemaining.get(notification)?.(shouldClose);
    }
  };
  const closeThreadNotifications = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const opened = threadKey({ environmentId, threadId });
    closeToasts((key) => key === opened, true);
    if (macDesktop) {
      const tag = threadNotificationTag(environmentId, threadId);
      const entry = pending.get(tag);
      if (entry && !badged.has(tag)) {
        closeNotification(entry.notification);
      }
    }
  };
  const closePanelThreadNotifications = () => {
    const { environmentId } = activeThread();
    const threadId = activePanelThreadId();
    if (environmentId === undefined || threadId === null) return;
    closeThreadNotifications(environmentId, threadId);
  };
  const closeOpenedThreadNotifications = () => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return;
    closeThreadNotifications(environmentId, threadId);
    closePanelThreadNotifications();
  };
  // A notification shown before the tag filter turned on must not stay on screen. While hiding,
  // one whose thread left the live list (archived) cannot be judged, so it closes too.
  const closeHiddenPending = () => {
    const hidden = registry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const live = registry.get(environmentThreadShells.anyEnvironmentHidingAtom)
      ? new Set(registry.get(environmentThreadShells.threadRefsAtom).map(threadKey))
      : null;
    const shouldClose = (key: string) => {
      const ref = parseThreadKey(key);
      const state = watched.get(ref.environmentId)?.previous.get(ref.threadId);
      return (
        hidden.has(key) ||
        (live !== null && !live.has(key)) ||
        (scopedProjectKeys !== null && (!state || !inProjectScope(ref.environmentId, state.thread)))
      );
    };
    closeMatchingNotifications(shouldClose);
  };
  const clearBadge = () => {
    badged.clear();
    if (!macDesktop) setNotificationBadge(0);
  };
  const clearPending = () => {
    for (const { notification } of pending.values()) closeNotification(notification);
    clearBadge();
  };
  // macOS can focus T3 before Notification Center finishes delivery. Withdrawing then
  // leaves an empty banner with no click target. Let the user open or dismiss it.
  const clearOnFocus = macDesktop ? clearBadge : clearPending;

  const present = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
    m: MessageResolver,
    group: readonly AlertDelivery[],
    clash = false,
  ) => {
    const { thread, status, reason } = state;
    if (
      !inProjectScope(environmentId, thread) ||
      registry
        .get(environmentThreadShells.hiddenThreadKeysAtom)
        .has(threadKey({ environmentId, threadId: thread.id }))
    )
      return;
    const isInApp =
      !clash &&
      getClientSettings().inAppNotificationsEnabled &&
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      // The main window has only a placeholder for a popped-out thread.
      (!isOnScreen(environmentId, thread) ||
        isThreadPoppedOut({ environmentId, threadId: thread.id }));
    const alertKind =
      kind === "completion" ? "done" : reason === "failed" && !clash ? "failed" : "needs-you";
    const mode = alertMode(getClientSettings(), alertKind);
    if (mode === "off") return;
    const grouped = group.length > 1;
    const askedOn = askedOnComputer(status, thread);
    const projects = registry.get(environmentProjects.projectsAtom);
    const projectFor = (id: EnvironmentId, chat: EnvironmentThreadShell) =>
      projects.find((project) => project.environmentId === id && project.id === chat.projectId);
    const project = projectFor(environmentId, thread);
    // A system notification can show on a lock screen, so it names the kind of request only.
    const context = (id: EnvironmentId, chat: EnvironmentThreadShell) => {
      const request = chat.source?.pendingRuntimeRequest;
      const child = request == null ? chat.pendingSubagentAsk : undefined;
      if (!isInApp) {
        const kind = child?.kind ?? request?.kind;
        return [projectFor(id, chat)?.title, child?.title, kind && m(describeRequestKind(kind))]
          .filter(Boolean)
          .join(" · ");
      }
      return [
        projectFor(id, chat)?.title,
        child ? `${child.title}: ${child.summary}` : request?.summary,
        request == null && chat.pendingSubagentRequest == null && chat.runtime?.lastError
          ? firstTextLine(redactSecrets(chat.runtime.lastError))
          : null,
      ]
        .filter(Boolean)
        .join(" · ");
    };
    const title = grouped
      ? m(msg`${{ count: group.length }} chats have updates`)
      : clash
        ? m(msg`${{ name: thread.title }}: Code clash`)
        : kind === "completion"
          ? m(msg`${{ name: thread.title }} completed`)
          : reason === "goal"
            ? m(msg`${{ name: thread.title }}: Goal not reached`)
            : reason === "guest"
              ? m(msg`${{ name: thread.title }}: A guest sent a message`)
              : reason === "choice"
                ? m(msg`${{ name: thread.title }}: Choose a result`)
                : reason !== null
                  ? attentionReasonLabel(reason, thread.title, m, askedOn)
                  : m(msg`${{ name: thread.title }} needs input`);
    const threadRef = { environmentId, threadId: thread.id };
    const description = grouped
      ? group
          .map(({ environmentId: id, thread: chat }) =>
            [chat.title, context(id, chat)].filter(Boolean).join(" · "),
          )
          .join("\n")
      : [askedOn === undefined ? null : thread.title, context(environmentId, thread)]
          .filter(Boolean)
          .join(" · ");
    const openThread = () => {
      if (grouped) {
        window.focus();
        void window.desktopBridge?.revealWindow?.().catch(() => undefined);
        showAttentionList();
      } else void openAttentionChat(router, threadRef, thread);
    };
    const refresh = (withdraw: (key: string) => boolean) => {
      const remaining = group.filter(({ environmentId, thread, state, kind }) => {
        const current = watched.get(environmentId)?.previous.get(thread.id);
        return (
          !withdraw(threadKey({ environmentId, threadId: thread.id })) &&
          current !== undefined &&
          current.attention === state.attention &&
          current.completedAt === state.completedAt &&
          isEligible(environmentId, current, kind)
        );
      });
      const first = remaining[0];
      if (first)
        present(
          first.environmentId,
          first.state,
          first.kind === "done" ? "completion" : "input",
          m,
          remaining,
        );
    };
    if (isInApp) {
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => {
          refreshToast.delete(toastId);
          for (const member of group)
            forgetToast(
              threadKey({ environmentId: member.environmentId, threadId: member.thread.id }),
              toastId,
            );
        },
        type: kind === "completion" ? "success" : reason === "failed" ? "error" : "warning",
        title,
        description,
        data: {
          hideCopyButton: true,
          leadingIcon:
            kind === "completion" ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : reason === "permission" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : reason === "limit" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : reason === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: grouped ? m(msg("Open alerts")) : m(msg("Open chat")),
          onClick: () => {
            toastManager.close(toastId);
            openThread();
          },
        },
      });
      if (group.length > 1) refreshToast.set(toastId, refresh);
      for (const member of group) {
        const key = threadKey({ environmentId: member.environmentId, threadId: member.thread.id });
        openToasts.set(key, [...(openToasts.get(key) ?? []), toastId]);
      }
      return;
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const desktop = window.desktopBridge;
    const showStandard = () => {
      if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
      const windows = isWindowsPlatform(navigator.platform);
      const tag = threadNotificationTag(environmentId, thread.id);
      try {
        const notification = new Notification(notificationText(title), {
          body: description && notificationText(description),
          // Closing the previous banner must not withdraw its replacement with the same native ID.
          tag: windows || macDesktop ? `${tag}-${(notificationSequence += 1)}` : tag,
          silent: true,
          // Windows drops clicks after a toast moves into Notification Center.
          requireInteraction: kind === "completion" && windows,
        });
        for (const member of group) {
          trackNotification(member.environmentId, member.thread, notification);
        }
        refreshRemaining.set(notification, refresh);
        notification.addEventListener("close", () => forgetNotification(notification));
        notification.addEventListener("click", () => {
          closeNotification(notification);
          openThread();
        });
      } catch {
        // Some browsers expose Notification but reject desktop presentation.
      }
    };
    const requestId = state.raw.pendingRuntimeRequest?.id;
    if (
      !desktop?.showApprovalNotification ||
      group.length !== 1 ||
      status !== "approval" ||
      requestId === undefined ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      showStandard();
      return;
    }
    const requests = environmentThreadDetails.pendingRequestsAtom(threadRef);
    const currentApproval = () =>
      registry.get(requests)?.approvals.find((item) => item.requestId === requestId);
    const approval = currentApproval();
    const command = approval?.command;
    if (
      !approval ||
      approval.requestKind !== "command" ||
      !command ||
      approval.responseCapability !== "live" ||
      approval.reason ||
      approval.fullAccessOverride ||
      approval.appName ||
      approval.pushHooks ||
      !isApprovalCommand(command.text) ||
      // Nobody approves a command with a hidden part. The chat shows that one.
      notificationText(command.text) !== command.text ||
      !isApprovalDirectory(command.cwd) ||
      (approval.options &&
        !["accept", "decline"].every((decision) =>
          approval.options?.some(
            (option) => option.decision === decision && !option.warning && !option.scope,
          ),
        ))
    ) {
      showStandard();
      return;
    }

    const identities = registry.get(environmentSummaries.identitiesAtom);
    const computer =
      registry.get(environmentSummaries.environmentIdsAtom).length > 1
        ? (identities.find((identity) => identity.environmentId === environmentId)?.label ??
          environmentId)
        : null;
    const id = `${threadNotificationTag(environmentId, thread.id)}-${(notificationSequence += 1)}`;
    const shown = JSON.stringify(approval);
    let closed = false;
    const stopWatching = registry.subscribe(requests, () => {
      if (JSON.stringify(currentApproval()) !== shown) closeNotification(notification);
    });
    const notification: AlertNotification = {
      close: () => {
        if (closed) return;
        closed = true;
        stopWatching();
        void desktop.closeApprovalNotification?.(id).catch(() => undefined);
      },
    };
    trackNotification(environmentId, thread, notification);
    const unavailable = () => {
      if (closed) return;
      closeNotification(notification);
      const current = watched.get(environmentId)?.previous.get(thread.id);
      if (
        current &&
        current.attention === state.attention &&
        isEligible(environmentId, current, alertKind)
      ) {
        showStandard();
      }
    };
    void desktop
      .showApprovalNotification({
        id,
        title: notificationText(computer ? `${title} · ${computer}` : title),
        body: command.text,
        ...(project ? { project: notificationText(project.title) } : {}),
        directory: notificationText(command.cwd),
        approveLabel: m(msg({ context: "verb, response to an approval request" })`Approve`),
        denyLabel: m(msg("Deny")),
      })
      .then((result) => {
        if (closed) return;
        if (result === "unavailable") {
          unavailable();
          return;
        }
        const entry = watched.get(environmentId);
        const valid =
          !entry?.reconnecting &&
          entry?.previous.get(thread.id)?.attention === state.attention &&
          JSON.stringify(currentApproval()) === shown &&
          readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
        closeNotification(notification);
        if (result === "open") openThread();
        if ((result === "accept" || result === "decline") && valid) {
          void runAtomCommand(registry, threadEnvironment.respondToApproval, {
            environmentId,
            input: { threadId: thread.id, requestId, decision: result },
          }).then((response) => {
            if (response._tag === "Failure") openThread();
          });
        }
      }, unavailable);
  };

  const isWatched = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const ref = { environmentId, threadId: thread.id };
    return (
      isThreadPopoutFocused(ref) ||
      threadIsFocusedInPeek(ref) ||
      (document.visibilityState === "visible" &&
        document.hasFocus() &&
        isOnScreen(environmentId, thread) &&
        !isThreadPoppedOut(ref))
    );
  };

  const alerts = createAttentionAlerts((batch) => {
    const release = batch.flatMap(({ key }) => {
      const stop = approvalLoads.get(key);
      approvalLoads.delete(key);
      return stop ? [stop] : [];
    });
    void getMessages()
      .then((m) => {
        const visible = batch.flatMap(({ key, kind }) => {
          const { environmentId, threadId } = parseThreadKey(key);
          const state = watched.get(environmentId)?.previous.get(threadId);
          if (!state || !isEligible(environmentId, state, kind)) return [];
          return [{ environmentId, state, thread: state.thread, kind }];
        });
        if (visible.length === 0) return;
        const sound = visible.find(({ kind }) => alertMode(getClientSettings(), kind) === "sound");
        if (sound) {
          const tone =
            sound.kind === "done" ? "completion" : sound.kind === "failed" ? "failed" : "input";
          void playNotificationSound(tone, () =>
            isEligible(sound.environmentId, sound.state, sound.kind),
          );
        }
        const needsYou = new Set(
          registry
            .get(attentionItemsAtom)
            .filter((item) => item.kind === "chat")
            .map(({ ref }) => threadKey(ref)),
        );
        const group: AlertDelivery[] = [];
        for (const delivery of visible) {
          const { environmentId, state, thread, kind } = delivery;
          if (
            !state.child &&
            kind !== "done" &&
            needsYou.has(threadKey({ environmentId, threadId: thread.id }))
          ) {
            group.push(delivery);
          } else {
            present(environmentId, state, kind === "done" ? "completion" : "input", m, [delivery]);
          }
        }
        const lead = group[0];
        if (lead) present(lead.environmentId, lead.state, "input", m, group);
      })
      .finally(() => {
        for (const stop of release) stop();
      });
  });

  const isEligible = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: AttentionAlertKind,
  ) =>
    !watched.get(environmentId)?.reconnecting &&
    !workspaceNotificationsMuted(
      { environmentId, threadId: state.thread.id },
      undefined,
      (id) => watched.get(environmentId)?.previous.get(id)?.raw,
    ) &&
    state.thread.archivedAt === null &&
    (kind === "done"
      ? state.settled
      : state.attention !== null && (state.reason === "failed") === (kind === "failed")) &&
    alertMode(getClientSettings(), kind) !== "off" &&
    inProjectScope(environmentId, state.thread) &&
    !registry
      .get(environmentThreadShells.hiddenThreadKeysAtom)
      .has(threadKey({ environmentId, threadId: state.thread.id })) &&
    !isWatched(environmentId, state.thread);

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
    hadLiveSnapshot: boolean,
  ) => {
    if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      shareLocalMutes(environmentId, threads, (threadId) => {
        const key = threadKey({ environmentId, threadId });
        if (sharedMutes.has(key)) return;
        sharedMutes.add(key);
        void runAtomCommand(registry, threadEnvironment.updateMetadata, {
          environmentId,
          input: { threadId, muted: true },
        });
      });
    }
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    const rolledUpRequests = registry.get(
      environmentThreadShells.rolledUpAlertRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const needs = registry.get(chatNeedsAtom(environmentId));
    entry.needs = needs;
    const changed: Array<[ThreadNotificationObservation | undefined, NotificationState]> = [];
    const withdrawn = new Set<string>();
    let restingCount = 0;
    for (const rawThread of threads) {
      const sideChat = rawThread.lineage.sideChat === true;
      const child =
        !sideChat &&
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        );
      const prior = previous.get(rawThread.id);
      let newResult = false;
      if (sideChat && prior === undefined) {
        const resting = entry.restingSideChats.get(rawThread.id);
        newResult = resting !== undefined && hasNewerResult(resting, rawThread);
        if (!newResult && isAtRest(rawThread)) {
          entry.restingSideChats.set(rawThread.id, rawThread);
          restingCount += 1;
          continue;
        }
        entry.restingSideChats.delete(rawThread.id);
      }
      const rolledUpRequest = rolledUpRequests.get(rawThread.id) ?? null;
      const ref = { environmentId, threadId: rawThread.id };
      const need = needs.byId.get(rawThread.id);
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.child === child &&
        prior.rolledUpRequest === rolledUpRequest &&
        prior.need === need
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const ownsChildRequest =
        child && rawThread.pendingRuntimeRequest !== null && subagentRequest(rawThread) !== null;
      const thread = presentThreadShell(
        environmentId,
        rawThread,
        ownsChildRequest ? null : rolledUpRequest,
      );
      // A waiting guest must not hide a side chat's result, or answering them announces it again.
      const status = resolveThreadListStatus({
        ...thread,
        connectionPhase: "connected",
        ...(sideChat ? { pendingGuestMessageCount: 0 } : {}),
      });
      const { reason = null, goal, told } = need ?? {};
      const needsAttention = reason !== null;
      const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : goal !== undefined
          ? `goal:${goal.goalId}`
          : requestId !== null
            ? `${status}:${requestId}`
            : `${thread.latestRun?.runId ?? ""}:${reason}`;
      // A goal or a comparison that was over when this window first heard of it is no news.
      const heardLate =
        // The chat above already said so, and may be gone since.
        told === "alert" ||
        (prior?.need?.told !== undefined && prior.raw === rawThread) ||
        (reason === "goal" && !startedGoals.has(goal?.goalId ?? "")) ||
        (reason === "choice" && !startedRaces.has(scopedThreadKey(ref)));
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      // A run that ended on blocked tool calls asks for the user, so it is not also done.
      const settled =
        !child && completed && !needsAttention && !monitorHoldsWakeCompletion(rawThread);
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state = {
        raw: rawThread,
        need,
        child,
        rolledUpRequest,
        thread,
        status,
        reason,
        goal,
        attention,
        requestId,
        settled,
        // What a plan or a blocked call asks for replaces the news that the run is done.
        completedAt: settled || (needsAttention && completed) ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([heardLate ? state : newResult ? NOTHING_ANNOUNCED : prior, state]);
      if (prior?.attention != null && prior.attention !== attention) {
        const key = threadKey({ environmentId, threadId: thread.id });
        alerts.remove(key);
        releaseApproval(key);
        withdrawn.add(key);
      }
      closeVisitedPending(environmentId, thread);
    }
    if (entry.restingSideChats.size > restingCount) {
      const listed = new Set(threads.map((thread) => thread.id));
      for (const threadId of entry.restingSideChats.keys()) {
        if (!listed.has(threadId)) entry.restingSideChats.delete(threadId);
      }
    }
    entry.reconnecting = false;
    entry.previous = next;
    entry.gate.retain(new Set(next.keys()));
    for (const threadId of previous.keys()) {
      if (next.has(threadId)) continue;
      const key = threadKey({ environmentId, threadId });
      alerts.remove(key);
      releaseApproval(key);
      withdrawn.add(key);
    }
    if (withdrawn.size > 0) closeMatchingNotifications((key) => withdrawn.has(key), true);
    const now = Date.now();
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        allowInitialAttention: hadLiveSnapshot && state.child,
        keepRequestHistory: state.child,
        quiet:
          state.raw.latestRunStopRequested === true ||
          state.raw.latestRunQuiet === true ||
          isGoalOpen(environmentId, state.thread.id) ||
          !inProjectScope(environmentId, state.thread),
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
      });
    }
  };

  const openGoals = new Map<string, string>();
  const startedGoals = new Set<string>();
  const startedRaces = new Set<string>();
  const observeRaces = registry.subscribe(
    sidebarRaceStatusesAtom,
    (statuses) => {
      for (const [key, status] of statuses) if (status === "working") startedRaces.add(key);
    },
    { immediate: true },
  );
  const isGoalOpen = (environmentId: EnvironmentId, threadId: ThreadId) =>
    openGoals.has(scopedThreadKey({ environmentId, threadId }));

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      restingSideChats: new Map(),
      reconnecting: false,
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, kind) => {
        const state = entry.previous.get(threadId);
        if (!state) return;
        const alertKind =
          kind === "completion" ? "done" : state.reason === "failed" ? "failed" : "needs-you";
        if (!isEligible(environmentId, state, alertKind)) return;
        const key = threadKey({ environmentId, threadId });
        if (
          window.desktopBridge?.showApprovalNotification &&
          state.status === "approval" &&
          state.raw.pendingRuntimeRequest?.kind === "command" &&
          !approvalLoads.has(key)
        ) {
          approvalLoads.set(
            key,
            registry.mount(
              environmentThreadDetails.pendingRequestsAtom({
                environmentId,
                threadId,
              }),
            ),
          );
        }
        alerts.add(key, alertKind, () => {
          const current = entry.previous.get(threadId);
          const eligible =
            watched.get(environmentId) === entry &&
            current !== undefined &&
            current.attention === state.attention &&
            (alertKind !== "done" || current.completedAt === state.completedAt) &&
            isEligible(environmentId, current, alertKind);
          if (!eligible) releaseApproval(key);
          return eligible;
        });
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        const nextThreads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (nextThreads !== null) {
          // Cursor and project events keep the thread snapshot. Requests and delegated
          // visibility are subscribed separately, so changes there still get observed.
          if (threads === nextThreads) return;
          const hadLiveSnapshot = threads !== null;
          threads = nextThreads;
          observeThreads(environmentId, entry, threads, hadLiveSnapshot);
          return;
        }
        // Clear the comparison on disconnect so a reconnect observes even the same rows.
        threads = null;
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads, false);
    };
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.rolledUpAlertRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    // Goals, comparisons and the end of a snooze change what a chat needs without a new row.
    const unsubscribeNeeds = registry.subscribe(chatNeedsAtom(environmentId), (needs) => {
      if (needs !== entry.needs) reobserve();
    });
    let seenClashes: ReadonlySet<string> | undefined;
    const clashAtom = orchestrationEnvironment.swarm.subscribe({
      environmentId,
      input: { clashesOnly: true },
    });
    const unsubscribeClashes = registry.subscribe(
      clashAtom,
      (result) => {
        if (!AsyncResult.isSuccess(result)) return;
        const previous = seenClashes;
        const clashes = result.value.clashes ?? [];
        seenClashes = new Set(clashes.map(({ id }) => id));
        if (previous === undefined || getClientSettings().notificationMode === "off") return;
        for (const clash of clashes) {
          if (previous.has(clash.id)) continue;
          const state = [...clash.left.threadIds, ...clash.right.threadIds]
            .map((threadId) => entry.previous.get(threadId))
            .find((state) => state !== undefined);
          if (state === undefined) continue;
          void getMessages().then((m) => {
            if (
              watched.get(environmentId) === entry &&
              seenClashes?.has(clash.id) &&
              getClientSettings().notificationMode !== "off"
            ) {
              present(environmentId, state, "input", m, [], true);
            }
          });
        }
      },
      { immediate: true },
    );
    entry.unsubscribe = () => {
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      unsubscribeNeeds();
      unsubscribeClashes();
      entry.gate.clear();
    };
    return entry;
  };

  const syncEnvironments = () => {
    const environmentIds = registry.get(environmentSummaries.environmentIdsAtom);
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
  };

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    closeMatchingNotifications((key) => !activeIds.has(parseThreadKey(key).environmentId));
  };

  // Listeners that only exist for some notification modes, rebuilt when the mode changes.
  let appliedMode: string | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const settings = getClientSettings();
    const modes = alertKinds.map((kind) => alertMode(settings, kind));
    const nextMode = modes.join(":");
    if (nextMode === appliedMode) return;
    appliedMode = nextMode;
    stopModeListeners();
    clearPending();
    const stops: Array<() => void> = [];
    if (modes.some((mode) => mode !== "off")) {
      const unsubscribeBadgeClear = window.desktopBridge?.onNotificationBadgeClear?.(clearOnFocus);
      window.addEventListener("focus", clearOnFocus);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        window.removeEventListener("focus", clearOnFocus);
        clearPending();
      });
    }
    if (modes.includes("sound")) {
      // Electron's default autoplay policy needs no gesture, unlike browsers.
      if (window.desktopBridge) unlockNotificationAudio();
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
      stops.push(() => {
        document.removeEventListener("pointerdown", unlockNotificationAudio);
        document.removeEventListener("keydown", unlockNotificationAudio);
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  const syncProjectScope = () => {
    const settings = selectProjectGroupingSettings(getClientSettings());
    const groups = buildSidebarProjectSnapshots(
      {
        projects: registry.get(environmentProjects.projectsAtom),
        settings,
        groupScratchProjects: true,
        primaryEnvironmentId: registry.get(primaryEnvironmentIdAtom),
        resolveEnvironmentLabel: () => null,
      },
      mSource,
    );
    const scope = resolveSidebarProjectScope({
      groups,
      keys: useUiStateStore.getState().sidebarProjectScopeKeys,
      settings,
    });
    scopedProjectKeys = scope.scopedProjectKeys;
    closeHiddenPending();
  };
  const unsubscribeProjectScope = useUiStateStore.subscribe((state, previous) => {
    if (
      state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys ||
      state.sidebarExcludedEnvironmentIds !== previous.sidebarExcludedEnvironmentIds
    )
      syncProjectScope();
  });
  const unsubscribeProjects = [
    registry.subscribe(environmentProjects.projectsAtom, syncProjectScope),
    registry.subscribe(primaryEnvironmentIdAtom, syncProjectScope),
  ];
  const onSettings = () => {
    syncProjectScope();
    applyMode();
    syncEnvironments();
  };
  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncEnvironments();
    },
  );
  const unsubscribeHidden = [
    registry.subscribe(environmentThreadShells.hiddenThreadKeysAtom, () => {
      closeHiddenPending();
    }),
    registry.subscribe(environmentThreadShells.anyEnvironmentHidingAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.threadRefsAtom, closeHiddenPending),
  ];
  // A turn of a goal is no end; the goal's own end is.
  const unsubscribeGoals = registry.subscribe(
    allGoalsAtom,
    (goals) => {
      for (const [key, goal] of goals) {
        const before = openGoals.get(key);
        if (!isGoalOver(goal.status)) {
          openGoals.set(key, goal.goalId);
          startedGoals.add(goal.goalId);
          continue;
        }
        if (before !== goal.goalId) continue;
        openGoals.delete(key);
        // One that was not reached needs the person, which the chat itself reports.
        if (goal.status === "stopped") continue;
        const ref = parseScopedThreadKey(key);
        if (ref === null) continue;
        const { environmentId } = ref;
        const eligible = () => {
          const state = watched.get(environmentId)?.previous.get(goal.threadId);
          return state !== undefined && isEligible(environmentId, state, "done");
        };
        if (eligible()) alerts.add(threadKey(ref), "done", eligible);
      }
    },
    { immediate: true },
  );
  const unsubscribeAttention = window.desktopBridge
    ? registry.subscribe(
        attentionItemsAtom,
        (items) => {
          const count = items.length;
          if (count === attentionCount) return;
          attentionCount = count;
          void window.desktopBridge?.setAttentionCount?.(count).catch(() => undefined);
        },
        { immediate: true },
      )
    : () => {};
  const unsubscribeRoute = router.subscribe("onResolved", closeOpenedThreadNotifications);
  const unsubscribePanel = useRightPanelStore.subscribe((state, previous) => {
    if (state.byThreadKey === previous.byThreadKey) return;
    if (activePanelThreadId() !== activePanelThreadId(previous.byThreadKey)) {
      closePanelThreadNotifications();
    }
  });
  onSettings();

  return () => {
    unsubscribeSettings();
    unsubscribeProjectScope();
    for (const unsubscribe of unsubscribeProjects) unsubscribe();
    unsubscribeEnvironmentIds();
    for (const unsubscribe of unsubscribeHidden) unsubscribe();
    unsubscribeRoute();
    unsubscribeGoals();
    observeRaces();
    unsubscribeAttention();
    unsubscribePanel();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    alerts.clear();
    for (const key of approvalLoads.keys()) releaseApproval(key);
    stopModeListeners();
    closeToasts(() => true);
  };
}
