import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CodeGraphResult } from "@t3tools/contracts/project";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { CodeGraphPanel } from "./CodeGraphPanel";
import "../../index.css";

const query = vi.hoisted(() => vi.fn<(relation: string, cursor?: number) => CodeGraphResult>());

vi.mock(import("../../state/filesystem"), async (original) => {
  const actual = await original();
  const graph = Atom.family((key: string) => {
    const { relation, cursor } = JSON.parse(key) as { relation: string; cursor?: number };
    return Atom.make(AsyncResult.success(query(relation, cursor)));
  });
  return {
    ...actual,
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      codeGraph: (target) => graph(JSON.stringify(target.input)),
    },
  };
});

const threadRef = {
  environmentId: EnvironmentId.make("graph-environment"),
  threadId: ThreadId.make("graph-thread"),
};
const projectId = ProjectId.make("graph-project");
const empty = { version: 1, status: "ok", stale: false, edges: [], matches: [] } as const;

describe("Code graph", () => {
  it("shows confidence and stale results, pages impact, and opens the selected line", async () => {
    using _panelStore = {
      [Symbol.dispose]() {
        useRightPanelStore.setState(useRightPanelStore.getInitialState());
      },
    };
    const insert = vi.fn(() => true).mockReturnValueOnce(false);
    query.mockImplementation((relation, cursor) => {
      if (relation === "callers") {
        return {
          ...empty,
          stale: true,
          incomplete: true,
          target: { name: "enqueue", path: "src/queue.ts", line: 4 },
          edges: [
            { name: "dispatch", path: "src/dispatch.ts", line: 12, confidence: "certain" },
            {
              name: "send",
              path: "src/send.ts",
              line: 8,
              confidence: "certain",
              evidence: "tree-sitter-guess",
            },
          ],
        };
      }
      return cursor === undefined
        ? {
            ...empty,
            nextCursor: 7,
            edges: [{ name: "dispatch", path: "src/dispatch.ts", line: 12, confidence: "certain" }],
          }
        : {
            ...empty,
            edges: [{ name: "deliver", path: "src/deliver.ts", line: 42, confidence: "likely" }],
          };
    });
    await using screen = await render(
      <CodeGraphPanel
        projectId={projectId}
        threadRef={threadRef}
        isServerThread
        onInsertContext={insert}
      />,
    );
    await screen.getByRole("button", { name: "Code graph" }).click();
    const panel = page.getByRole("dialog", { name: "Code graph" });
    await panel.getByRole("textbox", { name: "Symbol" }).fill("enqueue");
    await panel.getByRole("button", { name: "Search" }).click();
    await expect.element(panel.getByText("Certain", { exact: true })).toBeVisible();
    await expect.element(panel.getByText("Guessed (tree-sitter)", { exact: true })).toBeVisible();
    await expect.element(panel.getByText("The index may be stale.")).toBeVisible();
    await expect.element(panel.getByText("The graph may be incomplete.")).toBeVisible();

    await panel.getByRole("button", { name: "Insert in composer" }).click();
    await expect.element(panel.getByRole("alert")).toHaveTextContent("The composer is not ready");
    await panel.getByRole("button", { name: "Insert in composer" }).click();
    expect(insert).toHaveBeenCalledWith(
      "enqueue\nsrc/queue.ts:4\nsrc/dispatch.ts:12\nsrc/send.ts:8",
    );
    await expect.element(panel).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Code graph" }).click();
    await panel.getByRole("textbox", { name: "Symbol" }).fill("enqueue");
    await panel.getByRole("combobox", { name: "Relationship" }).selectOptions("impact");
    await panel.getByRole("button", { name: "Search" }).click();
    await panel.getByRole("button", { name: "Next page" }).click();
    await panel.getByRole("button", { name: /src\/deliver\.ts:42/ }).click();
    await expect.element(panel).not.toBeInTheDocument();
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef),
    ).toMatchObject({ kind: "file", relativePath: "src/deliver.ts", revealLine: 42 });
  });

  it("explains when fox is unavailable on the project host", async () => {
    query.mockReturnValue({ ...empty, status: "unavailable" });
    await using screen = await render(
      <CodeGraphPanel
        projectId={ProjectId.make("unavailable-project")}
        threadRef={threadRef}
        isServerThread={false}
      />,
    );
    await screen.getByRole("button", { name: "Code graph" }).click();
    const panel = page.getByRole("dialog", { name: "Code graph" });
    await panel.getByRole("textbox", { name: "Symbol" }).fill("enqueue");
    await panel.getByRole("button", { name: "Search" }).click();
    await expect.element(panel.getByText("Fox is unavailable on this environment.")).toBeVisible();
  });

  it("opens a candidate definition when a symbol is ambiguous", async () => {
    using _panelStore = {
      [Symbol.dispose]() {
        useRightPanelStore.setState(useRightPanelStore.getInitialState());
      },
    };
    query.mockReturnValue({
      ...empty,
      status: "ambiguous",
      matches: [{ name: "Run", path: "pkg/task.go", line: 9 }],
    });
    await using screen = await render(
      <CodeGraphPanel
        projectId={ProjectId.make("ambiguous-project")}
        threadRef={threadRef}
        isServerThread
      />,
    );
    await screen.getByRole("button", { name: "Code graph" }).click();
    const panel = page.getByRole("dialog", { name: "Code graph" });
    await panel.getByRole("textbox", { name: "Symbol" }).fill("Run");
    await panel.getByRole("button", { name: "Search" }).click();
    await expect
      .element(panel.getByText("Use a qualified name to identify the symbol."))
      .toBeVisible();
    await panel.getByRole("button", { name: /pkg\/task\.go:9/ }).click();
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef),
    ).toMatchObject({ kind: "file", relativePath: "pkg/task.go", revealLine: 9 });
  });
});
