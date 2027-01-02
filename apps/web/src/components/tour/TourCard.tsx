import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { T, useGT } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useConnectAgent } from "../../hooks/useConnectAgent";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useThreadCheckpointSummaries, useVisibleThreadShells } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { CHANGED_FILE, SEND, tourMark } from "./features";
import {
  type CardAction,
  findTarget,
  GuideFrame,
  isSearchingInSidebar,
  useSeen,
} from "./GuideFrame";
import { isStepDone, stepBefore, type TourStep } from "./tour.logic";
import {
  askFirst,
  closeTour,
  lastTourStep,
  nextTourStep,
  rememberTourChat,
  tellTour,
  type Tour,
  useTour,
} from "./tourStore";
import { useReadyAgents, useSampleTour } from "./useSampleTour";

/** The first that is in sight is marked. The last one is where the first will come. */
const TARGETS: Partial<Record<TourStep, string>> = {
  ask: SEND,
  changes: `${tourMark("pane-changes")}, ${tourMark("split")}`,
  find: `${tourMark("search")}, ${tourMark("side-menu")}, ${tourMark("pane-back")}`,
};

/** Sees a message sent in the sample, and returns the chat of the first one. */
function useTourChat(tour: Tour) {
  const threads = useVisibleThreadShells().filter(
    ({ environmentId, projectId, latestUserMessageAt }) =>
      environmentId === tour.environmentId &&
      projectId === tour.projectId &&
      latestUserMessageAt !== null,
  );
  const addedId = threads.find(({ id }) => !tour.chats.includes(id))?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sent message arrives as a chat from the server
  useEffect(() => {
    if (addedId === undefined) return;
    if (tour.step === "ask") rememberTourChat(addedId);
    tellTour("sent");
  }, [addedId, tour.step]);
  return threads.find(({ id }) => id === tour.chat) ?? null;
}

/** Whether the page that this step is about is open. */
function usePlace({ step, chat, projectId }: Tour) {
  const route = useThreadRouteTarget();
  const draftId = route?.kind === "draft" ? route.draftId : null;
  const isReadyToSend = useComposerDraftStore(
    (state) =>
      draftId !== null &&
      state.getDraftSession(draftId)?.projectId === projectId &&
      (state.getComposerDraft(draftId)?.prompt ?? "").trim() !== "",
  );
  const isAway =
    step === "changes" && !(route?.kind === "server" && route.threadRef.threadId === chat);
  return { isAway, isReadyToSend, isMissing: isAway || (step === "ask" && !isReadyToSend) };
}

const hasRunEnded = (chat: ReturnType<typeof useTourChat>) =>
  !threadRuntimeIsActive(chat?.runtime) && chat?.latestRun?.completedAt != null;
const waitsForPerson = (chat: ReturnType<typeof useTourChat>) =>
  !hasRunEnded(chat) && (chat?.hasPendingApprovals || chat?.hasPendingUserInput);

const NO_RECORD_MS = 15_000;
/** Whether the server had its time to record what a run changed. */
function useSettled(hasEnded: boolean) {
  const [isSettled, setIsSettled] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only time tells that no record is on its way
  useEffect(() => {
    if (!hasEnded) return;
    const timer = window.setTimeout(() => setIsSettled(true), NO_RECORD_MS);
    return () => {
      window.clearTimeout(timer);
      setIsSettled(false);
    };
  }, [hasEnded]);
  return isSettled;
}

interface Content {
  readonly title: string;
  readonly text: ReactNode;
  readonly actions?: ReadonlyArray<CardAction>;
}

