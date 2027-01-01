import { AuthAdministrativeClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  PhoneAlertAddress,
  PhoneAlertPhone,
  TailscaleSignIn,
} from "@t3tools/contracts/phoneAlerts";
import type { SavedSkill, SavedSkillSaveInput } from "@t3tools/contracts/savedSkills";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { openCommandPalette } from "~/commandPaletteBus";
import * as primaryAuth from "~/environments/primary/auth";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import type { SetupStep } from "~/onboarding/setupSteps.logic";
import { setupStepKey } from "~/onboarding/welcomeState";
import { useSearchQueryHistoryStore } from "~/searchQueryHistoryStore";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushAuthAccess,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const first = threadWithHistory("search-first", 1);
const second = threadWithHistory("search-second", 1);
const storageKey = "t3code:thread-search-history:v1";

// Mounts the whole app on the second thread with `history` as the saved recent searches.
// Each test mounts its own app: one long flow overran the per-test timeout on slow CI runners.
async function openSearchApp(
  history: ReadonlyArray<string> = [],
  options?: Parameters<typeof installFakeEnvironment>[1],
) {
  await using stack = new AsyncDisposableStack();
  const searchHistory = useSearchQueryHistoryStore.getState();
  searchHistory.clear();
  for (const query of history) searchHistory.remember(query);
  stack.use(installFakeEnvironment([first, second], options));
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(1400, 900);
  const screen = stack.use(await openApp(`/${ENVIRONMENT_ID}/${second.id}`));
  await vi.waitFor(() => {
    expect(screen.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  return {
    app: stack.move(),
    router: screen.router,
    search: screen.getByRole("combobox", { name: "Search chats" }),
    results: screen.getByRole("listbox", { name: "Chat search results" }),
    recent: screen.getByRole("listbox", { name: "Recent searches" }),
    clearHistory: screen.getByRole("button", { name: "Clear search history" }),
    clearSearch: screen.getByRole("button", { name: "Clear chat search" }),
  };
}

it("keeps the search query and results after opening a result", async () => {
  const { app, router, search, results } = await openSearchApp();
  await using _app = app;
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await expect.element(search).toHaveValue("search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  // The mounted second row moves up, and a click on it must use its new place and query.
  await userEvent.fill(search, "search-second");
  await expect.element(results.getByRole("option")).toHaveLength(1);
  await results.getByRole("option", { name: new RegExp(second.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  expect(useSearchQueryHistoryStore.getState().queries[0]).toBe("search-second");
});

it("finds threads by the project group's name their rows show", async () => {
  const repositoryIdentity = {
    canonicalKey: "github.com/acme/render",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/acme/render.git",
    },
    name: "render",
    displayName: "acme/render",
  };
  // A group takes the repository's name only once it holds a second copy.
  const { app, search, results } = await openSearchApp([], {
    repositoryIdentity,
    extraProjects: [
      { id: ProjectId.make("project-render-copy"), title: "render-copy", repositoryIdentity },
    ],
  });
  await using _app = app;
  await userEvent.fill(search, "acme");
  await expect.element(results.getByRole("option")).toHaveLength(2);
});

it("reopens and clears recent searches", async () => {
  const { app, search, results, recent, clearSearch, clearHistory } = await openSearchApp([
    "search-",
  ]);
  await using _app = app;
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  const saved = recent.getByRole("option", { name: "search-", exact: true });
  await expect.element(saved).toBeVisible();
  await userEvent.fill(search, "no matching thread");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "no matching thread" })).toBeVisible();
  await saved.click();
  await expect.element(search).toHaveValue("search-");
  await expect.element(search).toHaveFocus();
  await expect.element(results.getByRole("option")).toHaveLength(2);
  await clearSearch.click();
  await expect.element(saved).toHaveLength(1);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(search).toHaveValue("search-");
  await userEvent.keyboard("{Escape}{Escape}");
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  await clearHistory.click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
  await expect.element(recent).not.toBeInTheDocument();
});

it("shares recent searches across tabs and keeps them for the session when storage is full", async () => {
  const { app, router, search, results, recent, clearHistory } = await openSearchApp();
  await using _app = app;
  localStorage.setItem(
    storageKey,
    JSON.stringify({ state: { queries: ["other tab"] }, version: 0 }),
  );
  await userEvent.fill(search, "current tab");
  await userEvent.keyboard("{Escape}");
  await expect.element(recent.getByRole("option", { name: "other tab" })).toBeVisible();
  localStorage.removeItem(storageKey);
  window.dispatchEvent(new StorageEvent("storage", { key: storageKey, storageArea: localStorage }));
  await expect.element(recent).not.toBeInTheDocument();

  const setItem = Storage.prototype.setItem;
  using _quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === storageKey) throw new DOMException("Storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
  await userEvent.fill(search, "search-");
  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await userEvent.fill(search, "session only");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "search-" })).toBeVisible();
  await expect.element(recent.getByRole("option", { name: "session only" })).toBeVisible();
  await clearHistory.click();
  await expect.element(recent).not.toBeInTheDocument();
});

