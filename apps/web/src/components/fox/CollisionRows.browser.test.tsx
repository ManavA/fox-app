import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CollisionRows } from "./CollisionRows";

import { RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";

it("shows one needs-you line for a clash and opens both changes", async () => {
  const environmentId = EnvironmentId.make("collision-environment");
  const lead = ThreadId.make("lead");
  const edit = { path: "greet.ts", before: "return 0;", after: "return 1;" };
  const clash = {
    id: "greet-clash",
    kind: "both" as const,
    symbol: "greet",
    path: edit.path,
    left: { ...edit, title: "Worker A", threadIds: [ThreadId.make("worker-a")] },
    right: { ...edit, title: "Worker B", threadIds: [ThreadId.make("worker-b")] },
  };
  const subscription = orchestrationEnvironment.swarm.subscribe({
    environmentId,
    input: { clashesOnly: true },
  });
  const registry = AtomRegistry.make({
    initialValues: [
      [subscription, AsyncResult.success({ running: 0, limit: 0, swarms: [], clashes: [clash] })],
    ],
  });
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext value={registry}>
      <CollisionRows
        environmentId={environmentId}
        threadId={lead}
        workerThreadIds={new Set([clash.left.threadIds[0]!, clash.right.threadIds[0]!])}
      />
    </RegistryContext>,
  );
  const line = screen.getByRole("button", { name: /Clashes with Worker A \/ Worker B: greet/ });
  await expect.element(line).toBeVisible();
  await expect.element(line).toHaveClass(/text-warning-foreground/);
  await expect.element(line.getByTestId("clash-needs-you")).toBeVisible();
  await line.click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Worker A" })).toBeVisible();
  await expect.element(dialog.getByRole("heading", { name: "Worker B" })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Tell both" })).toBeVisible();
});
