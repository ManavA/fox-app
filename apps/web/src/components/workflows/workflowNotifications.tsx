import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { workflowQuestionKey } from "@t3tools/contracts/workflow";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages, msg } from "gt-react";
import { MessageCircleQuestionIcon } from "lucide-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { getClientSettings } from "../../hooks/useSettings";
import { notificationText } from "../../lib/broadcastNotification";
import { serverEnvironment } from "../../state/server";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { type NewQuestion, newQuestions } from "./workflowNotifications.logic";
import { workflowEnvironmentIdsAtom } from "./useWorkflowEnvironmentIds";

/** Tells the person when a workflow asks them something: they may not have opened its page for days. */
export function startWorkflowNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const subscriptions = new Map<EnvironmentId, () => void>();

  /** Alerts that stay until the person has seen the Workflows page, which says the same. */
  const waiting = new Set<string>();
  const stopRouting = router.subscribe("onResolved", () => {
    if (router.state.location.pathname !== "/workflows") return;
    for (const toastId of waiting) toastManager.close(toastId);
    waiting.clear();
  });

  const present = async (
    environmentId: EnvironmentId,
    { question, text, runTitle, watched }: NewQuestion,
  ) => {
    const m = await getMessages();
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    if (hasNotificationSound(notificationMode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    const open = () =>
      void router.navigate({
        to: "/workflows",
        search: { env: environmentId, run: question.runId },
      });
    const title = watched
      ? m(msg("A page you watch changed"))
      : runTitle === null
        ? m(msg("A workflow has a question"))
        : m(msg`${{ name: runTitle }} has a question`);
    const body = [watched ? runTitle : null, text].filter(Boolean).join(" · ");
    const inFront = document.visibilityState === "visible" && document.hasFocus();
    const canNotify = typeof Notification !== "undefined" && Notification.permission === "granted";
    // The person asked Fox to tell them of a watched page, so it does with alerts off too.
    const onDesktop =
      !inFront && canNotify && (watched || hasDesktopNotifications(notificationMode));
    const inApp = inFront ? watched || inAppNotificationsEnabled : watched && !onDesktop;
    if (inApp && router.state.location.pathname !== "/workflows") {
      const toastId: string = toastManager.add({
        type: "info",
        // It waits for a person who is away.
        ...(watched ? { timeout: 0, onRemove: () => void waiting.delete(toastId) } : {}),
        title,
        description: body,
        data: {
          hideCopyButton: true,
          leadingIcon: (
            <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
          ),
        },
        actionProps: {
          children: m(msg("Open run")),
          onClick: () => {
            toastManager.close(toastId);
            open();
          },
        },
      });
      if (watched) waiting.add(toastId);
    }
    if (!onDesktop) return;
    try {
      const notification = new Notification(notificationText(title), {
        // A lock screen can show this: what a workflow asks stays inside the app.
        body: watched ? notificationText(body) : "",
        tag: `workflow-${workflowQuestionKey(question)}`,
        silent: true,
      });
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        open();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const watch = (environmentId: EnvironmentId) => {
    // Questions already open when the app starts stay in Needs you, without an alert for each.
    let known: ReadonlySet<string> | undefined;
    return registry.subscribe(
      serverEnvironment.workflowsLive({ environmentId, input: {} }),
      (result) => {
        const snapshot = Option.getOrUndefined(AsyncResult.value(result));
        if (snapshot === undefined) return;
        for (const asked of newQuestions(known, snapshot)) void present(environmentId, asked);
        known = new Set(snapshot.questions.map(workflowQuestionKey));
      },
      { immediate: true },
    );
  };

  const stop = registry.subscribe(
    workflowEnvironmentIdsAtom,
    (ids) => {
      for (const [id, unsubscribe] of subscriptions) {
        if (ids.includes(id)) continue;
        unsubscribe();
        subscriptions.delete(id);
      }
      for (const id of ids) if (!subscriptions.has(id)) subscriptions.set(id, watch(id));
    },
    { immediate: true },
  );
  return () => {
    stop();
    stopRouting();
    for (const unsubscribe of subscriptions.values()) unsubscribe();
    subscriptions.clear();
  };
}
