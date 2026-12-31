import { SHOW_ATTENTION_LIST } from "./attentionListNavigation";
import { AttentionListRow } from "./AttentionList";
import { attentionItemsAtom } from "../../state/attention";
import { openAttentionItem } from "../../lib/openAttention";
import { useRouter } from "@tanstack/react-router";
import { AwayThreads } from "../proof/AwayThreads";
import { useTrackFoxActivity } from "../proof/foxActivity";
import { useAtomValue } from "@effect/atom-react";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { placeAgentList } from "@t3tools/client-runtime/state/agent-list";
import {
  ATTENTION_PANEL_CLOSE_ACTION,
  ATTENTION_PANEL_MENU_ACTION,
  ATTENTION_PANEL_WINDOW_NAME,
} from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { watchAttentionThread } from "../../agentPeekStore";
import { OwnerWindowContext, useOwnerWindow } from "../../lib/ownerWindow";
import { registerMenuAction } from "../../shortcuts/dispatcher";
import { agentEntry, describeAgentRow } from "../../state/agentList";
import { environmentThreadShells } from "../../state/threads";
import { useVisibleThreadShells } from "../../state/entities";
import { createPopoutContainer, dressDrawnWindow } from "../../threadPopoutStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { AgentActivityLine, useActivityLinesSupported } from "../AgentActivityLine";
import { Button } from "../ui/button";
import { PortalContainerContext } from "../ui/portal-container";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { AgentPeekConversation } from "./AgentPeek";

interface PanelWindow {
  readonly window: Window;
  readonly root: HTMLElement;
  readonly popups: HTMLElement;
  readonly since: number;
}

function registerPanelWindow(setPanel: (panel: PanelWindow | null) => void) {
  let child: Window | null = null;
  let opening = false;
  let stopped = false;
  let lastLook = Number.NEGATIVE_INFINITY;

  const close = () => {
    const current = child;
    child = null;
    current?.close();
    setPanel(null);
  };
  const show = async (toggle: boolean) => {
    if (child && !child.closed) {
      if (toggle && child.document.hasFocus()) close();
      else await window.desktopBridge?.revealThreadPopout(ATTENTION_PANEL_WINDOW_NAME);
      return;
    }
    const desktop = window.desktopBridge;
    if (!desktop || opening) return;
    opening = true;
    try {
      await desktop.allowThreadPopout(ATTENTION_PANEL_WINDOW_NAME);
      if (stopped) return;
      const next = window.open("about:blank", ATTENTION_PANEL_WINDOW_NAME, "popup");
      if (next === null) return;
      child = next;
      const { stylesLoaded, stopMirroringStyles } = dressDrawnWindow(
        next,
        ATTENTION_PANEL_WINDOW_NAME,
      );
      next.addEventListener(
        "pagehide",
        () => {
          stopMirroringStyles();
          if (child === next) {
            child = null;
            setPanel(null);
          }
        },
        { once: true },
      );
      await stylesLoaded;
      if (next.closed || child !== next) return;
      setPanel({
        window: next,
        root: createPopoutContainer(next.document),
        popups: createPopoutContainer(next.document),
        since: lastLook,
      });
      lastLook = Date.now();
      await desktop.revealThreadPopout(ATTENTION_PANEL_WINDOW_NAME);
    } finally {
      opening = false;
    }
  };
  const stopToggle = registerMenuAction(ATTENTION_PANEL_MENU_ACTION, () => {
    void show(true).catch(close);
  });
  const openList = () => {
    void show(false).catch(close);
  };
  window.addEventListener(SHOW_ATTENTION_LIST, openList);
  const stopClose = registerMenuAction(ATTENTION_PANEL_CLOSE_ACTION, close);
  return () => {
    stopped = true;
    window.removeEventListener(SHOW_ATTENTION_LIST, openList);
    stopToggle();
    stopClose();
    child?.close();
  };
}

export function AttentionPanelHost() {
  const [panel, setPanel] = useState<PanelWindow | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds native tray and shortcut events to their child window
  useEffect(() => registerPanelWindow(setPanel), []);

  if (panel === null) return null;
  return createPortal(
    <OwnerWindowContext value={panel.window}>
      <PortalContainerContext value={panel.popups}>
        <SharedTooltipProvider>
          <AttentionPanel since={panel.since} close={() => panel.window.close()} />
        </SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>,
    panel.root,
  );
}

const sections = ["needs-you", "done", "working"] as const;