function useContent(
  tour: Tour,
  mark: string | null,
  { isAway, isReadyToSend }: ReturnType<typeof usePlace>,
  chat: ReturnType<typeof useTourChat>,
): Content {
  const gt = useGT();
  const connectAgent = useConnectAgent();
  const hasNoAgent = useReadyAgents(tour.environmentId) === 0;
  const navigate = useNavigate();
  const { openOwnProject, start, playExample } = useSampleTour();
  const route = useThreadRouteTarget();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(tour.environmentId));
  const draftId = route?.kind === "draft" ? route.draftId : null;
  const draftAgent = useComposerDraftStore((state) =>
    draftId === null ? null : (state.getComposerDraft(draftId)?.activeProvider ?? null),
  );
  const chatId = tour.chat;
  const hasEnded = hasRunEnded(chat);
  const isOverdue = useSettled(hasEnded);
  const record = useThreadCheckpointSummaries(
    tour.step === "changes" && chatId !== null ? scopeThreadRef(tour.environmentId, chatId) : null,
  ).findLast(({ runId }) => runId === chat?.latestRun?.runId);
  const playInstead = { label: gt`Play an example instead`, run: () => playExample(tour) };

  switch (tour.step) {
    case "ask": {
      const title = gt`Ask an agent`;
      if (!isReadyToSend) {
        return {
          title,
          text: gt`Press "Open the chat". A message for the agent is ready there.`,
          actions: [{ label: gt`Open the chat`, run: () => start(tour.environmentId) }],
        };
      }
      // The Terminal style has no arrow.
      const hasArrow = mark === "send";
      if (tour.example) {
        return {
          title,
          text: hasArrow
            ? gt`Press the arrow to send this message. A recorded run answers, marked "Example", and it costs nothing.`
            : gt`Click in this field and press Enter to send the message. A recorded run answers, marked "Example", and it costs nothing.`,
        };
      }
      const provider = providers.find(({ instanceId }) => instanceId === draftAgent);
      const agent = provider ? resolveProviderInstanceDisplayName(provider) : gt`Your agent`;
      return {
        title,
        text: hasArrow
          ? gt`Press the arrow to send this message. ${{ agent }} then fixes a small error and uses your own account, about as much as one small task.`
          : gt`Click in this field and press Enter to send the message. ${{ agent }} then fixes a small error and uses your own account, about as much as one small task.`,
        actions: [playInstead],
      };
    }
    case "changes": {
      if (chatId === null) {
        return {
          title: gt`This step needs a chat`,
          text: gt`Press "Ask an agent" first. Then there is a change to look at.`,
          actions: [{ label: gt`Ask an agent`, run: askFirst }],
        };
      }
      const title = gt`See what changed`;
      if (isAway) {
        return {
          title,
          text: gt`Press "Back to the chat". Its changes are shown there.`,
          actions: [
            {
              label: gt`Back to the chat`,
              run: () =>
                navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(scopeThreadRef(tour.environmentId, chatId)),
                }),
            },
          ],
        };
      }
      if (isStepDone(tour)) {
        return {
          title,
          text: gt`Look at the lines: green is new, red is gone. The arrow beside the file name takes the change back.`,
        };
      }
      if (chat?.latestRun?.status === "failed" && !tour.example) {
        return {
          title: gt`The agent could not finish`,
          text: gt`Read in the chat why. Or press "Play an example instead" to see the rest.`,
          actions: [playInstead],
        };
      }
      if (waitsForPerson(chat)) {
        return {
          title: gt`The agent waits for you`,
          text: gt`Read in the chat what it asks, and answer there. Then it works on.`,
        };
      }
      if (!hasEnded) {
        return {
          title: gt`Working…`,
          text: gt`Wait a moment, the agent is still working. The button "Changes" comes here as soon as a file changed.`,
        };
      }
      const hasChanged =
        record !== undefined && (record.files.length > 0 || record.repositories !== undefined);
      const changedNothing =
        mark !== "pane-changes" && !hasChanged && (record?.status === "ready" || isOverdue);
      return {
        title,
        text:
          mark === "pane-changes"
            ? gt`Press "Changes". Green lines are new, red lines are gone.`
            : changedNothing
              ? gt`This chat changed no file. Press the button below to see one that does.`
              : gt`The agent is done. The button "Changes" comes here in a moment.`,
        ...(changedNothing
          ? {
              actions: [tour.example ? { ...playInstead, label: gt`Start again` } : playInstead],
            }
          : {}),
      };
    }
    case "find":
      return {
        title: gt`Find anything`,
        text:
          mark === "side-menu"
            ? gt`Press this button to open the menu. "Search" is at its top.`
            : mark === "pane-back"
              ? gt`Press "Back" to leave the changes. Then you see the button of the menu.`
              : gt`Press "Search" and type what you want, for example "text size". It finds chats, settings and pages of the guide.`,
      };
    case "more":
      return {
        title: gt`That is the short walkthrough`,
        text: gt`Choose what comes next. You find this walkthrough again in Help.`,
        actions: [
          {
            label: gt`See what else Fox can do`,
            run: () => {
              closeTour();
              return navigate({ to: "/walkthrough" });
            },
          },
          { label: gt`New project`, run: () => openOwnProject(tour) },
          {
            label: gt`Open a folder`,
            run: () => {
              closeTour();
              openCommandPalette({
                open: "add-project",
                browseEnvironmentId: tour.environmentId,
              });
            },
          },
          ...(hasNoAgent
            ? [{ label: gt`Connect an agent`, run: () => connectAgent(tour.environmentId) }]
            : []),
        ],
      };
  }
}

