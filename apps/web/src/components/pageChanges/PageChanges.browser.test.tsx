import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type RunId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { FoxReadyResult } from "@t3tools/contracts/fox";
import type { PageChangesSnapshot } from "@t3tools/contracts/pageChanges";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { samplePageChanges, samplePicture } from "../../../test/pageChanges";
import { openPageChanges } from "./usePageChanges";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket and the stored pictures are the only fakes.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Stored pictures need a server; these are drawn in the page.
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: (_environment, resource) => samplePicture(resource),
}));

const editingThread = (name: string) => {
  const thread = threadWithHistory(name, 1);
  const [question, answer] = thread.items;
  return {
    ...thread,
    items: [
      question!,
      {
        ...question!,
        id: TurnItemId.make(`${name}-change`),
        type: "file_change",
        ordinal: 1,
        fileName: "src/button.css",
        additions: 1,
        deletions: 1,
        diffStr: "--- a/src/button.css\n+++ b/src/button.css\n@@ -1 +1 @@\n-a{}\n+b{}\n",
      } as never,
      { ...answer!, ordinal: 2 },
    ],
  };
};

const answer = (snapshot: Partial<PageChangesSnapshot>) =>
  answerRpc(WS_METHODS.pageChangesSubscribe, () =>
    Stream.concat(
      Stream.make({ runs: [], comparing: false, start: null, ...snapshot }),
      Stream.never,
    ),
  );
const runOf = (thread: { readonly id: ThreadId; readonly runs: ReadonlyArray<{ id: RunId }> }) =>
  samplePageChanges(thread.id, thread.runs[0]!.id);

it("opens from the answer, and a mark becomes a comment with the picture and the element", async () => {
  await page.viewport(1280, 900);
  const thread = editingThread("pages-comment");
  using _pages = answer({ runs: [{ ...runOf(thread), fromLastCommit: true }] });
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  await page.getByRole("button", { name: "1 page changed" }).click();
  await expect.element(page.getByRole("dialog", { name: "Page changes" })).toBeVisible();
  await expect.element(page.getByRole("img", { name: "Trail shop Before" })).toBeVisible();
  await expect.element(page.getByText("Compared with the last commit")).toBeVisible();
  await page.getByRole("button", { name: "Comment on change 1" }).last().click();
  await page.getByRole("textbox", { name: "Comment for the agent" }).fill("Keep it blue");
  await page.getByRole("button", { name: "Add to message" }).click();
  await expect.element(page.getByText("Added to your message")).toBeVisible();

  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const annotation = draft?.previewAnnotations[0];
  expect(annotation?.comment).toContain("Keep it blue");
  expect(annotation?.elements[0]?.element.selector).toBe("main > button");
  expect(annotation?.screenshot).toMatchObject({ width: 188, height: 92 });
  expect(draft?.images.map((image) => image.id)).toEqual([annotation?.id]);
});

it("moves between pages and layouts with the keyboard", async () => {
  await page.viewport(390, 844);
  const thread = editingThread("pages-keys");
  using _pages = answer({ runs: [runOf(thread)] });
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  openPageChanges(scopeThreadRef(ENVIRONMENT_ID, thread.id));

  await expect.element(page.getByText("1 of 3")).toBeVisible();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByText("2 of 3")).toBeVisible();
  await userEvent.keyboard("{ArrowLeft}");

  await page.getByRole("button", { name: "Slider" }).click();
  const slider = page.getByRole("slider", { name: "Before and after" });
  await expect.element(slider).toHaveValue("50");
  (slider.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(slider).toHaveValue("49");

  (page.getByRole("region", { name: "Pictures" }).element() as HTMLElement).focus();
  await expect.element(page.getByText("1 of 3")).toBeVisible();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
  await expect.element(page.getByText("3 of 3")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Dark" }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByText("2 of 3")).toBeVisible();
});

it("offers one menu of pages and a switch for width and colors, also where nothing changed", async () => {
  await page.viewport(1280, 900);
  const thread = editingThread("pages-choices");
  const run = runOf(thread);
  const same = { state: "same", before: null, after: null, areas: [] } as const;
  const views = run.views.map((view) =>
    view.path === "/" && view.scheme === "dark" ? { ...view, ...same } : view,
  );
  using _pages = answer({ runs: [{ ...run, views }] });
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  openPageChanges(scopeThreadRef(ENVIRONMENT_ID, thread.id));

  const menu = page.getByRole("combobox", { name: "Page" });
  await expect.element(menu).toHaveTextContent("Trail shop · 2 changes");
  await page.getByRole("button", { name: "Dark · No change" }).click();
  await expect.element(page.getByRole("status").getByText("No change")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Desktop" })).toBeDisabled();
  await menu.click();
  await page.getByRole("option", { name: "Guides · Could not compare" }).click();
  await expect
    .element(page.getByText("Could not compare: The start command stopped with code 1"))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Slider" })).not.toBeInTheDocument();
});

const unproven: FoxReadyResult = {
  version: 1,
  state: "unproven",
  branch: "main",
  head: null,
  tree: null,
  dirty: true,
  base: null,
  baseRef: null,
  callers: { status: "passed", changed: 1, untouched: 0, guessed: 0, rows: [] },
  radar: { status: "passed", checkouts: 0, conflicts: 0, risks: 0, rows: [] },
  tests: { status: "not_run", selected: 1, certain: 1, complete: true, at: null },
  notes: { status: "passed", stale: 0, rows: [] },
  next: [],
  coverage: { complete: true, notes: [] },
};

it("says why work is not proven, the next step, and what an empty comparison covered", async () => {
  await page.viewport(1280, 900);
  const thread = editingThread("pages-same");
  const run = runOf(thread);
  const views = run.views.map((view) => ({ ...view, state: "same" as const }));
  const count = new Set(views.map((view) => view.path)).size;
  using _pages = answer({ runs: [{ ...run, views, changedPages: 0 }] });
  using _ready = answerRpc(WS_METHODS.foxReady, () =>
    Effect.succeed({
      ...unproven,
      state: "blocked" as const,
      callers: { ...unproven.callers, status: "failed" as const, untouched: 3 },
      next: [{ why: "Update the callers of greet.", command: null }],
    } as FoxReadyResult),
  );
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "fox");
  await expect.element(page.getByText("3 callers not updated")).toBeVisible();
  await expect.element(page.getByText("Update the callers of greet.")).toBeVisible();
  await expect
    .element(page.getByText(new RegExp(`^No visible change on ${count} pages?, compared \\S`)))
    .toBeVisible();
});

it("runs the start command only after the person allows exactly that command", async () => {
  await page.viewport(1280, 900);
  const thread = editingThread("pages-allow");
  const asked: unknown[] = [];
  using _pages = answer({ start: { name: "Dev", command: "npm run dev", allowed: false } });
  using _compare = answerRpc(WS_METHODS.pageChangesCompare, (input: never) => {
    asked.push(input);
    return Effect.succeed({ ...runOf(thread), views: [], changedPages: 0 });
  });
  using _ready = answerRpc(WS_METHODS.foxReady, () => Effect.succeed(unproven));
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "fox");
  await expect.element(page.getByText("npm run dev")).toBeVisible();
  await page.getByRole("button", { name: "Allow this command and compare" }).click();
  await vi.waitFor(() =>
    expect(asked).toEqual([{ threadId: thread.id, allowCommand: "npm run dev" }]),
  );
});
