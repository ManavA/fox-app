import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProjectCreateNewError, type ProjectCreateNewInput } from "@t3tools/contracts/project";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import { openCommandPalette } from "~/commandPaletteBus";
import { toastManager } from "~/components/ui/toast";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  publishFakeProject,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { act } from "../../../test/render";
import { finishNewProject } from "./newProjectStore";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const ROOT = "/home/sam/projects";
function environment(noProjects = false) {
  const stack = new DisposableStack();
  stack.defer(finishNewProject);
  stack.defer(() => localStorage.removeItem("fox:new-project-places:v1"));
  stack.use(
    installFakeEnvironment([], {
      newProjectsRoot: ROOT,
      homeDirectory: "/home/sam",
      scratchWorkspaceRoot: "/workspace/scratch",
      noProjects,
    }),
  );
  return stack;
}

function startDraft(id: string) {
  const draftId = DraftId.make(id);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  return draftId;
}

const trigger = () => page.getByRole("combobox", { name: "render", exact: true });
const nameField = () => page.getByRole("textbox", { name: "Project name" });

it("makes a project from the menu of a new chat and keeps what was typed and chosen", async () => {
  using _environment = environment();
  using shown = vi.spyOn(toastManager, "add");
  const asked: ProjectCreateNewInput[] = [];
  const projectId = ProjectId.make("project-bakery");
  using _create = answerRpc(WS_METHODS.projectsCreateNew, (input: ProjectCreateNewInput) => {
    asked.push(input);
    publishFakeProject(projectId, `${ROOT}/bakery`, input.name);
    return Effect.succeed({
      projectId,
      workspaceRoot: `${ROOT}/bakery`,
      commitError: "Git could not sign.",
    });
  });
  const draftId = startDraft("draft-new-project");
  useComposerDraftStore.getState().setPrompt(draftId, "Make a price list");
  await using app = await openApp(`/draft/${draftId}`);

  await trigger().click();
  const options = page.getByRole("option");
  await expect.element(page.getByRole("option", { name: "New project…" })).toBeVisible();
  expect(
    options
      .elements()
      .map((option) => option.textContent)
      .slice(-3),
  ).toEqual(["New project…", "Open a folder…", "Start without a project"]);
  await page.getByRole("option", { name: "New project…" }).click();

  await expect.element(nameField()).toHaveFocus();
  await expect.element(page.getByText("in ~/projects", { exact: true })).toBeVisible();
  await userEvent.keyboard("Bakery{Enter}");
  await expect.element(page.getByRole("combobox", { name: "Bakery", exact: true })).toBeVisible();
  expect(asked).toEqual([{ name: "Bakery", exactName: true }]);
  expect(shown).not.toHaveBeenCalled();
  expect(app.router.state.location.pathname).toBe(`/draft/${draftId}`);
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(draftId)?.prompt).toBe("Make a price list");
  expect(store.getDraftSession(draftId)?.projectId).toBe(projectId);
});

it("offers the searched word as the name of a new project, and goes back with Escape", async () => {
  using _environment = environment();
  const draftId = startDraft("draft-new-project-search");
  await using _app = await openApp(`/draft/${draftId}`);
  await trigger().click();
  await page.getByPlaceholder("Search projects...").fill("garden");
  await page.getByRole("option", { name: 'New project "garden"' }).click();
  await expect.element(nameField()).toHaveValue("garden");
  await userEvent.keyboard("{Escape}");
  await expect.element(nameField()).not.toBeInTheDocument();
  await expect.element(trigger()).toBeVisible();
});

it.each([
  ["name-taken", "A folder with this name is already here."],
  ["no-permission", `Fox cannot write to ${ROOT} on Render scenarios.`],
] as const)("says why a project was not made: %s", async (reason, text) => {
  using _environment = environment();
  using _create = answerRpc(WS_METHODS.projectsCreateNew, () =>
    Effect.fail(new ProjectCreateNewError({ reason, message: reason })),
  );
  const draftId = startDraft(`draft-new-project-${reason}`);
  await using _app = await openApp(`/draft/${draftId}`);
  await trigger().click();
  await page.getByRole("option", { name: "New project…" }).click();
  await nameField().fill("a/b");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Use a letter or a number in the name, and no slash.");
  await nameField().fill("Bakery");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alert")).toHaveTextContent(text);
  await expect.element(nameField()).toHaveValue("Bakery");
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(PROJECT_ID);
});

