import { RunId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "@fontsource-variable/inter";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { toggleTerminalView } from "~/terminalViewStore";
import { previewThemePalette } from "~/themePalette";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushActivityLines,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../test/fakeEnvironment";
import { openApp } from "../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const pictures = import.meta.env.VITE_STEP_PICTURES as string | undefined;

function screenPicture() {
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 600;
  const draw = canvas.getContext("2d")!;
  draw.fillStyle = "#f6f1e3";
  draw.fillRect(0, 0, 960, 600);
  draw.fillStyle = "#e0d6bb";
  draw.fillRect(0, 0, 260, 600);
  draw.fillStyle = "#3b372c";
  draw.font = "600 40px sans-serif";
  draw.fillText("Shopping", 300, 90);
  draw.font = "28px sans-serif";
  for (const [index, line] of ["Bread", "Apples", "Coffee"].entries())
    draw.fillText(line, 300, 160 + index * 50);
  return canvas.toDataURL("image/png").split(",")[1]!;
}

const code = (text: string, output?: unknown) => ({
  type: "dynamic_tool" as const,
  toolName: "cua_repl.js",
  toolSurface: "computer" as const,
  title: "Computer use",
  input: { code: text },
  ...(output === undefined ? {} : { output }),
});

function chat(name: string, title: string, working: boolean): FakeThread {
  const history = threadWithHistory(name, 1);
  const runId = RunId.make(`${name}-run-0`);
  const at = history.runs[0]!.requestedAt;
  const [prompt, answer] = history.items;
  const calls = [
    code("const app = await cua.getApp('Notes'); await sky.get_app_state({ app });"),
    code("await sky.click({ app, element_index: 12 });"),
    code("await sky.type_text({ app, text: 'a private list' });"),
    code("await sky.press_key({ app, key: 'Meta+s' });", {
      content: [{ type: "image", mimeType: "image/png", data: screenPicture() }],
    }),
    code("const safari = await cua.getApp('Safari'); await sky.scroll({ app: safari, y: 400 });"),
  ];
  const steps = calls.map((call, index): OrchestrationV2TurnItem => {
    const last = working && index === calls.length - 1;
    return {
      id: TurnItemId.make(`${name}-step-${index}`),
      threadId: history.id,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index + 1,
      startedAt: at,
      completedAt: last ? null : at,
      updatedAt: at,
      ...call,
      status: last ? "running" : "completed",
    };
  });
  return {
    ...history,
    title,
    runs: history.runs.map((run) =>
      working ? { ...run, status: "running" as const, completedAt: null } : run,
    ),
    items: [
      { ...prompt!, text: "Write my shopping list in Notes." } as OrchestrationV2TurnItem,
      ...steps,
      ...(working
        ? []
        : [
            {
              ...answer!,
              ordinal: 9,
              text: "The list is in Notes.",
            } as OrchestrationV2TurnItem,
          ]),
    ],
    ...(working
      ? {
          shell: {
            status: "running",
            activeRunId: runId,
            activityRunStatus: "running",
          } as NonNullable<FakeThread["shell"]>,
        }
      : {}),
  };
}

// One chat for each width, because the app remembers which groups were opened.
const doneAt = (width: number) => chat(`done-${width}`, "Shopping list", false);
const busy = chat("busy", "Shopping list again", true);

async function shoot(name: string) {
  if (!pictures) return;
  await document.fonts.ready;
  for (const mode of ["light", "dark"] as const) {
    previewThemePalette("fox", mode);
    await page.screenshot({
      path: `${pictures}/${name}-${mode}.png`,
      animations: "disabled",
      scale: "css",
    } as never);
  }
}

const open = async (id: ThreadId) =>
  openApp(`/${ENVIRONMENT_ID}/${id}`, () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      chatDetail: "brief",
      windowLayout: "tabs",
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
  });

it.each([1280, 390])("says what a running step does at %i", async (width) => {
  using _environment = installFakeEnvironment([busy]);
  await page.viewport(width, 900);
  await using _app = await open(busy.id);
  const line = () => document.querySelector("[data-testid=chat-live-activity]")?.textContent;
  await vi.waitFor(() => expect(line()).toContain("Scrolling in Safari"), 10_000);
  await shoot(`running-${width}`);
  pushActivityLines([
    {
      threadId: busy.id,
      kind: "tool",
      text: "Grep",
      step: { kind: "search", text: "bread", place: "notes" },
      at: DateTime.formatIso(DateTime.nowUnsafe()),
    },
  ]);
  await vi.waitFor(() => expect(line()).toContain("Searching for bread in notes"), 4_000);
});

it.each([1280, 390])("says what finished steps did, closed and open, at %i", async (width) => {
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({
      relativeUrl: `data:image/png;base64,${screenPicture()}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    }),
  );
  const done = doneAt(width);
  using _environment = installFakeEnvironment([done, busy]);
  await page.viewport(width, 900);
  await using _app = await open(done.id);
  const group = page.getByRole("button", { name: /Used Notes and Safari, 5 steps/ });
  await expect.element(group, { timeout: 12_000 }).toBeVisible();
  await shoot(`closed-${width}`);
  await group.click();
  for (const words of [
    "Clicked in Notes",
    "Typed 14 characters in Notes",
    "Pressed Command-S in Notes",
    "Scrolled in Safari",
  ])
    await expect.element(page.getByText(words).first()).toBeVisible();
  await page.getByText("Pressed Command-S in Notes").first().click();
  await expect.element(page.getByRole("button", { name: "Details" }).first()).toBeVisible();
  const picture = page.getByRole("button", { name: "Preview Tool output image" });
  await expect.element(picture).toBeVisible();
  await vi.waitFor(() =>
    expect((picture.element() as HTMLImageElement).naturalWidth).toBeGreaterThan(0),
  );
  await shoot(`open-${width}`);
  expect(document.body.textContent).not.toContain("a private list");
  expect(document.body.textContent).not.toContain("Computer use");
  toggleTerminalView(scopeThreadRef(ENVIRONMENT_ID, done.id));
  await vi.waitFor(() => expect(document.querySelector("[data-terminal-view]")).not.toBeNull());
  expect(document.body.textContent).not.toContain("a private list");
  await shoot(`terminal-${width}`);
  toggleTerminalView(scopeThreadRef(ENVIRONMENT_ID, done.id));
});
