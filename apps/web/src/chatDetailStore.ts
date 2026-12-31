import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ChatDetail } from "@t3tools/contracts/settings";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import {
  getClientSettings,
  subscribeClientSettings,
  useGeneralChatDetail,
} from "./hooks/useSettings";
import { createTabMergedStorage } from "./lib/storage";

interface ChatDetailState {
  /** Only chats that differ from the general choice in Settings. */
  readonly choices: Readonly<Record<string, ChatDetail>>;
  readonly revisions: Readonly<Record<string, number>>;
}

const isChatDetail = Schema.is(ChatDetail);

export const useChatDetailStore = create<ChatDetailState>()(
  persist((): ChatDetailState => ({ choices: {}, revisions: {} }), {
    name: "t3code:chat-detail:v1",
    storage: createTabMergedStorage(),
    partialize: ({ choices }) => ({ choices }),
    merge: (saved, current) => ({
      ...current,
      choices: Object.fromEntries(
        Object.entries((saved as Partial<ChatDetailState> | undefined)?.choices ?? {}).filter(
          ([, detail]) => isChatDetail(detail),
        ),
      ),
    }),
  }),
);

export function readChatDetail(threadKey: string): ChatDetail {
  return useChatDetailStore.getState().choices[threadKey] ?? getClientSettings().chatDetail;
}

/** Choosing the general amount again makes the chat follow Settings. */
export function setChatDetail(threadRef: ScopedThreadRef, detail: ChatDetail): void {
  const key = scopedThreadKey(threadRef);
  useChatDetailStore.setState(({ choices, revisions }) => {
    const { [key]: _previous, ...others } = choices;
    return {
      choices: detail === getClientSettings().chatDetail ? others : { ...others, [key]: detail },
      revisions: { ...revisions, [key]: (revisions[key] ?? 0) + 1 },
    };
  });
}

export function cycleChatDetail(threadRef: ScopedThreadRef): void {
  const levels = ChatDetail.literals;
  const index = levels.indexOf(readChatDetail(scopedThreadKey(threadRef)));
  setChatDetail(threadRef, levels[(index + 1) % levels.length]!);
}

export function useChatDetailPreference(threadKey: string) {
  const general = useGeneralChatDetail();
  const chosen = useChatDetailStore(({ choices }) => choices[threadKey]);
  const chatRevision = useChatDetailStore(({ revisions }) => revisions[threadKey] ?? 0);
  return {
    detail: chosen ?? general.detail,
    revision: `${chatRevision}:${chosen === undefined ? general.revision : "chat"}`,
  };
}

export function subscribeChatDetail(listener: () => void): () => void {
  const stopChats = useChatDetailStore.subscribe(listener);
  const stopSettings = subscribeClientSettings(listener);
  return () => {
    stopChats();
    stopSettings();
  };
}
