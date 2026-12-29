import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { openAskingWorker } from "../lib/askingWorker";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useAskingWorkerPanel } from "./useAskingWorkerPanel";

const ref = { environmentId: EnvironmentId.make("studio"), threadId: ThreadId.make("lead") };
const mini = EnvironmentId.make("mini");
const cardOf = (worker: string) => `linked-thread:studio:mini:${worker}`;

const asking = (worker: string, at: string): OrchestrationV2PendingBackgroundTask => ({
  taskId: `task:${worker}`,
  kind: "subagent",
  description: "Create the folder",
  needsUserAction: true,
  needsUserActionAt: at,
  asksThere: { environmentId: mini, threadId: ThreadId.make(worker), label: "Mac mini" },
});
const first = asking("first", "2026-01-01T10:00:00.000Z");
const second = asking("second", "2026-01-01T10:05:00.000Z");

const panel = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
const openStopped = () =>
  useRightPanelStore.getState().openLinkedThread(ref, {
    viaEnvironmentId: ref.environmentId,
    environmentId: mini,
    threadId: ThreadId.make("stopped"),
    label: "Mac mini",
    title: "Create the folder",
  });

function Chat({ tasks }: { readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask> }) {
  useAskingWorkerPanel(ref, tasks);
  return (
    <div data-preview-panel-mode="inline">
      <textarea aria-label="Beside" />
    </div>
  );
}

const freshPanels = () => {
  useRightPanelStore.setState({ byThreadKey: {} });
  return { [Symbol.dispose]: () => useRightPanelStore.setState({ byThreadKey: {} }) };
};

it("opens the card of the worker that waits with the chat, in front of a stopped one", async () => {
  using _panels = freshPanels();
  openStopped();
  await using _screen = await render(<Chat tasks={[first]} />);
  expect(panel()).toMatchObject({ isOpen: true, activeSurfaceId: cardOf("first") });
});

it("brings the next worker to the front once the one in front no longer waits", async () => {
  using _panels = freshPanels();
  await using screen = await render(<Chat tasks={[first]} />);
  await screen.rerender(<Chat tasks={[first, second]} />);
  expect(panel().activeSurfaceId).toBe(cardOf("first"));
  await screen.rerender(<Chat tasks={[second]} />);
  expect(panel().activeSurfaceId).toBe(cardOf("second"));
});

it("joins behind the tab the person types in", async () => {
  using _panels = freshPanels();
  openStopped();
  await using screen = await render(<Chat tasks={[]} />);
  await screen.getByRole("textbox", { name: "Beside" }).click();
  await screen.rerender(<Chat tasks={[first]} />);
  expect(panel().activeSurfaceId).toBe(cardOf("stopped"));
  expect(panel().surfaces.map(({ id }) => id)).toContain(cardOf("first"));
});

it("leaves a card closed that the person closed, until the person asks for it", async () => {
  using _panels = freshPanels();
  await using screen = await render(<Chat tasks={[first]} />);
  useRightPanelStore.getState().closeSurface(ref, cardOf("first"));
  await screen.rerender(<Chat tasks={[{ ...first }]} />);
  expect(panel().surfaces).toEqual([]);
  openAskingWorker(ref, [first]);
  expect(panel()).toMatchObject({ isOpen: true, activeSurfaceId: cardOf("first") });
});
