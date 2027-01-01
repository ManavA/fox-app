import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import {
  answerRpc,
  type FakeDriver,
  installFakeEnvironment,
  publishFakeProject,
  publishLaunchedThread,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act } from "../../test/render";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const extra = (title: string, day: number, rest = {}) => ({
  id: ProjectId.make(`project-${title}`),
  title,
  createdAt: `2026-02-0${day}T00:00:00.000Z`,
  ...rest,
});

const PROJECTS = [
  extra("one", 1),
  extra("two", 2),
  extra("three", 3),
  extra("four", 4),
  extra("five", 5),
  extra("six", 6),
  extra("hidden", 7, { archivedAt: "2026-02-08T00:00:00.000Z" }),
  extra("scratch", 8, { workspaceRoot: "/workspace/scratch" }),
];

const section = () => page.getByTestId("sidebar-empty-projects");
const names = () =>
  page
    .getByTestId("sidebar-empty-project")
    .elements()
    .map((row) => row.querySelector("[dir]")?.textContent);
const row = (name: string) =>
  page
    .getByTestId("sidebar-empty-project")
    .getByRole("button", { name: `New chat in ${name}`, exact: true });

async function openList(byProject: boolean) {
  // "/" would open the new chat that an earlier test began.
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  await page.viewport(1280, 900);
  return openApp("/", () =>
    __setClientSettingsForTests({
      ...getClientSettings(),
      sidebarAgentsByState: !byProject,
      boringSidebarEnabled: byProject,
    }),
  );
}

it("lists the newest projects without a chat, and all of them on request", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("chat-one", 1)], {
    extraProjects: PROJECTS,
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  await using _app = await openList(false);
  await expect.element(section()).toBeVisible();
  expect(names()).toEqual(["six", "five", "four", "three", "two"]);
  await page.getByRole("button", { name: "Show all", exact: true }).click();
  expect(names()).toEqual(["six", "five", "four", "three", "two", "one"]);
});

it("shows a project that another window makes, until it has a chat", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("chat-one", 1)]);
  await using _app = await openList(false);
  await expect.element(section()).not.toBeInTheDocument();
  const id = ProjectId.make("project-bakery");
  await act(() => publishFakeProject(id, "/workspace/bakery", "bakery"));
  await expect.element(row("bakery")).toBeVisible();
  const first = threadWithHistory("chat-two", 1);
  await act(() => publishLaunchedThread({ ...first, projectId: id }));
  await expect.element(row("bakery")).not.toBeInTheDocument();
});

it("starts a chat with Return, and puts a project away without its folder", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("chat-one", 1)], {
    projectOrganization: true,
    extraProjects: [extra("bakery", 1)],
  });
  const asked: unknown[] = [];
  using _mutate = answerRpc(WS_METHODS.projectsMutate, (input) => {
    asked.push(input);
    return Effect.never;
  });
  await using app = await openList(false);
  await expect.element(row("bakery")).toBeVisible();
  (row("bakery").element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("combobox", { name: "bakery", exact: true })).toBeVisible();
  expect(app.router.state.location.pathname).toMatch(/^\/draft\//);

  await row("bakery").click({ button: "right" });
  for (const name of ["New chat", "Open terminal", "Project settings"])
    await expect.element(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Remove from the list" }).click();
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toMatchObject({ projectId: "project-bakery", archived: true });
  expect(JSON.stringify(asked[0])).not.toContain("delete");
});

it("opens a terminal in a project without a chat", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("chat-one", 1)], {
    extraProjects: [extra("bakery", 1)],
  });
  await using _app = await openList(false);
  await row("bakery").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open terminal", exact: true }).click();
  await expect.element(page.getByRole("combobox", { name: "bakery", exact: true })).toBeVisible();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-workspace-area="terminal"]')).not.toBeNull(),
  );
});

it("finds a project without a chat in the search", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("chat-one", 1)], {
    extraProjects: PROJECTS,
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  await using _app = await openList(false);
  await page.getByPlaceholder("Search").first().fill("fou");
  await vi.waitFor(() => expect(names()).toEqual(["four"]));
});

it("has a row for a new chat under an empty project in the list by project", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("chat-one", 1)], {
    extraProjects: [extra("bakery", 1)],
  });
  await using _app = await openList(true);
  const folders = page.getByTestId("sidebar-project-folder");
  await expect.element(folders.filter({ hasText: "bakery" })).toBeVisible();
  await expect.element(section()).not.toBeInTheDocument();
  await page.getByRole("button", { name: "New chat", exact: true }).last().click();
  await expect.element(page.getByRole("combobox", { name: "bakery", exact: true })).toBeVisible();
});
