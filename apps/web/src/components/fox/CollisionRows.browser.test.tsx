import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { orchestrationEnvironment } from "../../state/orchestration";
import { ClashLine, ClashList, ClashMark } from "./CollisionRows";

const environmentId = EnvironmentId.make("collision-environment");
const own = ThreadId.make("own");
const edit = { path: "greet.ts", before: "return 0;", after: "return 1;" };
const side = (name: string) => ({ ...edit, title: name, threadIds: [ThreadId.make(name)] });
const clash = (left: string, right: string, symbol = "greet"): CollisionClash => ({
  id: `${left}:${right}:${symbol}`,
  kind: "both",
  symbol,
  path: edit.path,
  left: side(left),
  right: side(right),
});

async function show(clashes: ReadonlyArray<CollisionClash>, children: ReactNode) {
  const data = AsyncResult.success({ running: 0, limit: 0, swarms: [], clashes });
  const registry = AtomRegistry.make({
    initialValues: [{ clashesOnly: true }, { threadId: own }].map((input) => [
      orchestrationEnvironment.swarm.subscribe({ environmentId, input }),
      data,
    ]),
  });
  const screen = await render(<RegistryContext value={registry}>{children}</RegistryContext>);
  return Object.assign(screen, {
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      registry.dispose();
    },
  });
}

const several = [clash("own", "One"), clash("own", "One", "leave"), clash("Two", "own")];

it("shows one mark for all clashes of a chat and opens the list without opening the chat", async () => {
  const openChat = vi.fn();
  await using screen = await show(
    several,
    <div onClick={openChat}>
      <ClashMark environmentId={environmentId} threadId={own} />
    </div>,
  );
  const mark = screen.getByRole("button", { name: "Changes the same lines as 2 chats" });
  await expect.element(mark).toBeVisible();
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);
  await mark.click();
  await expect.element(page.getByRole("menuitem", { name: /One.*leave/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /Two/ }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Two", exact: true })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Tell both" })).toBeVisible();
  (dialog.getByRole("heading", { name: "Two", exact: true }).element() as HTMLElement).click();
  expect(openChat).not.toHaveBeenCalled();
});

it("names the other chat when there is only one, and the place when they clash once", async () => {
  const line = (clashes: ReadonlyArray<CollisionClash>) =>
    show(clashes, <ClashLine environmentId={environmentId} threadId={own} />);
  await using once = await line([clash("own", "One")]);
  await expect
    .element(once.getByRole("button", { name: "Changes the same lines as One: greet" }))
    .toBeVisible();
  await using twice = await line(several.slice(0, 2));
  await expect
    .element(twice.getByRole("button", { name: "Changes the same lines as One", exact: true }))
    .toBeVisible();
});

it("shows nothing for a chat without a clash", async () => {
  await using screen = await show(
    [clash("One", "Two")],
    <ClashMark environmentId={environmentId} threadId={own} />,
  );
  expect(screen.container.querySelector("button")).toBeNull();
});

it("marks the row of a chat whose own workers clash", async () => {
  await using screen = await show(
    [clash("One", "Two")],
    <ClashMark
      environmentId={environmentId}
      threadId={own}
      workerThreadIds={new Set(["One", "Two"])}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "2 chats of this group change the same lines" }))
    .toBeVisible();
});

it("says it in one line in the chat and as a list in Changes", async () => {
  await using screen = await show(
    several,
    <>
      <ClashLine environmentId={environmentId} threadId={own} />
      <ClashList environmentId={environmentId} threadId={own} />
    </>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Changes the same lines as 2 other chats" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Clashes with One: leave" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Clashes with Two: greet" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
});