/** One step of the walk, beside the real control. */
function TourCard({ tour }: { readonly tour: Tour }) {
  const gt = useGT();
  const card = useRef<HTMLElement>(null);
  const place = usePlace(tour);
  const chat = useTourChat(tour);
  const hasSearched = useRef(false);
  /** Sees in the page what no store tells. */
  const seeFacts = useStableCallback(() => {
    if (findTarget(CHANGED_FILE)) tellTour("changes-shown");
    if (isSearchingInSidebar()) hasSearched.current = true;
    else if (hasSearched.current) tellTour("search-opened");
  });
  const seen = useSeen(
    place.isMissing || (tour.step === "changes" && waitsForPerson(chat))
      ? undefined
      : tour.step === "changes" && isStepDone(tour)
        ? `${CHANGED_FILE}, ${tourMark("pane-changes")}`
        : TARGETS[tour.step],
    card,
    seeFacts,
  );
  const content = useContent(tour, seen?.mark ?? null, place, chat);
  const { removeSample } = useSampleTour();
  const [isRemoving, setIsRemoving] = useState(false);
  const isSearching = useCommandPaletteStore((state) => state.open);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a key or the search field opens it elsewhere in the app
  useEffect(() => {
    if (isSearching) tellTour("search-opened");
  }, [isSearching]);
  const isLast = tour.step === "more";
  return (
    <GuideFrame
      card={card}
      seen={seen}
      label={gt`Walkthrough`}
      count={
        isLast ? null : { number: tour.steps.indexOf(tour.step) + 1, total: tour.steps.length }
      }
      title={content.title}
      text={content.text}
      actions={content.actions ?? []}
      back={
        stepBefore(tour.step, tour.steps) === null
          ? null
          : {
              label: gt({ context: "button, returns to the previous step" })`Back`,
              run: lastTourStep,
            }
      }
      next={
        isLast
          ? null
          : {
              label: gt({ context: "button, goes to the next step of a tour" })`Next`,
              run: nextTourStep,
              isMain: isStepDone(tour),
            }
      }
      leave={
        isLast
          ? { label: gt({ context: "button, closes the dialog" })`Close`, run: closeTour }
          : {
              label: gt({ context: "button, leaves the whole walkthrough" })`Skip`,
              run: () => {
                closeTour();
                toastManager.add({
                  type: "info",
                  title: gt`Walkthrough skipped`,
                  description: gt`You find it again in Help.`,
                });
              },
            }
      }
    >
      {isLast ? (
        <Button
          size="xs"
          variant="ghost-muted"
          className="-ms-2 mt-2"
          disabled={isRemoving}
          onClick={() => {
            setIsRemoving(true);
            void removeSample(tour.environmentId).finally(() => setIsRemoving(false));
          }}
        >
          <T>Remove the sample</T>
        </Button>
      ) : null}
    </GuideFrame>
  );
}

export function OpenTour() {
  const tour = useTour();
  const pathname = useLocation({ select: (location) => location.pathname });
  if (!tour?.isOpen || pathname.startsWith("/welcome")) return null;
  return <TourCard key={`${tour.step}:${tour.part}`} tour={tour} />;
}
