import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { environmentThreadDetails } from "../../state/threads";
import { AgentPeekConversation } from "./AgentPeek";

const pending = Atom.make<{ approvals: readonly ThreadPendingApproval[]; userInputs: [] }>({
  approvals: [],
  userInputs: [],
});
it("opens the full chat for a panel approval whose middle is omitted", async () => {
  const registry = AtomRegistry.make();
  const open = vi.fn();
  const pendingRequests = vi
    .spyOn(environmentThreadDetails, "pendingRequestsAtom")
    .mockReturnValue(pending);
  onTestFinished(() => {
    pendingRequests.mockRestore();
    registry.dispose();
  });
  registry.set(pending, {
    userInputs: [],
    approvals: [
      {
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        createdAt: "2026-10-01T00:00:00Z",
        detail: "echo " + "a".repeat(100_001),
        responseCapability: "live",
      },
    ],
  });
  await using screen = await render(
    <RegistryContext value={registry}>
      <AgentPeekConversation
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") }}
        onReviewApproval={open}
      />
    </RegistryContext>,
  );
  await expect.element(screen.getByRole("button", { name: "Open thread" })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Approve");
  await screen.getByRole("button", { name: "Open thread" }).click();
  expect(open).toHaveBeenCalledOnce();
});
