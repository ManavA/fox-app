import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthSessionId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Plan, PlanList } from "@t3tools/contracts/commander";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { setLocale } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  publishLaunchedThread,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { act } from "../../../test/render";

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

const draft = (planId: string): Plan => ({
  planId,
  threadId: null,
  state: "draft",
  version: 1,
  body: {
    title: `Plan ${planId}`,
    when: { project: ProjectId.make("price"), branch: "main" as never, commits: "pushed" },
    task: "Bring the app to this version.\n".repeat(40),
    apps: [{ project: ProjectId.make("shop"), name: "Shop", checks: ["npm test"] }],
    agent: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    mode: "auto-accept-edits",
    limits: { atOnce: 2, minutes: 30, runsPerDay: 4 },
  },
  approved: null,
  look: null,
  runs: [],
  updatedAt: "2026-12-31T10:00:00.000Z",
});
const answerPlans = (list: PlanList) =>
  answerRpc(WS_METHODS.planSubscribe, () => Stream.concat(Stream.make(list), Stream.never));
const fits = (element: Element) => element.scrollWidth <= element.clientWidth;

it("has room on a phone for the page's name, its buttons' words and the runs below the plans", async () => {
  await page.viewport(390, 800);
  using _environment = installFakeEnvironment([], {
    plans: true,
    scratchWorkspaceRoot: "/workspace/scratch",
    settings: { workflowsEnabled: true },
  });
  const sessionId = AuthSessionId.make("phone");
  using _plans = answerPlans({
    plans: [draft("two"), draft("one")],
    workflows: true,
    mayApprove: true,
    askers: [{ sessionId, label: "Phone", address: "10.0.0.2" }],
  });
  const answers: Array<unknown> = [];
  using _access = answerRpc(WS_METHODS.planAccess, (input) =>
    Effect.sync(() => void answers.push(input)),
  );
  await using _app = await openApp("/workflows");
  const name = page.getByRole("heading", { name: "Workflows", exact: true });
  await expect.element(name).toBeVisible();
  expect(fits(name.element())).toBe(true);
  for (const words of ["Commander", "Watch a page", "Definitions"]) {
    await expect.element(page.getByText(words, { exact: true })).toBeVisible();
  }
  await expect.element(page.getByText("Phone (10.0.0.2)", { exact: false })).toBeVisible();
  const cards = [...document.querySelectorAll("[data-plan-view]")];
  expect(cards).toHaveLength(2);
  expect(cards[0]!.parentElement!.getBoundingClientRect().height).toBeLessThanOrEqual(450);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await vi.waitFor(() => expect(answers).toEqual([{ action: "allow", sessionId }]));
});

it.each([
  ["workflows are off", false, "/workflows"],
  ["the page shows what needs the person", true, "/workflows?view=queue"],
])("an app that asks for permission shows while %s", async (_, workflows, path) => {
  await page.viewport(1280, 800);
  using _environment = installFakeEnvironment([], {
    plans: true,
    scratchWorkspaceRoot: "/workspace/scratch",
    settings: { workflowsEnabled: workflows },
  });
  using _plans = answerPlans({
    plans: [],
    workflows,
    mayApprove: true,
    askers: [{ sessionId: AuthSessionId.make("phone"), label: "Phone", address: null }],
  });
  await using _app = await openApp(path);
  await expect.element(page.getByText(/asks to decide about plans/)).toBeVisible();
});

it("only the Commander's request makes a new chat the Commander, also after a reload", async () => {
  await page.viewport(1280, 800);
  using _environment = installFakeEnvironment([], {
    acceptCommands: true,
    plans: true,
    scratchWorkspaceRoot: "/workspace/render",
    settings: { defaultThreadEnvMode: "local" },
  });
  using _plans = answerPlans({ plans: [], workflows: true, mayApprove: true });
  const chats = [
    { thread: threadWithHistory("ordinary", 0), text: "You are my helper. What time is it?" },
    {
      thread: threadWithHistory("commander", 0),
      text: "You are my Commander. Use the fox-dev commander skill, or read `fox-app plan --help`. Write a plan for this and show it to me: follow the library",
    },
  ];
  let launched = 0;
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, () =>
    Effect.sync(() => publishLaunchedThread(chats[launched++]!.thread)),
  );
  for (const [index, { thread, text }] of chats.entries()) {
    const draftId = DraftId.make(`draft-${thread.id}`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: thread.id,
        envMode: "local",
        workspaceExplicit: true,
      });
    await using _app = await openApp(`/draft/${draftId}`);
    await page.getByTestId("composer-editor").click();
    await cdp().send("Input.insertText", { text });
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launched).toBe(index + 1));
    if (index === 0) continue;
    await vi.waitFor(() =>
      expect(
        dispatchedCommands().flatMap((command) =>
          command.type === "thread.metadata.update" || command.type === "thread.pin"
            ? [[command.type, command.threadId]]
            : [],
        ),
      ).toEqual([
        ["thread.metadata.update", thread.id],
        ["thread.pin", thread.id],
      ]),
    );
  }
});

it("a new Commander starts work at once, with the access that new chats have", async () => {
  await page.viewport(1280, 800);
  using _environment = installFakeEnvironment([], {
    acceptCommands: true,
    plans: true,
    bots: true,
    scratchWorkspaceRoot: "/workspace/render",
    settings: { defaultRuntimeMode: "full-access", workflowsEnabled: true },
  });
  using _plans = answerPlans({ plans: [], workflows: true, mayApprove: true });
  using _bots = answerRpc(WS_METHODS.botSubscribe, () =>
    Stream.concat(Stream.make({ bots: [], mayDecide: true }), Stream.never),
  );
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: PROJECT_ID }),
  );
  await using _app = await openApp("/workflows");
  await expect
    .element(page.getByRole("button", { name: "Open Commander", exact: true }))
    .toBeVisible();
  await using _english = { [Symbol.asyncDispose]: async () => act(() => setLocale("en")) };
  await act(() => setLocale("fr"));
  await page.getByRole("button", { name: "Ouvrir Commander", exact: true }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  const prompt = editor.element().textContent;
  expect(prompt).toContain("t3_commander_plan start");
  expect(prompt).toContain("fox-app plan start");
  expect(prompt).toContain("Ma demande");
  const drafts = useComposerDraftStore.getState().draftThreadsByThreadKey;
  expect(Object.values(drafts).map(({ runtimeMode }) => runtimeMode)).toContain("full-access");
});