it("does not remember the chosen parent when folder creation fails", async () => {
  using _environment = environment();
  using _browse = answerRpc(WS_METHODS.filesystemBrowse, () =>
    Effect.succeed({
      parentPath: ROOT,
      entries: [{ name: "work", fullPath: `${ROOT}/work` }],
    }),
  );
  const asked: ProjectCreateNewInput[] = [];
  using _create = answerRpc(WS_METHODS.projectsCreateNew, (input: ProjectCreateNewInput) => {
    asked.push(input);
    return Effect.fail(new ProjectCreateNewError({ reason: "failed", message: "no" }));
  });
  const draftId = startDraft("draft-new-project-place");
  await using _app = await openApp(`/draft/${draftId}`);
  await trigger().click();
  await page.getByRole("option", { name: "New project…" }).click();
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByRole("button", { name: "work" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(page.getByText("in ~/projects/work", { exact: true })).toBeVisible();
  await nameField().fill("Bakery");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(asked).toEqual([{ name: "Bakery", exactName: true, parentPath: "~/projects/work/" }]),
  );
  await expect.element(page.getByRole("alert")).toHaveTextContent("The project could not be made.");
  expect(localStorage.getItem("fox:new-project-places:v1")).toBeNull();
});

it("follows the folder field up to the home folder, and stops at a folder that is missing", async () => {
  using _environment = environment();
  using _browse = answerRpc(WS_METHODS.filesystemBrowse, () =>
    Effect.succeed({ parentPath: ROOT, entries: [{ name: "work", fullPath: `${ROOT}/work` }] }),
  );
  const draftId = startDraft("draft-new-project-up");
  await using _app = await openApp(`/draft/${draftId}`);
  await trigger().click();
  await page.getByRole("option", { name: "New project…" }).click();
  await nameField().fill("Bakery");
  const create = page.getByRole("button", { name: "Create", exact: true });
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByRole("button", { name: "Up", exact: true }).click();
  await expect.element(page.getByText("in ~", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "work" })).toBeVisible();
  const folder = page.getByRole("textbox", { name: "Folder path" });
  await folder.fill("~/nowhere");
  await expect.element(page.getByText("This folder does not exist.")).toBeVisible();
  await expect.element(create).toBeDisabled();
  await folder.fill("~/work");
  await expect.element(page.getByText("in ~/projects/work", { exact: true })).toBeVisible();
  await expect.element(create).toBeEnabled();
  // The folders of another place are not read yet, so the server decides.
  await folder.fill("/srv/sites");
  await expect.element(page.getByText("in /srv/sites", { exact: true })).toBeVisible();
  await expect.element(create).toBeEnabled();
});

it("sends nothing to the old project while the new one is being named", async () => {
  using _environment = environment();
  const launched = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launched);
  const draftId = startDraft("draft-new-project-send");
  useComposerDraftStore.getState().setPrompt(draftId, "Make a price list");
  await page.viewport(1280, 900);
  await using _app = await openApp(`/draft/${draftId}`);
  await trigger().click();
  await page.getByRole("option", { name: "New project…" }).click();
  await expect.element(nameField()).toHaveFocus();
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("{Enter}");
  await expect.element(nameField()).toHaveFocus();
  expect(launched).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(
    "Make a price list",
  );
  await userEvent.keyboard("{Escape}");
  await expect.element(nameField()).not.toBeInTheDocument();
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launched).toHaveBeenCalled());
});

it("goes from the search panel to the same field", async () => {
  using _environment = environment();
  const draftId = startDraft("draft-new-project-palette");
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(trigger()).toBeVisible();
  await act(() => openCommandPalette());
  await page.getByRole("dialog").getByRole("combobox").fill("new project");
  await vi.waitFor(() =>
    expect(document.querySelector("[role=option][data-highlighted]")?.textContent).toMatch(
      /^New project/,
    ),
  );
  await userEvent.keyboard("{Enter}");
  await expect.element(nameField()).toHaveFocus();
});

it("opens the folders of this computer from the menu", async () => {
  using _environment = environment();
  using _browse = answerRpc(WS_METHODS.filesystemBrowse, () =>
    Effect.succeed({
      parentPath: "/home/sam",
      entries: [{ name: "letters", fullPath: "/home/sam/letters" }],
    }),
  );
  const draftId = startDraft("draft-open-folder");
  await using _app = await openApp(`/draft/${draftId}`);
  await trigger().click();
  await page.getByRole("option", { name: "Open a folder…" }).click();
  await expect
    .element(page.getByRole("dialog").getByRole("option", { name: "letters" }))
    .toBeVisible();
});

it("offers the ways to start on the page while there is no project", async () => {
  using _environment = environment(true);
  const projectId = ProjectId.make("project-first");
  using _create = answerRpc(WS_METHODS.projectsCreateNew, (input: ProjectCreateNewInput) => {
    publishFakeProject(projectId, `${ROOT}/first`, input.name);
    return Effect.succeed({ projectId, workspaceRoot: `${ROOT}/first` });
  });
  await using _app = await openApp("/");
  await expect
    .element(page.getByRole("button", { name: "Open a folder", exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Start without a project" })).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: "New project", exact: true }).click();
  await nameField().fill("First");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("combobox", { name: "First", exact: true })).toBeVisible();
});

it("finds the speed of the model in the search panel", async () => {
  using _environment = environment();
  const draftId = startDraft("draft-speed-palette");
  await page.viewport(1280, 900);
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(trigger()).toBeVisible();
  await act(() => openCommandPalette());
  await page.getByRole("dialog").getByRole("combobox").fill("speed");
  await vi.waitFor(() =>
    expect(document.querySelector("[role=option][data-highlighted]")?.textContent).toMatch(
      /^Speed/,
    ),
  );
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Speed: Standard only")).toBeVisible();
});
