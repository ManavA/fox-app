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
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "../../keybindings";
import { useVisibleThreadShells } from "../../state/entities";
import { primaryServerKeybindingsAtom, providersIgnoringCheckedAtAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { usePermissionChoice } from "../onboarding/steps/PermissionChoice";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { COMPOSER, tourMark } from "./features";
import { type CardAction, findTarget, GuideFrame, useSeen } from "./GuideFrame";
import { type Box, isStepDone, type TourStep } from "./tour.logic";
import {
  askFirst,
  closeTour,
  nextTourStep,
  rememberTourChat,
  tellTour,
  type Tour,
  useTour,
} from "./tourStore";
import { useReadyAgents, useSampleTour } from "./useSampleTour";

const TARGETS: Partial<Record<TourStep, string>> = {
  ask: COMPOSER,
  changes: tourMark("pane-changes"),
};

const seeChanges = () => {
  if (findTarget(tourMark("undo"))) tellTour("changes-shown");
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

const CHANGES_ARRIVE_MS = 3_000;
/** The changes of a run arrive a moment after its end. */
function useSettled(hasEnded: boolean) {
  const [isSettled, setIsSettled] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only time tells that no change is on its way
  useEffect(() => {
    if (!hasEnded) return;
    const timer = window.setTimeout(() => setIsSettled(true), CHANGES_ARRIVE_MS);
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
  target: Box | null,
  { isAway, isReadyToSend }: ReturnType<typeof usePlace>,
): Content {
  const gt = useGT();
  const connectAgent = useConnectAgent();
  const hasNoAgent = useReadyAgents(tour.environmentId) === 0;
  const { chosen } = usePermissionChoice(tour.environmentId);
  const isPhone = useMediaQuery("max-md");
  const navigate = useNavigate();
  const { openOwnProject, start, playExample } = useSampleTour();
  const route = useThreadRouteTarget();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(tour.environmentId));
  const chat = useTourChat(tour);
  const draftId = route?.kind === "draft" ? route.draftId : null;
  const draftAgent = useComposerDraftStore((state) =>
    draftId === null ? null : (state.getComposerDraft(draftId)?.activeProvider ?? null),
  );
  const chatId = tour.chat;
  const isWorking = threadRuntimeIsActive(chat?.runtime);
  const hasEnded = useSettled(!isWorking && chat?.latestRun?.completedAt != null);
  const playInstead = { label: gt`Play an example instead`, run: () => playExample(tour) };

  switch (tour.step) {
    case "ask": {
      const title = gt`Ask an agent`;
      if (!isReadyToSend) {
        return {
          title,
          text: gt`The message is ready in a new chat.`,
          actions: [{ label: gt`Open the chat`, run: () => start(tour.environmentId) }],
        };
      }
      if (tour.example) {
        return {
          title,
          text: gt`Press send. A recorded run answers, marked "Example". It costs nothing.`,
        };
      }
      const provider = providers.find(({ instanceId }) => instanceId === draftAgent);
      const agent = provider ? resolveProviderInstanceDisplayName(provider) : gt`Your agent`;
      return {
        title,
        text: gt`Press send. ${{ agent }} works with your own account and uses about as much as one small task. Agent, model and speed are below the message.`,
        actions: [playInstead],
      };
    }
    case "changes": {
      if (chatId === null) {
        return {
          title: gt`This step needs a chat`,
          text: gt`Ask an agent first. Then there is something to look at.`,
          actions: [{ label: gt`Ask an agent`, run: askFirst }],
        };
      }
      const title = gt`Look at the change`;
      if (isAway) {
        return {
          title,
          text: null,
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
          text: gt`Green lines are new, red lines are gone. The arrow beside the file takes the change back.`,
        };
      }
      const changedNothing = target === null && !isWorking && (hasEnded || !tour.example);
      if (chat?.latestRun?.status === "failed" && !tour.example) {
        return {
          title: gt`The agent could not finish`,
          text: gt`The chat says why. A recorded run can show you the rest.`,
          actions: [playInstead],
        };
      }
      return {
        title,
        text:
          target !== null
            ? [
                gt`Press the marked button. It shows what this chat changed.`,
                tour.example && chosen
                  ? gt`The sample does not ask. Your own agents follow your choice: ${{ choice: chosen.label }}.`
                  : "",
              ].join(" ")
            : changedNothing
              ? gt`This chat changed no file.`
              : gt`The agent is still working. A button for its changes comes when a file changed.`,
        ...(changedNothing
          ? {
              actions: [tour.example ? { ...playInstead, label: gt`Start again` } : playInstead],
            }
          : {}),
      };
    }
    case "find": {
      const keys = shortcutLabelForCommand(keybindings, "commandPalette.toggle") ?? "Ctrl+K";
      return {
        title: gt`Find everything`,
        text: isPhone
          ? gt`Type what you want, for example "text size" or "help". Later: open the menu at the top left and type in "Search".`
          : gt`Press ${{ keys }} and type what you want, for example "text size" or "help". The whole guide is in there too.`,
        actions: [{ label: gt`Open search`, run: () => openCommandPalette() }],
      };
    }
    case "more":
      return {
        title: gt`That is the short walkthrough`,
        text: gt`Next: your own work, or a look at the rest.`,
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
  const seen = useSeen(
    place.isMissing ? undefined : TARGETS[tour.step],
    useThreadRouteTarget()?.kind === "server",
    card,
    seeChanges,
  );
  const content = useContent(tour, seen?.target ?? null, place);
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
