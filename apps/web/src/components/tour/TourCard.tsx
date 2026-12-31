import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useChatDetailPreference } from "../../chatDetailStore";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { T, useGT, useMessages } from "gt-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useConnectAgent } from "../../hooks/useConnectAgent";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useVisibleThreadShells } from "../../state/entities";
import { primaryServerKeybindingsAtom, providersIgnoringCheckedAtAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { workspaceLayoutStore } from "../../workspaceLayoutStore";
import { CHAT_DETAIL_LABELS } from "../chat/chatDetailLabels";
import { readRaceChooser } from "../chat/raceChooser";
import { askToRemember } from "../memory/rememberStore";
import { usePermissionChoice } from "../onboarding/steps/PermissionChoice";
import { Button } from "../ui/button";
import { type Box, isStepDone, placeCard, type TourStep } from "./tour.logic";
import {
  askFirst,
  closeTour,
  rememberTourChat,
  rememberTourDraft,
  skipTourStep,
  tellTour,
  type Tour,
  useTour,
} from "./tourStore";
import { useExampleWords } from "./useExampleWords";
import { useReadyAgents, useSampleTour } from "./useSampleTour";

const LOOK_AGAIN_MS = 250;
/** The bar with the tabs and buttons. */
const TOP_BAR = 44;
const COMPOSER = '[data-chat-composer-stack="true"]';
const TARGETS: Record<TourStep, ReadonlyArray<string>> = {
  ask: [COMPOSER],
  detail: ['[data-tour="detail"]'],
  changes: ['[data-tour="pane-changes"]', '[data-tour="undo"]', '[data-tour="restore"]'],
  beside: ['[data-tour="split"]'],
  two: [],
  memory: ["", COMPOSER],
  find: [],
  more: [],
};
/** The heading, the message box and open menus: the card never lies on these. */
const KEEP_FREE = [
  "h1",
  COMPOSER,
  "[data-new-project-form]",
  "[data-tour-free]",
  ...["menu", "popover", "select", "combobox"].map((kind) => `[data-slot="${kind}-popup"]`),
].join(", ");
const ASKS_FIRST = '[data-slot="dialog-popup"], [data-slot="command-dialog-popup"]';

/** On a phone the side menu lies over the page. */
const SIDE_MENU = '[data-mobile="true"][data-open]';

const boxOf = (element: Element): Box => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
};
const isShown = ({ width, height }: Box) => width > 0 && height > 0;

const findTarget = (selector: string | undefined): HTMLElement | null =>
  selector
    ? ([...document.querySelectorAll<HTMLElement>(selector)].find(
        (element) => element.closest("[inert], [hidden]") === null && isShown(boxOf(element)),
      ) ?? null)
    : null;

const hasTerminalPane = () =>
  workspaceLayoutStore
    .getState()
    .layout.spaces.some((space) =>
      space.tabs.some(
        (tab) =>
          tab.id === space.activeTab &&
          Object.values(tab.panes).some(({ kind }) => kind === "terminal"),
      ),
    );

interface Seen {
  readonly target: Box | null;
  /** Null shows a bar at the lower edge. */
  readonly place: Pick<Box, "left" | "top"> | null;
  readonly isCovered: boolean;
  readonly isTargetCovered: boolean;
}

