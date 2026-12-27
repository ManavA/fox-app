import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowQuestion } from "@t3tools/contracts/workflow";
import { workflowQuestionKey } from "@t3tools/contracts/workflow";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages, msg } from "gt-react";
import { MessageCircleQuestionIcon } from "lucide-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { getClientSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { newQuestions } from "./workflowNotifications.logic";
import { workflowEnvironmentIdsAtom } from "./useWorkflowEnvironmentIds";

/** Tells the person when a workflow asks them something: they may not have opened its page for days. */
export function startWorkflowNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const watched = new Map<EnvironmentId, () => void>();

  const present = async (
    environmentId: EnvironmentId,
    question: WorkflowQuestion,
    body: string,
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
    const title = m(msg("A workflow has a question"));
    if (document.visibilityState === "visible" && document.hasFocus()) {
      if (!inAppNotificationsEnabled || router.state.location.pathname === "/workflows") return;
      const toastId = toastManager.add({
        type: "info",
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
      return;
    }
    if (
      !hasDesktopNotifications(notificationMode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, {
        body,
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
        for (const { question, text } of newQuestions(known, snapshot)) {
          void present(environmentId, question, text);
        }
        known = new Set(snapshot.questions.map(workflowQuestionKey));
      },
      { immediate: true },
    );
  };

  const stop = registry.subscribe(
    workflowEnvironmentIdsAtom,
    (ids) => {
      for (const [id, unsubscribe] of watched) {
        if (ids.includes(id)) continue;
        unsubscribe();
        watched.delete(id);
      }
      for (const id of ids) if (!watched.has(id)) watched.set(id, watch(id));
    },
    { immediate: true },
  );
  return () => {
    stop();
    for (const unsubscribe of watched.values()) unsubscribe();
    watched.clear();
  };
}
