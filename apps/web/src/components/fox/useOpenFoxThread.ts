import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { readThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { FoxWorkspace } from "./foxWorkspace";

/** Opens another thread of the workspace's environment. */
export function useOpenFoxThread({ threadRef }: Pick<FoxWorkspace, "threadRef">) {
  const navigate = useNavigate();
  const view = useOwnerWindow();
  return (threadId: ThreadId) => {
    const ref = scopeThreadRef(threadRef.environmentId, threadId);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        resolveThreadOpenRoute(ref, readThreadShell(ref), view !== window),
      ),
    });
  };
}