function AttentionPanel({ since, close }: { readonly since: number; readonly close: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const items = useAtomValue(attentionItemsAtom);
  const chats = new Map(
    items.flatMap((item) => (item.kind === "chat" ? [[item.key, item] as const] : [])),
  );
  const terminals = items.filter((item) => item.kind === "terminal");
  const threads = useVisibleThreadShells();
  const delegated = useAtomValue(environmentThreadShells.delegatedUnderParentAtom);
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [selection, select] = useState<string | null>(null);
  const [now] = useState(() => new Date().toISOString());
  const rows = placeAgentList({
    entries: [
      ...[...chats.values()].map(({ thread }) => ({
        ...agentEntry(thread, localVisits, now),
        state: "needs-you" as const,
      })),
      ...threads
        .filter(
          (thread) =>
            thread.archivedAt === null &&
            !isShownUnderParent(
              scopeThreadRef(thread.environmentId, thread.id),
              thread.lineage,
              delegated,
            ),
        )
        .map((thread) => agentEntry(thread, localVisits, now))
        .filter(
          ({ state, since: changed, key }) =>
            state !== "idle" &&
            (state !== "done" || changed > since) &&
            !chats.has(key) &&
            state !== "needs-you",
        ),
    ],
    previous: [],
    hold: false,
    openKey: null,
  });
  const selected = rows.find(({ key }) => key === selection) ?? rows[0];
  const view = useOwnerWindow();
  useTrackFoxActivity(view);
  const environmentId = selected?.item.environmentId;
  const threadId = selected?.item.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notification coordinator checks which native panel is focused
  useEffect(() => {
    if (environmentId === undefined || threadId === undefined) return;
    return watchAttentionThread(scopeThreadRef(environmentId, threadId), view);
  }, [environmentId, threadId, view]);
  const open = (ref: ScopedThreadRef) => {
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    void window.desktopBridge?.revealWindow?.().catch(() => undefined);
    close();
  };
  const labels = { "needs-you": gt`Needs you`, done: gt`New results`, working: gt`Working` };

  return (
    <div
      data-attention-panel
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== "Escape") return;
        event.preventDefault();
        close();
      }}
    >
      <title>{gt`Alerts`}</title>
      <header className="flex h-9 shrink-0 items-center justify-between border-b px-3 text-sm font-semibold">
        <T>Alerts</T>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Close alerts`} onClick={close}>
          <XIcon />
        </Button>
      </header>
      <AwayThreads onOpen={open} />
      {selected === undefined && items.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">
          <T>No agent updates</T>
        </p>
      ) : (
        <>
          <div
            className="max-h-[42%] shrink-0 overflow-auto border-b px-2 py-1"
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
              );
              const index = buttons.findIndex((button) => button === event.target);
              if (index < 0) return;
              event.preventDefault();
              const offset = event.key === "ArrowUp" ? -1 : 1;
              buttons[(index + offset + buttons.length) % buttons.length]?.focus();
            }}
          >
            {sections.map((state) => {
              const group = rows.filter((row) => row.state === state);
              if (state === "needs-you") {
                const order = [...chats.keys()];
                group.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
              }
              if (group.length === 0 && (state !== "needs-you" || terminals.length === 0))
                return null;
              return (
                <section key={state} aria-label={labels[state]}>
                  <h2 className="px-2 py-1 text-xs font-medium text-muted-foreground">
                    {labels[state]}
                  </h2>
                  {state === "needs-you"
                    ? terminals.map((item) => (
                        <AttentionListRow
                          key={item.key}
                          item={item}
                          onOpen={() => {
                            void openAttentionItem(router, item);
                            close();
                          }}
                        />
                      ))
                    : null}
                  {group.map(({ key, item, since: started }) => {
                    const ref = scopeThreadRef(item.environmentId, item.id);
                    const attention = state === "needs-you" ? chats.get(key) : undefined;
                    if (attention !== undefined)
                      return (
                        <div key={key}>
                          <AttentionListRow
                            item={attention}
                            selected={selected?.key === key}
                            onFocus={() => select(key)}
                            onOpen={() => {
                              void openAttentionItem(router, attention);
                              close();
                            }}
                            buttonRef={key === rows[0]?.key ? focusFirst : undefined}
                          />
                          <span
                            className="block truncate px-2 pb-1 text-xs text-muted-foreground"
                            dir="auto"
                          >
                            {attention.computer === undefined ? describeAgentRow(item, m) : null}{" "}
                            {item.source?.pendingRuntimeRequest?.commandDirectory}
                          </span>
                        </div>
                      );
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-current={selected?.key === key ? "true" : undefined}
                        className="block w-full rounded px-2 py-1 text-start text-sm hover:bg-muted aria-current:bg-muted"
                        onFocus={() => select(key)}
                        onClick={() => open(ref)}
                        tabIndex={selected?.key === key ? 0 : -1}
                        ref={key === rows[0]?.key ? focusFirst : undefined}
                      >
                        <span className="block truncate" dir="auto">
                          {item.title}
                        </span>
                        {state === "working" ? (
                          <WorkingLine threadRef={ref} since={started} />
                        ) : null}
                      </button>
                    );
                  })}
                </section>
              );
            })}
          </div>
          {selected ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <AgentPeekConversation
                key={selected.key}
                threadRef={scopeThreadRef(selected.item.environmentId, selected.item.id)}
                onReviewApproval={() => {
                  const item = chats.get(selected.key);
                  if (item) {
                    void openAttentionItem(router, item);
                    close();
                  }
                }}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

const focusFirst = (button: HTMLButtonElement | null) => {
  const doc = button?.ownerDocument;
  if (doc && doc.activeElement === doc.body) button?.focus();
};

function WorkingLine({
  threadRef,
  since,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly since: number;
}) {
  const supported = useActivityLinesSupported(threadRef.environmentId);
  return supported ? (
    <AgentActivityLine
      threadRef={threadRef}
      since={since}
      className="block truncate text-xs text-muted-foreground"
    />
  ) : null;
}
