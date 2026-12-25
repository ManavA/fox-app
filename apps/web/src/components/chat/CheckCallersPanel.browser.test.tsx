import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CheckCallersResult } from "@t3tools/contracts/project";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { CheckCallersPanel } from "./CheckCallersPanel";
import "../../index.css";

const query = vi.hoisted(() => vi.fn<() => AsyncResult.AsyncResult<CheckCallersResult>>());

vi.mock(import("../../state/filesystem"), async (original) => {
  const actual = await original();
  const checks = Atom.family((_key: string) => Atom.make(() => query()).pipe(Atom.setIdleTTL(0)));
  return {
    ...actual,
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      checkCallers: (target) => checks(JSON.stringify(target)),
    },
  };
});

const threadRef = {
  environmentId: EnvironmentId.make("check-environment"),
  threadId: ThreadId.make("check-thread"),
};
const projectId = ProjectId.make("check-project");

function setup(result: AsyncResult.AsyncResult<CheckCallersResult>) {
  query.mockReset().mockReturnValue(result);
}

describe("Check callers", () => {
  it("shows misses on demand and opens their workspace location", async () => {
    setup(
      AsyncResult.success({
        status: "misses",
        callers: [{ path: "src/dispatch.ts", line: 12, caller: "dispatch", target: "enqueue" }],
        omitted: 2,
      }),
    );
    using _panelStore = {
      [Symbol.dispose]() {
        useRightPanelStore.setState(useRightPanelStore.getInitialState());
      },
    };
    await using screen = await render(
      <CheckCallersPanel projectId={projectId} threadRef={threadRef} />,
    );
    expect(query).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Check callers" }).click();
    const panel = page.getByRole("dialog", { name: "Check callers" });
    await expect.element(panel.getByText("2 more callers omitted.")).toBeVisible();
    await panel.getByRole("button", { name: /dispatch.*enqueue.*src\/dispatch\.ts:12/ }).click();
    await expect.element(panel).not.toBeInTheDocument();
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef),
    ).toMatchObject({ kind: "file", relativePath: "src/dispatch.ts", revealLine: 12 });

    query.mockReturnValue(AsyncResult.success({ status: "clean", callers: [], omitted: 0 }));
    await screen.getByRole("button", { name: "Check callers" }).click();
    await expect.element(panel.getByText("No untouched certain callers found.")).toBeVisible();
  });

  it("shows progress while checking", async () => {
    setup(AsyncResult.initial(true));
    await using screen = await render(
      <CheckCallersPanel projectId={projectId} threadRef={threadRef} />,
    );
    await screen.getByRole("button", { name: "Check callers" }).click();
    await expect.element(page.getByRole("status").getByText("Checking callers…")).toBeVisible();
  });

  it.each([
    ["unavailable", "Fox is unavailable on this environment."],
    ["unindexed", "This workspace needs its own Fox index."],
    ["error", "Could not check callers."],
  ] as const)("explains a check with status %s", async (status, message) => {
    setup(AsyncResult.success({ status, callers: [], omitted: 0 }));
    await using screen = await render(
      <CheckCallersPanel projectId={projectId} threadRef={threadRef} />,
    );
    await screen.getByRole("button", { name: "Check callers" }).click();
    await expect.element(page.getByText(message)).toBeVisible();
  });
});
