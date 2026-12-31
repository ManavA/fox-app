import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useNavigate, useRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { CircleAlertIcon, CircleXIcon } from "lucide-react";

import { runAfterCommandPalette } from "../../commandPaletteStore";
import { openAttentionItem } from "../../lib/openAttention";
import { type AttentionItem, attentionItemsAtom } from "../../state/attention";
import { attentionReasonLabel } from "../../state/attention.logic";
import { usePaletteThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
  ITEM_ICON_CLASS,
} from "../CommandPalette.logic";

const ROWS = 5;
const WAITING = 3;
const CHECKS = 1;
const nobodyAtom = Atom.make<ReadonlyArray<AttentionItem>>([]);

const failedPullRequest = (thread: EnvironmentThreadShell) =>
  thread.archivedAt === null
    ? thread.pullRequests?.find(
        ({ snapshot }) => snapshot?.state === "open" && snapshot.checksState === "failing",
      )
    : undefined;

/** What is worth doing now, for an empty field: who waits, a failed check, the last chats. */
export function useAskStart(input: {
  readonly active: boolean;
  readonly recentItems: ReadonlyArray<CommandPaletteActionItem>;
  /** Shown while there is no chat to go back to. */
  readonly firstItems: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
}): CommandPaletteGroup | null {
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const navigate = useNavigate();
  const waiting = useAtomValue(input.active ? attentionItemsAtom : nobodyAtom);
  const threads = usePaletteThreadShells();
  if (!input.active) return null;

  const taken = new Set<string>();
  const waitingItems = waiting.slice(0, WAITING).map((item): CommandPaletteActionItem => {
    if (item.kind === "chat") {
      taken.add(`thread:${item.ref.environmentId}:${item.ref.threadId}`);
    }
    return {
      kind: "action",
      value: `waiting:${item.key}`,
      title: attentionReasonLabel(item.reason, item.name, messages, item.computer, item.stopReason),
      ...(item.project ? { description: item.project } : {}),
      searchTerms: [],
      icon: <CircleAlertIcon className={ITEM_ICON_CLASS} />,
      run: async () => runAfterCommandPalette(() => void openAttentionItem(router, item)),
    };
  });
  const checkItems = threads
    .flatMap((thread) => {
      const pullRequest = failedPullRequest(thread);
      return pullRequest ? [{ thread, pullRequest }] : [];
    })
    .toSorted((left, right) => right.thread.updatedAt.localeCompare(left.thread.updatedAt))
    .slice(0, CHECKS)
    .map(({ thread, pullRequest }): CommandPaletteActionItem => ({
      kind: "action",
      value: `failed-check:${thread.environmentId}:${thread.id}`,
      title: gt`Checks failed: ${{ title: pullRequest.snapshot?.title ?? thread.title }}`,
      description: thread.title,
      searchTerms: [],
      icon: <CircleXIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
        });
      },
    }));
  const recent = input.recentItems.filter(({ value }) => !taken.has(value));
  const useful = [...waitingItems, ...checkItems, ...recent].slice(0, ROWS);
  return {
    value: "ask-start",
    label: gt`Now`,
    items: useful.length > 0 ? useful : input.firstItems.slice(0, ROWS),
  };
}
