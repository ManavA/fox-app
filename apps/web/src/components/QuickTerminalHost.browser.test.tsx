import "../index.css";
import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { scopeProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type DesktopBridge, QUICK_TERMINAL_MENU_ACTION } from "@t3tools/contracts/ipc";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { environmentProjects } from "../state/projects";
import { useQuickTerminalStore } from "../quickTerminalStore";
import { QuickTerminalHost } from "./QuickTerminalHost";

const environmentId = EnvironmentId.make("env");
const project = scopeProject(environmentId, {
  id: ProjectId.make("shop"),
  title: "shop",
  workspaceRoot: "/work/shop",
  repositoryIdentity: null,
  defaultModelSelection: null,
  projectIcon: { kind: "monogram", text: "S", color: "blue" },
  scripts: [],
  createdAt: "2026-03-17T19:12:28.000Z",
  updatedAt: "2026-03-17T19:12:28.000Z",
});
const projectRef = scopeProjectRef(environmentId, project.id);

/** Opens the quick terminal's window as a frame of the test page. */
function stubDesktop() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const showQuickTerminal = vi.fn(async (_shown: boolean) => {});
  const allowThreadPopout = vi.fn(async (_name: string) => {});
  const previous = window.desktopBridge;
  window.desktopBridge = { showQuickTerminal, allowThreadPopout } as unknown as DesktopBridge;
  const open = vi.spyOn(window, "open").mockImplementation(() => frame.contentWindow);
  return {
    frame,
    showQuickTerminal,
    [Symbol.dispose]: () => {
      open.mockRestore();
      frame.remove();
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      useQuickTerminalStore.setState({ drop: null, projectRef: null, shown: false });
    },
  };
}

it("drops the terminal of the open project, hides it, and brings it back", async () => {
  using desktop = stubDesktop();
  const draftId = DraftId.make("draft");
  useComposerDraftStore.getState().setLogicalProjectDraftThreadId("shop", projectRef, draftId);
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/draft/$draftId" }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }),
  });
  await router.load();
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(environmentProjects.projectAtom(projectRef), project)],
  });
  registry.mount(environmentProjects.projectAtom(projectRef));
  await using _screen = await render(
    <RegistryContext value={registry}>
      <RouterContextProvider router={router}>
        <QuickTerminalHost />
      </RouterContextProvider>
    </RegistryContext>,
  );

  dispatchMenuAction(QUICK_TERMINAL_MENU_ACTION);
  await vi.waitFor(() => expect(desktop.showQuickTerminal).toHaveBeenLastCalledWith(true));
  const drop = desktop.frame.contentDocument!;
  await vi.waitFor(() => expect(drop.querySelector("header")?.textContent).toBe("shop"));
  await expect
    .poll(() => drop.querySelector("[data-terminal-owner], canvas, textarea"), { timeout: 5_000 })
    .not.toBeNull();

  // Another app is in front: the shortcut brings the terminal back instead of hiding it.
  const hasFocus = vi.spyOn(drop, "hasFocus").mockReturnValue(false);
  dispatchMenuAction(QUICK_TERMINAL_MENU_ACTION);
  await vi.waitFor(() => expect(desktop.showQuickTerminal).toHaveBeenCalledTimes(2));
  expect(desktop.showQuickTerminal).toHaveBeenLastCalledWith(true);

  hasFocus.mockReturnValue(true);
  dispatchMenuAction(QUICK_TERMINAL_MENU_ACTION);
  await vi.waitFor(() => expect(desktop.showQuickTerminal).toHaveBeenLastCalledWith(false));
  expect(window.open).toHaveBeenCalledOnce();
});