/** Follows the control that the step is about, and sees what opened on the page. */
function useSeen(
  selector: string | undefined,
  /** An answer fills the page, so only a bar beside it covers nothing. */
  staysBar: boolean,
  card: RefObject<HTMLElement | null>,
) {
  const [seen, setSeen] = useState<Seen | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- panes, menus and controls move without telling anyone, so the open card looks for them
  useLayoutEffect(() => {
    let marked: HTMLElement | null = null;
    let place: Seen["place"] = null;
    // Things move while a pane opens, so one look without a free place says little.
    let looksWithoutPlace = 0;
    let isBar = staysBar;
    const look = () => {
      const element = findTarget(selector);
      if (element !== marked) {
        marked?.removeAttribute("data-tour-target");
        element?.setAttribute("data-tour-target", "");
        marked = element;
      }
      if (findTarget('[data-tour="undo"]')) tellTour("changes-shown");
      if (hasTerminalPane()) tellTour("terminal-shown");
      const target = element && boxOf(element);
      if (card.current === null) return;
      if (!isBar) {
        const free = placeCard(
          boxOf(card.current),
          { width: window.innerWidth, height: window.innerHeight },
          target,
          [
            ...[...document.querySelectorAll(KEEP_FREE)]
              .filter((other) => other !== element)
              .map(boxOf)
              .filter(isShown),
            { left: 0, top: 0, width: window.innerWidth, height: TOP_BAR },
          ],
          place,
        );
        looksWithoutPlace = free === null ? looksWithoutPlace + 1 : 0;
        isBar = looksWithoutPlace > 2;
        place = isBar ? null : (free ?? place);
      }
      const isTargetCovered = findTarget(SIDE_MENU) !== null;
      const isCovered =
        findTarget(ASKS_FIRST) !== null || (!isBar && (place === null || isTargetCovered));
      const next: Seen = { target, place, isCovered, isTargetCovered };
      setSeen((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
      document.documentElement.style.setProperty(
        "--tour-bar",
        isBar ? `${card.current.offsetHeight}px` : "0px",
      );
    };
    const lookAfresh = () => {
      isBar = staysBar;
      looksWithoutPlace = 0;
      look();
    };
    look();
    const timer = window.setInterval(look, LOOK_AGAIN_MS);
    window.addEventListener("resize", lookAfresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", lookAfresh);
      marked?.removeAttribute("data-tour-target");
      document.documentElement.style.removeProperty("--tour-bar");
    };
  }, [card, selector, staysBar]);
  return seen;
}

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
    (["detail", "changes"].includes(step) || (step === "beside" && chat !== null)) &&
    !(route?.kind === "server" && route.threadRef.threadId === chat);
  const isMissing = isAway || (["ask", "memory"].includes(step) && !isReadyToSend);
  return { isAway, isReadyToSend, isMissing };
}

interface Action {
  readonly label: string;
  readonly run: () => unknown;
}
interface Content {
  readonly title: string;
  readonly text: ReactNode;
  readonly main?: Action;
  readonly other?: Action;
  readonly third?: Action;
}

const tourChatKey = ({ environmentId, chat }: Tour) =>
  chat === null ? "" : scopedThreadKey(scopeThreadRef(environmentId, chat));

function useContent(
  tour: Tour,
  target: Box | null,
  { isAway, isReadyToSend }: ReturnType<typeof usePlace>,
): Content {
  const gt = useGT();
  const m = useMessages();
  const words = useExampleWords();
  const connectAgent = useConnectAgent();
  const hasNoAgent = useReadyAgents(tour.environmentId) === 0;
  const { chosen } = usePermissionChoice(tour.environmentId);
  const isPhone = useMediaQuery("max-md");
  const { detail } = useChatDetailPreference(tourChatKey(tour));
  const navigate = useNavigate();
  const { openMessage, openOwnProject, start, playExample } = useSampleTour();
  const route = useThreadRouteTarget();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(tour.environmentId));
  const chat = useTourChat(tour);
  const draftId = route?.kind === "draft" ? route.draftId : null;
  const draftAgent = useComposerDraftStore((state) =>
    draftId === null ? null : (state.getComposerDraft(draftId)?.activeProvider ?? null),
  );
  const project = scopeProjectRef(tour.environmentId, tour.projectId);
  const newChat = async (prompt: string) =>
    rememberTourDraft(await openMessage(tour, "note", prompt));
  const chatId = tour.chat;
  const backToChat =
    chatId === null || !isAway
      ? {}
      : {
          main: {
            label: gt`Back to the chat`,
            run: () =>
              navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(tour.environmentId, chatId)),
              }),
          },
        };
  const playInstead = { label: gt`Play an example instead`, run: () => playExample(tour) };
  const hasFailed = chat?.latestRun?.status === "failed";
  const isWorking = threadRuntimeIsActive(chat?.runtime);

  if (chatId === null && (tour.step === "detail" || tour.step === "changes")) {
    return {
      title: gt`This step needs a chat`,
      text: gt`Ask an agent first. Then there is something to look at.`,
      main: { label: gt`Ask an agent`, run: askFirst },
    };
  }

  if (isStepDone(tour) && !isAway) {
    switch (tour.step) {
      case "detail":
        return {
          title: gt`See what it does`,
          text: gt`The chat now shows: ${{ amount: m(CHAT_DETAIL_LABELS[detail]) }}. Look around, then press Next.`,
        };
      case "changes":
        return {
          title: gt`The change is back`,
          text: gt`You can undo and restore each change like this.`,
        };
      case "beside":
        return {
          title: gt`A terminal beside the chat`,
          text: gt`Drag the line between the two to change their size.`,
        };
      case "two":
        return {
          title: gt`One task, two agents`,
          text: gt`Both work now. When they are done, compare and keep one.`,
        };
      case "memory":
        return {
          title: gt`Ask for it in a new chat`,
          text: gt`Read the answer, then press Next.`,
        };
    }
  }

  switch (tour.step) {
    case "ask": {
      const title = gt`Ask an agent`;
      if (!isReadyToSend) {
        return {
          title,
          text: gt`The message is ready in a new chat.`,
          main: { label: gt`Open the chat`, run: () => start(tour.environmentId) },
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
        other: playInstead,
      };
    }
    case "detail": {
      if (hasFailed && !tour.example) {
        return {
          title: gt`The agent could not finish`,
          text: gt`The chat says why. A recorded run can show you the rest.`,
          main: playInstead,
        };
      }
      return {
        title: gt`See what it does`,
        text: isAway
          ? null
          : gt`Press a line in the chat to open that step. The marked button sets how much you see: ${{ little: m(CHAT_DETAIL_LABELS.brief) }}, ${{ some: m(CHAT_DETAIL_LABELS.normal) }} or ${{ all: m(CHAT_DETAIL_LABELS.everything) }}. Try another one.`,
        ...backToChat,
      };
    }
    case "changes": {
      if (tour.part === 1) {
        return {
          title: gt`Take the change back`,
          text: gt`This is only practice. Press the arrow beside the file, then "Undo this file".`,
          ...backToChat,
        };
      }
      if (tour.part === 2) {
        return {
          title: gt`Bring it back`,
          text: gt`Press "Restore". Nothing is lost.`,
          ...backToChat,
        };
      }
      return {
        title: gt`Look at the change`,
        text: isAway
          ? null
          : target !== null
            ? [
                gt`Press the marked button. It shows what this chat changed.`,
                tour.example && chosen
                  ? gt`The sample does not ask. Your own agents follow your choice: ${{ choice: chosen.label }}.`
                  : "",
              ].join(" ")
            : isWorking || tour.example
              ? gt`The agent is still working. A button for its changes comes when a file changed.`
              : gt`This chat changed no file.`,
        ...(target === null && !isWorking && !tour.example ? { other: playInstead } : {}),
        ...backToChat,
      };
    }
    case "beside":
      return {
        title: gt`A terminal beside the chat`,
        text: isAway ? null : gt`Press the marked button and choose "Terminal".`,
        ...backToChat,
      };
    case "two": {
      const title = gt`One task, two agents`;
      return {
        title,
        text: gt`Choose two agents and send. Each works in its own copy, with your own accounts, and uses about as much as one small task. Then compare and keep one.`,
        main: {
          label: gt`Choose agents`,
          run: async () => {
            await newChat(gt`Show how many invoices are open, above the table`);
            for (let tries = 0; tries < 40 && !readRaceChooser(); tries++) {
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            readRaceChooser()?.();
          },
        },
      };
    }
    case "memory": {
      if (tour.part === 1) {
        const title = gt`Ask for it in a new chat`;
        if (!isReadyToSend) {
          return {
            title,
            text: gt`A new chat knows nothing of the last one, only your notes.`,
            main: {
              label: gt`Open a new chat`,
              run: () => newChat(words.note),
            },
          };
        }
        return {
          title,
          text: tour.example
            ? gt`Press send. A recorded run answers, marked "Example". It costs nothing.`
            : gt`Press send. This uses your own account again, about as much as one short question.`,
        };
      }
      return {
        title: gt`Save a note`,
        text: gt`Later chats in this project can use it.`,
        main: {
          label: gt`Write a note`,
          run: () =>
            askToRemember(project, gt`We send invoices on the first Monday of each month.`),
        },
      };
    }
    case "find": {
      const keys = shortcutLabelForCommand(keybindings, "commandPalette.toggle") ?? "Ctrl+K";
      return {
        title: gt`Find everything`,
        text: isPhone
          ? gt`Type what you want, for example "text size" or "help". Later: open the menu at the top left and type in "Search".`
          : gt`Press ${{ keys }} and type what you want, for example "text size" or "help". The whole guide is in there too.`,
        main: { label: gt`Open search`, run: () => openCommandPalette() },
      };
    }
    case "more":
      return {
        title: gt`That is the tour`,
        text: gt`Next: your own work.`,
        main: { label: gt`New project`, run: () => openOwnProject(tour) },
        other: {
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
          ? {
              third: {
                label: gt`Connect an agent`,
                run: () => connectAgent(tour.environmentId),
              },
            }
          : {}),
      };
  }
}

function MoreLinks() {
  const gt = useGT();
  const navigate = useNavigate();
  const links: ReadonlyArray<Action> = [
    { label: gt`Computer control`, run: () => navigate({ to: "/settings/computer-control" }) },
    { label: gt`Phone and remote`, run: () => navigate({ to: "/settings/access" }) },
    { label: gt`Scheduled tasks`, run: () => navigate({ to: "/scheduled-tasks" }) },
    {
      label: gt`Several agents at once`,
      run: () => navigate({ to: "/help", search: { page: "subagents" } }),
    },
    { label: gt`Learning`, run: () => navigate({ to: "/settings/learning" }) },
  ];
  return (
    <div className="-mx-2 mt-1 flex flex-wrap">
      {links.map(({ label, run }) => (
        <Button key={label} size="xs" variant="ghost-muted" onClick={() => void run()}>
          {label}
        </Button>
      ))}
    </div>
  );
}

/** One step of the walk, beside the real control. */
function TourCard({ tour }: { readonly tour: Tour }) {
  const gt = useGT();
  const card = useRef<HTMLElement>(null);
  const place = usePlace(tour);
  const seen = useSeen(
    place.isMissing ? undefined : TARGETS[tour.step][tour.part],
    useThreadRouteTarget()?.kind === "server",
    card,
  );
  const content = useContent(tour, seen?.target ?? null, place);
  const { removeSample } = useSampleTour();
  const [isBusy, setIsBusy] = useState(false);
  const { detail } = useChatDetailPreference(tourChatKey(tour));
  const [firstDetail] = useState(detail);
  const isSearching = useCommandPaletteStore((state) => state.open);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- both change elsewhere in the app: a menu, a key or the search field
  useEffect(() => {
    if (detail !== firstDetail) tellTour("detail-changed");
    if (isSearching) tellTour("search-opened");
  }, [detail, firstDetail, isSearching]);
  const isLast = tour.step === "more";
  const isDone = isStepDone(tour);
  const run = (action: () => unknown) => {
    setIsBusy(true);
    void Promise.resolve(action()).finally(() => setIsBusy(false));
  };
  const isBar = seen?.place === null && !seen.isCovered;
  const isHidden = isSearching || seen === null || seen.isCovered;

  return (
    <>
      {seen?.target && !isHidden && !seen.isTargetCovered ? (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[60] rounded-lg bg-primary/15"
          style={seen.target}
        />
      ) : null}
      <section
        ref={card}
        {...workspaceAreaProps("tour", 6, gt`Sample project tour`)}
        className={cn(
          "fixed z-[70] bg-popover text-popover-foreground outline-none [-webkit-app-region:no-drag]",
          isBar
            ? "inset-x-0 bottom-0 flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2"
            : "w-80 max-w-[calc(100vw-1.5rem)] rounded-xl p-4 shadow-lg",
        )}
        style={{ ...seen?.place, visibility: isHidden ? "hidden" : "visible" }}
      >
        <div aria-live="polite" className={cn("space-y-1", isBar && "min-w-64 flex-1")}>
          {isLast ? null : (
            <p className="text-xs text-muted-foreground tabular-nums">
              {gt`${{ number: tour.steps.indexOf(tour.step) + 1 }} of ${{ total: tour.steps.length }}`}
            </p>
          )}
          <h2 className="text-sm font-medium">{content.title}</h2>
          {content.text === null ? null : (
            <div className="text-sm text-pretty text-muted-foreground">{content.text}</div>
          )}
        </div>
        <div className={cn("flex flex-wrap items-center gap-1", !isBar && "mt-3")}>
          {[content.main, content.other, content.third].map((action, index) =>
            action === undefined ? null : (
              <Button
                key={action.label}
                size="sm"
                variant={index === 0 ? "default" : isLast ? "outline" : "ghost"}
                disabled={isBusy}
                onClick={() => run(action.run)}
              >
                {action.label}
              </Button>
            ),
          )}
          {isLast ? null : (
            <Button
              size="sm"
              variant={isDone ? "default" : "ghost"}
              disabled={isBusy}
              onClick={skipTourStep}
            >
              {isDone || tour.step === "detail" ? (
                <T context="button, goes to the next step of a tour">Next</T>
              ) : (
                <T context="button, leaves out one step of a tour">Skip this</T>
              )}
            </Button>
          )}
          <Button size="sm" variant="ghost-muted" className="ms-auto" onClick={closeTour}>
            <T context="button, leaves the tour">End</T>
          </Button>
        </div>
        {isLast ? (
          <div className="mt-3">
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground">
                <T>More to try</T>
              </p>
              <Button
                size="xs"
                variant="ghost-muted"
                className="-me-2"
                disabled={isBusy}
                onClick={() => run(() => removeSample(tour.environmentId))}
              >
                <T>Remove the sample</T>
              </Button>
            </div>
            <MoreLinks />
          </div>
        ) : null}
      </section>
    </>
  );
}

export function OpenTour() {
  const tour = useTour();
  const pathname = useLocation({ select: (location) => location.pathname });
  if (!tour?.isOpen || pathname.startsWith("/welcome")) return null;
  return <TourCard key={`${tour.step}:${tour.part}`} tour={tour} />;
}
