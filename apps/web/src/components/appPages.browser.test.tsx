import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act } from "../../test/render";
import { startMainAppLocationTracking } from "./sidebar/mainAppLocation";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Stands in for the server connection.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const first = { ...threadWithHistory("first-chat", 1), title: "First chat" };
const second = {
  ...threadWithHistory("second-chat", 1),
  title: "Second chat",
  issues: [
    {
      tracker: IssueTrackerKind.make("linear"),
      host: "linear.app",
      scope: "example",
      key: "ABC-1",
      projectId: PROJECT_ID,
      url: "https://linear.app/example/issue/ABC-1",
      source: "manual" as const,
      linkedAt: "2026-01-01T00:00:00.000Z",
      displayKey: "ABC-1",
      title: "Login loops",
    },
  ],
};
const pathOf = (id: string) => `/${ENVIRONMENT_ID}/${id}`;

async function open(start: string) {
  await page.viewport(1280, 800);
  const environment = installFakeEnvironment([first, second], {
    repositoryIdentity: {
      canonicalKey: "github.com/acme/app",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/app.git",
      },
    },
  });
  await using made = new AsyncDisposableStack();
  made.defer(() => environment[Symbol.dispose]());
  const app = await openApp(start, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  made.use(app);
  const stop = startMainAppLocationTracking(app.router);
  made.defer(stop);
  const path = () => app.router.state.location.pathname;
  await expect.element(page.getByRole("tab", { name: "First chat" })).toBeVisible();
  const go = async (to: string) => {
    await act(() => app.router.navigate({ href: to }));
    await vi.waitFor(() => expect(path().startsWith(to)).toBe(true));
  };
  const open = made.move();
  return { path, go, router: app.router, [Symbol.asyncDispose]: () => open.disposeAsync() };
}

const row = (id: string) =>
  page.elementLocator(document.querySelector(`[data-thread-item="${ENVIRONMENT_ID}:${id}"]`)!);

const WINDOWS = [
  "/usage",
  "/settings",
  "/scheduled-tasks",
  "/memory",
  "/bots",
  "/help",
  "/walkthrough",
] as const;
const PAGES = [...WINDOWS, "/pull-requests", "/issues"] as const;

it.each(PAGES)(
  "leaves %s with one click on the tab, a chat or New chat, and with Esc",
  async (to) => {
    await using app = await open(pathOf(first.id));
    const tab = page.getByRole("tab", { name: "First chat" });
    const hasTabs = (WINDOWS as readonly string[]).includes(to);
    const ways: [string, () => Promise<unknown>, string][] = [
      ...(hasTabs
        ? ([
            ["open tab", () => tab.click(), pathOf(first.id)],
            [
              "Esc on the tab",
              async () => {
                tab.element().focus();
                await userEvent.keyboard("{Escape}");
              },
              pathOf(first.id),
            ],
          ] as [string, () => Promise<unknown>, string][])
        : []),
      // The search field of the guide has the focus, and the first Esc leaves it.
      [
        "Esc",
        () => userEvent.keyboard(to === "/help" ? "{Escape}{Escape}" : "{Escape}"),
        pathOf(first.id),
      ],
      ["same chat", () => row(first.id).click(), pathOf(first.id)],
      ["other chat", () => row(second.id).click(), pathOf(second.id)],
      ["new chat", () => page.getByRole("button", { name: "New chat" }).first().click(), "/draft/"],
    ];
    for (const [name, leave, target] of ways) {
      await app.go(pathOf(first.id));
      await app.go(to);
      if (hasTabs) await expect.element(page.getByRole("dialog").first()).toBeVisible();
      await leave();
      await vi.waitFor(() => expect(`${name}: ${app.path()}`).toContain(`${name}: ${target}`));
    }
  },
);

it("leaves the workflows with Esc", async () => {
  await using app = await open(pathOf(first.id));
  await app.go("/workflows");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(app.path()).toBe(pathOf(first.id)));
});

it("leaves only the field when its own Esc takes the field away", async () => {
  await using app = await open(pathOf(first.id));
  await app.go("/workflows");
  const field = document.createElement("input");
  field.addEventListener("keydown", () => field.remove());
  document.body.append(field);
  field.focus();
  let presses = 0;
  const leftAt: number[] = [];
  const stop = app.router.subscribe("onBeforeNavigate", () => leftAt.push(presses));
  for (presses = 1; presses <= 2; presses++) await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(app.path()).toBe(pathOf(first.id)));
  stop();
  expect(leftAt).toEqual([2]);
});

it.each([
  ["Pull requests", "/pull-requests"],
  ["Issues", "/issues"],
])("closes %s with its own entry", async (name, path) => {
  await using app = await open(pathOf(first.id));
  const entry = page.getByRole("button", { name, exact: true }).first();
  await entry.click();
  await vi.waitFor(() => expect(app.path()).toBe(path));
  await entry.click();
  await vi.waitFor(() => expect(app.path()).toBe(pathOf(first.id)));
});

it("leaves a half-written scheduled task with one click and keeps its text", async () => {
  await using app = await open(pathOf(first.id));
  await app.go("/scheduled-tasks");
  const create = page.getByRole("button", { name: "New task" });
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await create.click();
  await prompt.fill("Read the new issues");
  await userEvent.keyboard("{Escape}");
  await expect.element(prompt).toHaveValue("Read the new issues");
  await row(second.id).click();
  await vi.waitFor(() => expect(app.path()).toBe(pathOf(second.id)));

  await app.go("/scheduled-tasks");
  await create.click();
  await expect.element(prompt).toHaveValue("Read the new issues");
  await page.getByRole("tab", { name: "First chat" }).click();
  await vi.waitFor(() => expect(app.path()).toBe(pathOf(first.id)));

  await app.go("/scheduled-tasks");
  await create.click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await create.click();
  await expect.element(prompt).toHaveValue("");
});

it.each(["Usage", "Settings", "Scheduled tasks"])("closes %s with its own entry", async (name) => {
  await using app = await open(pathOf(first.id));
  const entry = page.getByRole("button", { name, exact: true }).first();
  await entry.click();
  await expect.element(page.getByRole("dialog", { name })).toBeVisible();
  await entry.click();
  await vi.waitFor(() => expect(app.path()).toBe(pathOf(first.id)));
});

it("leaves a field with the first Esc and keeps the text of the message", async () => {
  await using app = await open(pathOf(first.id));
  const composer = () => document.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
  await userEvent.click(composer());
  await userEvent.keyboard("half a thought");
  await app.go("/settings");
  const search = page.getByRole("dialog").getByRole("combobox").first();
  await search.click();
  await userEvent.keyboard("{Escape}");
  expect(app.path()).toMatch(/^\/settings/);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(app.path()).toBe(pathOf(first.id)));
  expect(composer().textContent).toContain("half a thought");
});
