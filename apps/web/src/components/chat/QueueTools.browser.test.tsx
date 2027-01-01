import { queuedRunDrop } from "@t3tools/client-runtime/state/thread-workflows";
import { RunId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { QueueBar, QueueRow, QueueSorter } from "./QueueTools";

function Queue() {
  const [ids, setIds] = useState(["one", "two", "three"].map((id) => RunId.make(id)));
  const move = (runId: RunId, from: number, to: number) => {
    const before = queuedRunDrop(
      ids.map((id) => ({ run: { id } })),
      from,
      to,
    );
    const rest = ids.filter((id) => id !== runId);
    rest.splice(before === null ? rest.length : rest.indexOf(before), 0, runId);
    setIds(rest);
  };
  return (
    <QueueSorter ids={ids} onMove={move}>
      <ol>
        {ids.map((id, index) => (
          <QueueRow
            key={id}
            id={id}
            movable
            disabled={false}
            onStep={(by) => move(id, index, index + by)}
            className="flex h-10"
          >
            {(handle) => (
              <>
                {handle}
                <span data-row>{id}</span>
              </>
            )}
          </QueueRow>
        ))}
      </ol>
    </QueueSorter>
  );
}

const order = () => [...document.querySelectorAll("[data-row]")].map((row) => row.textContent);

it("moves a waiting message with the keyboard and with the mouse", async () => {
  await using screen = await render(<Queue />);
  const handles = screen.getByRole("button", { name: "Drag to change the order" });
  (handles.nth(0).element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(order).toEqual(["two", "one", "three"]);
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(order).toEqual(["two", "three", "one"]);
  await handles.nth(2).dropTo(handles.nth(0), { steps: 10 } as never);
  await expect.poll(order).toEqual(["one", "two", "three"]);
});

it("shows why the queue waits and hides itself when there is nothing to do", async () => {
  const calls: string[] = [];
  const bar = {
    busy: false,
    onResume: () => calls.push("resume"),
    onSendAll: () => calls.push("all"),
  };
  await using screen = await render(
    <QueueBar {...bar} heldReason="Paused because you stopped the agent" canSendAll />,
  );
  await expect.element(screen.getByText("Paused because you stopped the agent")).toBeVisible();
  await screen.getByRole("button", { name: "Resume" }).click();
  await screen.getByRole("button", { name: "Send all as one" }).click();
  expect(calls).toEqual(["resume", "all"]);
  await screen.rerender(<QueueBar {...bar} heldReason={null} canSendAll={false} />);
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
});
