import "~/index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scopeProject } from "@t3tools/client-runtime/state/models";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ({ threadRef }) => ({
    openMenu: () => openMenu(threadRef?.threadId),
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

import { page } from "vite-plus/test/browser";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { render, stubGlobal } from "../../../test/render";
import {
  __setClientSettingsForTests,
  getClientSettings,
  persistClientSettingsPatch,
} from "../../hooks/useSettings";
import { cycleChatDetail, readChatDetail, setChatDetail } from "../../chatDetailStore";
import { ChatHeader } from "./ChatHeader";

const CHAT = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));

function header(title: string) {
  const environmentId = EnvironmentId.make("environment");
  return (
    <>
      <ChatHeader
        inTitleRow={false}
        activeThreadEnvironmentId={environmentId}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Chat actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Chat title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Chat actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Chat actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Chat title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Chat title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Chat actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("opens the thread menu on a desktop title click without waiting", async () => {
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Chat actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  await screen.getByRole("button", { name: "Chat actions for New thread" }).dblClick();
  const input = screen.getByRole("textbox", { name: "Chat title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", recordEscape),
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  expect(persisted.title).toBe("New thread");
  // An open tooltip may consume the key first; an unhandled Escape must never arrive.
  expect(windowEscapes).not.toContain(false);
});

it("does not open the current thread's menu when the parent is right-clicked", async () => {
  openMenu.mockClear();
  await using screen = await render(
    <ChatHeader
      inTitleRow={false}
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Child thread"
      isServerThread
      activeProject={null}
      originTitle="Parent thread"
      originDescription="Open parent chat: Parent thread"
      onOpenOrigin={() => {}}
      originThreadEnvironmentId={EnvironmentId.make("environment")}
      originThreadId={ThreadId.make("parent")}
      rightPanelOpen={false}
    />,
  );
  await screen
    .getByRole("button", { name: "Open parent chat: Parent thread" })
    .click({ button: "right" });
  expect(openMenu).not.toHaveBeenCalledWith("thread");
  expect(openMenu).toHaveBeenLastCalledWith("parent");

  await screen
    .getByRole("button", { name: "Chat actions for Child thread" })
    .click({ button: "right" });
  expect(openMenu).toHaveBeenLastCalledWith("thread");
});

it("changes how much of the agent's work chats show", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Chat detail: Answer first" }).click();
  await expect
    .element(page.getByText("Applies to the whole chat, also earlier messages."))
    .toBeVisible();
  await page.getByRole("menuitemradio", { name: /^Full output/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Chat detail: Full output" }))
    .toBeVisible();
  expect(readChatDetail(scopedThreadKey(CHAT))).toBe("everything");
  expect(getClientSettings().chatDetail).toBe("brief");

  // What the shortcut and the command palette run.
  cycleChatDetail(CHAT);
  await expect
    .element(screen.getByRole("button", { name: "Chat detail: Answer first" }))
    .toBeVisible();
});

it("keeps chat controls as labelled icons in a narrow pane", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  const environmentId = EnvironmentId.make("environment");
  await using screen = await render(
    <div style={{ display: "flex", width: 430 }}>
      <ChatHeader
        inTitleRow={false}
        activeThreadEnvironmentId={environmentId}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle="Fix login redirects"
        activeProject={scopeProject(environmentId, {
          id: ProjectId.make("project"),
          title: "Website",
          workspaceRoot: "/website",
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-03-17T19:12:28.000Z",
          updatedAt: "2026-03-17T19:12:28.000Z",
        })}
        isServerThread
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen
      />
    </div>,
  );
  await expect.element(screen.getByRole("button", { name: "Check & search" })).toBeVisible();
  await expect.element(screen.getByText("Check & search", { exact: true })).not.toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Chat detail: Answer first" }))
    .toBeVisible();
  await expect.element(screen.getByText("Answer first", { exact: true })).not.toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Fix login redirects" })).toBeVisible();
});

it("keeps the chat detail choices and omits the transcript toggle in the Terminal look", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, look: "terminal" });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: /^Chat detail:/ }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Full output" })).toBeVisible();
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: /Terminal view/ }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");

  cycleChatDetail(CHAT);
  cycleChatDetail(CHAT);
  await persistClientSettingsPatch({ look: "standard" }, async () => {});
  await screen.getByRole("button", { name: "Chat detail: Full output" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: /^Full output/ })).toBeVisible();
  await page.getByRole("menuitem", { name: "More" }).click();
  await expect.element(page.getByRole("menuitemcheckbox", { name: "Terminal view" })).toBeVisible();
  setChatDetail(CHAT, "brief");
});
