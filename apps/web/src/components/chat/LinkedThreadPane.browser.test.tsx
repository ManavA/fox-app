import "../../index.css";
import {
  EnvironmentId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { requestContentHash } from "@t3tools/shared/requestContent";
import { RegistryProvider } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ComponentProps } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { linkedThreadSurface } from "../../linkedThreadSurface";
import { offersLinkedEnvironmentsAtom, peerLinkEnvironment } from "../../state/peerLinks";
import { LinkedThread } from "./LinkedThreadPane";
import { LinkedThreadRequestView } from "./LinkedThreadRequest";

const threadId = ThreadId.make("worker");
const surface = linkedThreadSurface({
  viaEnvironmentId: EnvironmentId.make("here"),
  environmentId: EnvironmentId.make("mini"),
  threadId,
  label: "Mac mini",
  title: "Worker",
});

it.each([
  { how: "paired", link: { paired: true as const } },
  { how: "linked by hand", link: {} },
])("asks to connect only where no pair shows the chat already: $how", async ({ link }) => {
  const { viaEnvironmentId, environmentId } = surface;
  await using screen = await render(
    <RegistryProvider
      initialValues={[
        [offersLinkedEnvironmentsAtom(viaEnvironmentId), true],
        [
          peerLinkEnvironment.names({ environmentId: viaEnvironmentId, input: {} }),
          AsyncResult.success({ links: [{ environmentId, label: "Mac mini", ...link }] }),
        ],
      ]}
    >
      <LinkedThread panelRef={null} surface={surface} visible={false} />
    </RegistryProvider>,
  );
  await expect.element(screen.getByText("Read-only")).toBeVisible();
  const connect = expect.element(screen.getByText("Connect to interact"));
  await ("paired" in link ? connect.not.toBeInTheDocument() : connect.toBeVisible());
});

type Projection = ComponentProps<typeof LinkedThreadRequestView>["projection"];
const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const requestId = RuntimeRequestId.make("request");
const waitingFor = (text: string) =>
  ({
    thread: { id: threadId, worktreePath: "/work" },
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make("node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
        createdAt: now,
        resolvedAt: null,
      },
    ],
    turnItems: [
      {
        id: TurnItemId.make("item"),
        type: "approval_request",
        requestId,
        requestKind: "command",
        prompt: text,
        command: { text },
      },
    ],
  }) as unknown as Projection;

it("names what was shown in each answer, and starts over when the request changes", async () => {
  const sent: Array<unknown> = [];
  const shown = (text: string, outcome: "changed" | "taken") => (
    <LinkedThreadRequestView
      computer="Mac mini"
      projection={waitingFor(text)}
      answering="allowed"
      mayAnswer
      loadProblem={null}
      onCheckAgain={() => {}}
      send={async (answer) => {
        sent.push(answer);
        return outcome;
      }}
    />
  );
  const hashOf = (text: string) => {
    const { thread, runtimeRequests, turnItems } = waitingFor(text);
    return requestContentHash(thread, runtimeRequests[0]!, turnItems);
  };
  await using screen = await render(shown("ls", "changed"));
  await screen.getByRole("button", { name: "Allow once" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The request changed. Read it again before you answer.");
  await screen.rerender(shown("rm -rf build", "taken"));
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Deny" }).click();
  await expect.element(screen.getByText("Answer sent")).toBeVisible();
  expect(sent).toEqual([
    {
      requestId,
      contentHash: hashOf("ls"),
      answer: { type: "decision", decision: "accept" },
    },
    {
      requestId,
      contentHash: hashOf("rm -rf build"),
      answer: { type: "decision", decision: "decline" },
    },
  ]);
});
