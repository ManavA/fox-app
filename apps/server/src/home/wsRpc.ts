import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";

import { ResultHome } from "./ResultHome.ts";

export const HOME_WS_RPC_TAGS = [
  WS_METHODS.homeStatus,
  WS_METHODS.homeAdd,
  WS_METHODS.homeUndo,
  WS_METHODS.homeFit,
  WS_METHODS.homeRemoveCopy,
  WS_METHODS.homeFolder,
  WS_METHODS.homeChatChanges,
] as const;

export const homeHandlers = Effect.map(ResultHome, (home) => ({
  [WS_METHODS.homeStatus]: ({
    threadId,
  }: {
    readonly threadId: Parameters<typeof home.status>[0];
  }) => home.status(threadId),
  [WS_METHODS.homeAdd]: home.add,
  [WS_METHODS.homeUndo]: home.undo,
  [WS_METHODS.homeFit]: ({ threadId }: { readonly threadId: Parameters<typeof home.fit>[0] }) =>
    home.fit(threadId),
  [WS_METHODS.homeRemoveCopy]: ({
    threadId,
  }: {
    readonly threadId: Parameters<typeof home.removeCopy>[0];
  }) => home.removeCopy(threadId),
  [WS_METHODS.homeFolder]: ({
    projectId,
  }: {
    readonly projectId: Parameters<typeof home.folder>[0];
  }) => home.folder(projectId),
  [WS_METHODS.homeChatChanges]: home.chatChanges,
}));