it("widens the header icon buttons' touch targets without covering each other", async () => {
  const touch = async (enabled: boolean) => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled, maxTouchPoints: 1 });
  };
  await touch(true);
  await using _touch = { [Symbol.asyncDispose]: () => touch(false) };
  const { app } = await openSearchApp();
  await using _app = app;
  const projectsLocator = page.getByRole("combobox", { name: "Projects" });
  await expect.element(projectsLocator).toBeVisible();
  const projects = projectsLocator.element();
  const newThread = page.getByRole("button", { name: "New chat" }).element();
  const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("button");
  const box = newThread.getBoundingClientRect();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(hit(box.left + box.width / 2, box.bottom - 2)).toBe(newThread);
  const edge = projects.getBoundingClientRect();
  expect(hit(edge.right - 2, edge.top + edge.height / 2)).toBe(projects);
});

it("does not start the computer setup again while the next page loads", async () => {
  using _environment = installFakeEnvironment([]);
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  await using app = await openApp("/setup/computer");
  const setup = app.getByRole("main", { name: "Set up computer control" });
  await expect.element(setup).toBeVisible();
  const first = setup.element();
  const again: Array<Element> = [];
  const observer = new MutationObserver(() => {
    const now = setup.query();
    if (now !== null && now !== first) again.push(now);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  await app.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  observer.disconnect();
  expect(again).toEqual([]);
});

it("sets up a phone: names what is missing, then shows the phone and its test turning green", async () => {
  let address: PhoneAlertAddress = { state: "no-certificates", command: "tailscale serve" };
  let phones: ReadonlyArray<PhoneAlertPhone> = [];
  const phone = { id: "phone", label: "Safari, iOS", current: false, addedAt: "2026-01-01" };
  using _environment = installFakeEnvironment([]);
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  using _address = answerRpc("phoneAlerts.address", () => Effect.sync(() => address));
  using _status = answerRpc("phoneAlerts.status", () =>
    Effect.sync(() => ({
      publicKey: "key",
      phones,
      options: { chats: "all", onlyWhenNeeded: false, showContents: false, quietHours: null },
    })),
  );
  using _test = answerRpc("phoneAlerts.test", () =>
    Effect.sync(() => {
      phones = [{ ...phone, confirmedAt: "2026-01-02" }];
      return { result: "sent" };
    }),
  );
  await using app = await openApp("/settings/general");
  await app.getByRole("button", { name: "Set up", exact: true }).click();
  const setup = page.getByRole("dialog");
  await expect.element(setup.getByText(/turn on MagicDNS and HTTPS Certificates/)).toBeVisible();
  await expect
    .element(setup.getByRole("button", { name: "Show the code" }))
    .not.toBeInTheDocument();

  address = { state: "ready", url: "https://fox.example.ts.net/" };
  await expect
    .element(setup.getByRole("button", { name: "Show the code" }), { timeout: 10_000 })
    .toBeVisible();
  phones = [{ ...phone, confirmedAt: null }];
  await expect.element(setup.getByText("Not tested yet"), { timeout: 10_000 }).toBeVisible();
  await setup.getByRole("button", { name: "Send a test" }).click();
  await expect
    .element(setup.getByText("Works. The test message arrived."), { timeout: 10_000 })
    .toBeVisible();
});

it("saves a chat as a skill only after the draft was read, and shows what it replaces", async () => {
  const old = { name: "release-notes", description: "Use when releasing.", instructions: "Old." };
  let saved: ReadonlyArray<SavedSkill> = [{ projectId: null, ...old }];
  let drafts = 0;
  using _draft = answerRpc("savedSkills.draft", () =>
    Effect.sync(() => {
      drafts++;
      return { ...old, instructions: "New steps." };
    }),
  );
  using _list = answerRpc("savedSkills.list", () => Effect.sync(() => saved));
  using _save = answerRpc("savedSkills.save", (input) =>
    Effect.sync(() => {
      const { projectId, skill, replaces } = input as SavedSkillSaveInput;
      if (replaces === null) return { _tag: "Exists", current: saved[0] };
      saved = [{ projectId, ...skill }];
      return { _tag: "Saved" };
    }),
  );
  const { app } = await openSearchApp();
  await using _app = app;
  await userEvent.keyboard("{Control>}k{/Control}");
  await page.getByRole("dialog").getByRole("combobox").fill("save as skill");
  await page.getByRole("option", { name: /Save as skill/ }).click();

  const dialog = page.getByRole("dialog", { name: "Save as skill" });
  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await expect.element(instructions).toHaveValue("New steps.");
  await userEvent.fill(instructions, "New steps, corrected.");
  await dialog.getByRole("radio", { name: "In all projects" }).click();
  await dialog.getByRole("button", { name: "Save skill" }).click();

  const change = dialog.getByRole("group", { name: "Changes to the saved skill" });
  await expect.element(change.getByText("- Old.")).toBeVisible();
  await expect.element(change.getByText("+ New steps, corrected.")).toBeVisible();
  expect(saved[0]?.instructions).toBe("Old.");
  await dialog.getByRole("button", { name: "Replace it" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(saved).toEqual([{ projectId: null, ...old, instructions: "New steps, corrected." }]);
  expect(drafts).toBe(1);
});

async function openSetup(path: string, step: SetupStep) {
  await using stack = new AsyncDisposableStack();
  localStorage.setItem(setupStepKey(ENVIRONMENT_ID), JSON.stringify(step));
  stack.defer(() => localStorage.removeItem(setupStepKey(ENVIRONMENT_ID)));
  stack.use(installFakeEnvironment([]));
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(1280, 800);
  const screen = stack.use(await openApp(path));
  return { app: stack.move(), screen, title: screen.getByRole("heading", { level: 1 }) };
}

it("opens from the command palette, and Close goes back without finishing", async () => {
  const { app, screen, title } = await openSetup("/settings/about", "look");
  await using _app = app;
  await expect.element(screen.getByText("Welcome page")).toBeVisible();
  openCommandPalette();
  await userEvent.fill(page.getByTestId("command-palette").getByRole("combobox"), "tour");
  await page.getByRole("option", { name: /^Open setup/ }).click();
  await expect.element(title).toHaveTextContent("Welcome to Fox");

  await screen.getByRole("button", { name: "Close setup" }).click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe("/settings/about"));
  // Opened again, setup starts over.
  expect(localStorage.getItem(setupStepKey(ENVIRONMENT_ID))).toBeNull();
});

it("comes back to the open step from the computer control page", async () => {
  const { app, screen, title } = await openSetup(`/welcome#agents:${ENVIRONMENT_ID}`, "look");
  await using _app = app;
  await expect.element(title).toHaveTextContent("Welcome to Fox");
  await screen.router.navigate({
    to: "/setup/computer",
    search: { machine: ENVIRONMENT_ID, from: "welcome" },
  });
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(title).toHaveTextContent("Welcome to Fox");
  expect(screen.router.history.canGoBack()).toBe(false);
});

/** A stream that the test writes to; each subscription starts again with `first`. */
function pushStream<A>(first: ReadonlyArray<A>) {
  let controller: ReadableStreamDefaultController<A> | null = null;
  return {
    push: (value: A) => controller?.enqueue(value),
    isOpen: () => controller !== null,
    stream: Stream.fromReadableStream({
      evaluate: () =>
        new ReadableStream<A>({
          start: (opened) => {
            controller = opened;
            for (const value of first) opened.enqueue(value);
          },
          cancel: () => {
            controller = null;
          },
        }),
      onError: (cause) => cause,
    }),
  };
}

/** The phone page of Sharing & access for the owner of this computer, with a device list the test can change. */
async function openPhoneStep(address: () => PhoneAlertAddress) {
  await using stack = new AsyncDisposableStack();
  const revoked: Array<unknown> = [];
  let codes = 0;
  stack.use(
    installFakeEnvironment([], {
      scopes: AuthAdministrativeClientScopes,
      posts: {
        "/api/auth/pairing-token": () => {
          codes += 1;
          return {
            id: `link-${codes}`,
            credential: `CODE${codes}`,
            expiresAt: DateTime.formatIso(DateTime.addDuration(DateTime.nowUnsafe(), "5 minutes")),
          };
        },
        "/api/auth/pairing-links/revoke": (body) => {
          revoked.push(body);
          return { revoked: true };
        },
      },
    }),
  );
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  stack.use(answerRpc("phoneAlerts.address", () => Effect.sync(address)));
  await page.viewport(1280, 800);
  const screen = stack.use(await openApp("/settings/access"));
  await screen.getByRole("button", { name: "Pair a phone or tablet" }).click();
  // The settings are a dialog too.
  const dialog = page
    .getByRole("dialog")
    .filter({ hasNot: page.getByRole("navigation", { name: "Settings sections" }) });
  return { app: stack.move(), dialog, revoked };
}

it("pairs a phone: shows a code, names the phone that joins, and withdraws the code", async () => {
  const { app, dialog, revoked } = await openPhoneStep(() => ({
    state: "ready",
    url: "https://fox.example.ts.net/",
  }));
  await using _app = app;
  await expect.element(dialog.getByText(/Waiting for the phone/)).toBeVisible();
  // Back shows the ways, and the code nobody can see any more stops working.
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect.element(dialog.getByRole("radio", { name: /Tailscale/ })).toBeChecked();
  await vi.waitFor(() => expect(revoked).toContainEqual({ id: "link-1" }));
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect.element(dialog.getByText(/Waiting for the phone/)).toBeVisible();

  const now = DateTime.nowUnsafe();
  pushAuthAccess({
    version: 1,
    revision: 2,
    type: "clientUpserted",
    payload: {
      sessionId: AuthSessionId.make("phone"),
      subject: "client",
      scopes: [],
      method: "bearer-access-token",
      client: { deviceType: "mobile", os: "iOS", browser: "Safari" },
      issuedAt: now,
      expiresAt: now,
      lastConnectedAt: now,
      connected: true,
      current: false,
    },
  });
  await expect.element(dialog.getByRole("heading", { name: "Paired" })).toBeVisible();
  await expect.element(dialog.getByText(/iOS · Safari can now use Fox/)).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("signs in to Tailscale from the phone page, and cancelling ends the wait", async () => {
  let address: PhoneAlertAddress = {
    state: "tailscale-off",
    waitsFor: "sign-in",
    command: "tailscale serve",
  };
  const { app, dialog } = await openPhoneStep(() => address);
  await using _app = app;
  const signIn = pushStream<TailscaleSignIn>([{ state: "opening" }]);
  using _signIn = answerRpc("phoneAlerts.tailscaleSignIn", () => signIn.stream);
  using open = vi.spyOn(window, "open").mockReturnValue(null);

  await dialog.getByText("Tailscale, from anywhere").click();
  await dialog.getByRole("button", { name: "Sign in to Tailscale" }).click();
  await vi.waitFor(() => expect(signIn.isOpen()).toBe(true));
  signIn.push({ state: "waiting", url: "https://login.example/a/1" });
  await expect.element(dialog.getByText(/Waiting for you to sign in/)).toBeVisible();
  expect(open).toHaveBeenCalledOnce();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog.getByText(/Sign-in cancelled/)).toBeVisible();
  await vi.waitFor(() => expect(signIn.isOpen()).toBe(false));

  await dialog.getByRole("button", { name: "Sign in to Tailscale" }).click();
  await vi.waitFor(() => expect(signIn.isOpen()).toBe(true));
  address = { state: "ready", url: "https://fox.example.ts.net/" };
  signIn.push({ state: "signed-in" });
  await expect.element(dialog.getByText(/Waiting for the phone/)).toBeVisible();
});

const KEEP_TERMINALS = "Keep terminals running when Fox restarts";

it("keeps terminals running once turned on, after saying what ends and that running terminals stay", async () => {
  using _environment = installFakeEnvironment([], { terminalHost: "available" });
  const patches: unknown[] = [];
  using _update = answerRpc("server.updateSettings", (input) => {
    patches.push(input);
    return Effect.never;
  });
  await using app = await openApp("/settings/maintenance");
  const control = app.getByRole("switch", { name: KEEP_TERMINALS });
  await expect.element(control).toHaveAttribute("aria-checked", "false");
  await expect.element(page.getByText(/agents in a terminal end/)).toBeVisible();
  await expect.element(page.getByText(/never ends a running one/)).toBeVisible();
  await control.click();
  await expect.poll(() => patches).toMatchObject([{ patch: { terminalHost: true } }]);
});

it("shows that switch off with the reason where terminals cannot be kept", async () => {
  using _environment = installFakeEnvironment([], {
    terminalHost: "old-linux",
    settings: { terminalHost: true },
  });
  await using app = await openApp("/settings/maintenance");
  const control = app.getByRole("switch", { name: KEEP_TERMINALS });
  await expect.element(page.getByText("Needs Linux 6.5 or later.")).toBeVisible();
  await expect.element(control).toHaveAttribute("aria-disabled", "true");
  await expect.element(control).toHaveAttribute("aria-checked", "false");
});

it("shows matching actions and settings below the chats", async () => {
  const { app, router, search, results } = await openSearchApp();
  await using _app = app;
  const more = page.getByRole("listbox", { name: "Actions and settings" });
  await expect.element(more).not.toBeInTheDocument();
  await userEvent.fill(search, "how much text");
  await expect.element(more.getByRole("option", { name: "Settings: Chat detail" })).toBeVisible();
  await userEvent.fill(search, "search-first");
  await expect.element(results.getByRole("option")).toHaveLength(1);
  expect(
    results.element().compareDocumentPosition(more.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  await userEvent.fill(search, "text size");
  const textSize = more.getByRole("option", { name: "Settings: Interface font" });
  await expect.element(textSize).toBeVisible();
  while (textSize.element().getAttribute("aria-selected") !== "true") {
    await userEvent.keyboard("{ArrowDown}");
  }
  expect(search.element().getAttribute("aria-activedescendant")).toBe(textSize.element().id);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/appearance"), {
    timeout: 10_000,
  });
  await expect.element(search).toHaveValue("");
});

it("searches everywhere with the typed words", async () => {
  const { app, search } = await openSearchApp();
  await using _app = app;
  await userEvent.fill(search, "race");
  await page.getByRole("option", { name: "Search everywhere" }).click();
  await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveValue("race");
});
