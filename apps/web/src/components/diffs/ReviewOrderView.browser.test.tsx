import { RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  ReviewPartError,
  type ReviewOrderResult,
  type ReviewPart,
} from "@t3tools/contracts/reviewOrder";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "@fontsource-variable/inter";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { openChangesByImportance, useDiffPanelStore } from "~/diffPanelStore";
import { previewThemePalette } from "~/themePalette";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { layoutIssues } from "../../../test/layoutIssues";
import { openApp } from "../../../test/openApp";
import { contrastIssues, selectionIssues, takePicture } from "../../../test/themeAudit";
import { partRange } from "./ReviewOrderView";
import { swipeDirection } from "./reviewSwipe";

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

const base = threadWithHistory("ridge", 12);
const runId = RunId.make("ridge-run-1");
const AT = base.runs[0]!.requestedAt;
const chat: FakeThread = {
  ...base,
  title: "Round the route totals",
  items: base.items
    .map((item) => ({ ...item, ordinal: item.ordinal * 2 }) as typeof item)
    .flatMap((item, index) =>
      index === 2
        ? [
            item,
            {
              id: TurnItemId.make("ridge-change"),
              threadId: base.id,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: item.ordinal + 1,
              status: "completed" as const,
              title: null,
              startedAt: AT,
              completedAt: AT,
              updatedAt: AT,
              type: "file_change",
              fileName: "src/route/total.ts",
              additions: 1,
              deletions: 1,
              diffStr: "--- a/src/route/total.ts\n+++ b/src/route/total.ts\n@@ -1 +1 @@\n-a\n+b\n",
            } as never,
          ]
        : [item],
    ),
};
const ref = scopeThreadRef(ENVIRONMENT_ID, chat.id);

const patchOf = (path: string, rows: ReadonlyArray<string>, start = 12) => {
  const old = rows.filter((row) => !row.startsWith("+")).length;
  const now = rows.filter((row) => !row.startsWith("-")).length;
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${start},${old} +${start},${now} @@\n${rows.join("\n")}\n`;
};
const part = (
  id: string,
  path: string,
  rows: ReadonlyArray<string>,
  fields: Partial<ReviewPart>,
): ReviewPart => ({
  id,
  path,
  startLine: 13,
  endLine: 14,
  kind: "behaviour",
  group: "other",
  reasons: [],
  additions: rows.filter((row) => row.startsWith("+")).length,
  deletions: rows.filter((row) => row.startsWith("-")).length,
  patch: patchOf(path, rows),
  untouchedCallers: [],
  tests: [],
  usuallyChangesWith: [],
  looked: false,
  canUndo: true,
  ...fields,
});
const PARTS = [
  part(
    "total",
    "src/route/total.ts",
    [
      " export function roundTotal(meters: number) {",
      "-  if (meters < 0) return 0;",
      "+  if (meters <= 0) return 0;",
      "   return Math.round(meters);",
      " }",
    ],
    {
      symbol: "roundTotal",
      group: "first",
      reasons: [
        { kind: "comparison", detail: "< → <=" },
        { kind: "untouched-caller", count: 2 },
      ],
      untouchedCallers: [
        { path: "src/print/sheet.ts", line: 40, certain: true },
        { path: "src/export/gpx.ts", line: 112, certain: true },
      ],
      tests: [{ path: "test/total.test.ts", line: 8, name: "rounds the total" }],
      usuallyChangesWith: [{ path: "docs/distances.md", together: 7, of: 9 }],
      moment: { threadId: chat.id, itemId: TurnItemId.make("ridge-change"), runId },
    },
  ),
  part(
    "caller",
    "src/route/summary.ts",
    [" const loop = parts.map(length);", "-show(roundTotal(loop));", "+show(roundTotal(loop, 2));"],
    { symbol: "summary", group: "follows", follows: "total", reasons: [] },
  ),
  part(
    "label",
    "src/route/label.ts",
    [" export const label = {", '-  title: "Loop",', '+  title: "Ridge loop",', " };"],
    { symbol: "label", reasons: [{ kind: "text-changed", detail: "Loop → Ridge loop" }] },
  ),
  part("format", "src/route/style.ts", ["-const width=4;", "+const width = 4;"], {
    group: "mechanical",
    kind: "format",
    proof: "",
  }),
];
const ORDER: ReviewOrderResult = {
  parts: PARTS,
  facts: "review",
  testRun: {
    command: "pnpm test total",
    result: "passed",
    afterLastEdit: false,
    finishedAt: "2026-01-01T00:00:00.000Z",
  },
  undone: [],
  skipped: [{ path: "public/ridge.png", reason: "binary" }],
  truncated: false,
  ms: 80,
};

/** A server that keeps marks and undone parts. */
function reviewServer(order: () => Effect.Effect<ReviewOrderResult, ReviewPartError>) {
  const calls: Array<{ readonly method: string; readonly input: unknown }> = [];
  const looked = new Set<string>();
  const undone = new Set<string>();
  const answers = [
    answerRpc(WS_METHODS.reviewGetOrder, () =>
      Effect.map(order(), (result) => ({
        ...result,
        parts: result.parts
          .filter(({ id }) => !undone.has(id))
          .map((entry) => ({ ...entry, looked: looked.has(entry.id) })),
        undone: [...undone].map((id) => ({
          undoId: id,
          path: PARTS.find((entry) => entry.id === id)!.path,
          undoneAt: "2026-01-01T00:00:00.000Z",
        })),
      })),
    ),
    answerRpc(WS_METHODS.reviewMarkParts, (input: never) => {
      const { partIds, looked: on } = input as { partIds: string[]; looked: boolean };
      calls.push({ method: "mark", input });
      for (const id of partIds)
        if (on) looked.add(id);
        else looked.delete(id);
      return Effect.void;
    }),
    answerRpc(WS_METHODS.reviewUndoPart, (input: never) => {
      calls.push({ method: "undo", input });
      const undoId = (input as { partId?: string }).partId ?? "total";
      undone.add(undoId);
      return Effect.succeed({ undoId });
    }),
    answerRpc(WS_METHODS.reviewRedoPart, (input: never) => {
      calls.push({ method: "redo", input });
      undone.delete((input as { undoId: string }).undoId);
      return Effect.void;
    }),
  ];
  return {
    calls,
    looked,
    [Symbol.dispose]: () => {
      for (const answer of answers) answer[Symbol.dispose]();
    },
  };
}

const openReview = async (width: number, height = 900) => {
  localStorage.clear();
  useDiffPanelStore.setState(useDiffPanelStore.getInitialState());
  await page.viewport(width, height);
  const app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  await vi.waitFor(
    () => expect(document.querySelector("[data-chat-composer-main-surface]")).not.toBeNull(),
    { timeout: 20_000 },
  );
  openChangesByImportance(ref);
  return app;
};
const pictures = import.meta.env.VITE_REVIEW_PICTURES as string | undefined;
const saveScreen = async (name: string) => {
  if (!pictures) return;
  await page.screenshot({
    path: `${pictures}/review-${name}.png`,
    animations: "disabled",
    scale: "css",
  } as never);
};
const view = () => page.getByRole("region", { name: "Changes by importance" });
const environment = () =>
  installFakeEnvironment([chat], { reviewOrder: true, acceptCommands: true });

describe("changes by importance", () => {
  it("shows the reason, facts and next part with one key each", async () => {
    using _environment = environment();
    using server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(1600);
    await expect.element(view().getByText("Condition changed: < → <=").last()).toBeVisible();
    await expect.element(view().getByText("0 of 3 looked at")).toBeVisible();
    await expect.element(view().getByText("src/print/sheet.ts:40")).toBeVisible();
    await expect
      .element(view().getByText(/Last test run passed, before the last edit/))
      .toBeVisible();
    expect(view().getByText("style.ts").query()).toBeNull();

    (view().element() as HTMLElement).focus();
    await userEvent.keyboard("j");
    await expect
      .element(view().getByRole("button", { name: "Follows from roundTotal" }))
      .toBeVisible();
    await userEvent.keyboard("k");
    await userEvent.keyboard("v");
    await expect.element(view().getByText("1 of 3 looked at")).toBeVisible();
    await expect
      .element(view().getByRole("button", { name: "Follows from roundTotal" }))
      .toBeVisible();
    expect(server.calls).toEqual([
      { method: "mark", input: { cwd: "/workspace/render", partIds: ["total"], looked: true } },
    ]);
  });

  it("adds a comment on the part to the next message", async () => {
    using _environment = environment();
    using _server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(1600);
    await expect.element(view().getByText("Condition changed: < → <=").last()).toBeVisible();
    (view().element() as HTMLElement).focus();
    await userEvent.keyboard("c");
    await userEvent.keyboard("Keep zero out");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.element(view().getByText("1 comment in the next message")).toBeVisible();
    const [comment] = useComposerDraftStore.getState().getComposerDraft(ref)!.reviewComments;
    expect(comment).toMatchObject({ filePath: "src/route/total.ts", text: "Keep zero out" });
    expect(comment!.diff).toContain("+  if (meters <= 0) return 0;");
  });

  it("keeps a half written comment when another part is shown", async () => {
    using _environment = environment();
    using _server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(1600);
    await expect.element(view().getByText("Condition changed: < → <=").last()).toBeVisible();
    (view().element() as HTMLElement).focus();
    await userEvent.keyboard("c");
    await userEvent.keyboard("Keep zero out");
    const text = view().getByRole("textbox");
    await view().getByRole("button", { name: "Next part" }).click();
    await expect.element(text).not.toBeInTheDocument();
    await view().getByRole("button", { name: "Previous part" }).click();
    await expect.element(text).toHaveValue("Keep zero out");
    await view().getByRole("button", { name: "Cancel" }).click();
    await view().getByRole("button", { name: "Comment", exact: true }).click();
    await expect.element(text).toHaveValue("");
  });

  it("keeps a half written comment when an agent changes the part again", async () => {
    using _environment = environment();
    let order = ORDER;
    using server = reviewServer(() => Effect.succeed(order));
    await using _app = await openReview(1600);
    // Answers stay cached between the tests, so the changed part is kept to another branch.
    useDiffPanelStore.getState().selectBranchBaseRef(ref, "next");
    await view().getByRole("button", { name: "Next part" }).click();
    await view().getByRole("button", { name: "Undo this part" }).click();
    await expect.element(view().getByText("0 of 2 looked at")).toBeVisible();
    await view().getByRole("button", { name: "Previous part" }).click();
    await view().getByRole("button", { name: "Comment", exact: true }).click();
    await userEvent.keyboard("Keep zero out");
    order = {
      ...ORDER,
      parts: PARTS.map((entry) =>
        entry.id === "total"
          ? { ...entry, id: "total-2", patch: entry.patch.replace("<= 0", "<= 1") }
          : entry,
      ),
    };
    await page.getByRole("button", { name: "Restore" }).first().click();
    await expect.element(view().getByText("0 of 3 looked at")).toBeVisible();
    await expect.element(view().getByRole("textbox")).toHaveValue("Keep zero out");
    expect(server.calls.map(({ method }) => method)).toEqual(["undo", "redo"]);
  });

  it("follows the server once a mark is saved", async () => {
    using _environment = environment();
    using server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(1600);
    await view().getByRole("button", { name: "Looked at" }).click();
    await expect.element(view().getByText("1 of 3 looked at")).toBeVisible();
    await vi.waitFor(() => expect(server.looked.has("total")).toBe(true));
    // Another window takes the mark away; the undo below reads the order again.
    server.looked.clear();
    await view().getByRole("button", { name: "Undo this part" }).click();
    await expect.element(view().getByText("0 of 2 looked at")).toBeVisible();
  });

  it("undoes one part and restores it", async () => {
    using _environment = environment();
    using server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(1600);
    await view().getByRole("button", { name: "Undo this part" }).click();
    await expect.element(view().getByText("0 of 2 looked at")).toBeVisible();
    await page.getByRole("button", { name: "Restore" }).click();
    await expect.element(view().getByText("0 of 3 looked at")).toBeVisible();
    expect(server.calls.map(({ method }) => method)).toEqual(["undo", "redo"]);
  });

  it("brings the step that wrote the part into view", async () => {
    using _environment = environment();
    using _server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(1600);
    const step = () => document.querySelector<HTMLElement>('[data-timeline-row-id="ridge-change"]');
    expect(step()?.getBoundingClientRect().top ?? -1).toBeLessThan(0);
    await view().getByRole("button", { name: "Show the moment" }).click();
    await vi.waitFor(() => {
      const rect = step()!.getBoundingClientRect();
      expect(rect.top).toBeGreaterThan(0);
      expect(rect.bottom).toBeLessThan(innerHeight);
    });
  });

  it("offers another try after an error", async () => {
    using _environment = environment();
    let broken = true;
    using _server = reviewServer(() =>
      broken ? Effect.fail(new ReviewPartError({ reason: "failed" })) : Effect.succeed(ORDER),
    );
    await using _app = await openReview(1280);
    // Answers stay cached between the tests, so this one compares with another branch.
    useDiffPanelStore.getState().selectBranchBaseRef(ref, "release");
    const again = page.getByRole("button", { name: "Try again" });
    await vi.waitFor(() => expect(again.query()).not.toBeNull(), 6_000);
    broken = false;
    await again.click();
    await expect.element(view().getByText("0 of 3 looked at")).toBeVisible();
  });

  it("shows one part on a phone and the list behind the count", async () => {
    using _environment = environment();
    using _server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(390, 844);
    await expect.element(view().getByRole("button", { name: "Part 1 of 3" })).toBeVisible();
    await expect.element(view().getByText("Look here first")).not.toBeVisible();
    await view().getByRole("button", { name: "Next part" }).click();
    await view().getByRole("button", { name: "Part 2 of 3" }).click();
    await expect.element(view().getByText("Look here first")).toBeVisible();
    await view()
      .getByRole("button", { name: /^Mechanical: 1/ })
      .click();
    await expect.element(view().getByText("Only spacing differs")).toBeVisible();
  });

  it("shows the list beside the part in a wide panel", async () => {
    using _environment = environment();
    using _server = reviewServer(() => Effect.succeed(ORDER));
    await using _app = await openReview(1600);
    await page.getByRole("button", { name: "Maximize panel" }).click();
    await expect.element(view().getByText("Look here first")).toBeVisible();
    await expect.element(view().getByText("src/print/sheet.ts:40")).toBeVisible();
    await saveScreen("list");
  });

  it("says that nothing changed", async () => {
    using _environment = environment();
    using _server = reviewServer(() => Effect.succeed({ ...ORDER, parts: [], skipped: [] }));
    await using _app = await openReview(1280);
    // Another branch again: the answer of an earlier test can still be cached.
    useDiffPanelStore.getState().selectBranchBaseRef(ref, "unchanged");
    await expect.element(page.getByText("No changes.")).toBeVisible();
  });
});

describe("undo in the view by file", () => {
  const FILE = "src/route/total.ts";
  const PREVIEW = {
    cwd: "/workspace/render",
    generatedAt: AT,
    sources: ["branch-range", "working-tree"].map((kind) => ({
      kind,
      title: "Changes",
      baseRef: "main",
      headRef: "ridge",
      diff: PARTS[0]!.patch,
      diffHash: "1",
      truncated: false,
    })),
  };
  const changedLine = () =>
    vi.waitFor(() => {
      for (const host of document.querySelectorAll("diffs-container")) {
        const line = host.shadowRoot?.querySelector<HTMLElement>(
          '[data-line][data-line-type="change-addition"]',
        );
        if (line) return line;
      }
      throw new Error("no changed line");
    }, 10_000);

  it.each([1600, 390])("undoes a block and restores it at %s", async (width) => {
    using _environment = environment();
    using server = reviewServer(() => Effect.succeed(ORDER));
    using _preview = answerRpc(WS_METHODS.reviewGetDiffPreview, () => Effect.succeed(PREVIEW));
    await using _app = await openReview(width);
    // The other tests left the read of the branch unanswered.
    useDiffPanelStore.getState().selectGitScope(ref, "unstaged");
    useDiffPanelStore.getState().setOrder("file");
    await expect.element(view()).not.toBeInTheDocument();
    const line = await changedLine();
    const pointer = { bubbles: true, composed: true, pointerType: "mouse" } as const;
    if (width === 1600) line.dispatchEvent(new PointerEvent("pointermove", pointer));
    else line.click();
    await expect.element(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
    await saveScreen(`by-file-${width}`);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.element(page.getByText("Undone in total.ts")).toBeVisible();
    await saveScreen(`by-file-${width}-undone`);
    expect(server.calls[0]).toMatchObject({
      method: "undo",
      input: {
        order: { sourceKind: "working-tree" },
        file: {
          path: FILE,
          block: {
            newStart: 13,
            removed: ["  if (meters < 0) return 0;"],
            added: ["  if (meters <= 0) return 0;"],
          },
        },
      },
    });
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect.element(page.getByText("Undone in total.ts")).not.toBeInTheDocument();
  });

  it("undoes a file from its header", async () => {
    using _environment = environment();
    using server = reviewServer(() => Effect.succeed(ORDER));
    using _preview = answerRpc(WS_METHODS.reviewGetDiffPreview, () => Effect.succeed(PREVIEW));
    await using _app = await openReview(1280);
    useDiffPanelStore.getState().selectGitScope(ref, "unstaged");
    useDiffPanelStore.getState().setOrder("file");
    await page.getByRole("button", { name: `Undo changes in ${FILE}` }).click();
    await page.getByRole("menuitem", { name: "Undo this file" }).click();
    await expect.element(page.getByText("Undone in total.ts")).toBeVisible();
    expect(server.calls.at(-1)).toMatchObject({ method: "undo", input: { file: { path: FILE } } });
  });
});

it("reads the changed lines of a patch and tells a swipe from a scroll", () => {
  expect(partRange(PARTS[0]!.patch)).toEqual({
    start: 13,
    side: "deletions",
    end: 13,
    endSide: "additions",
  });
  expect(partRange("")).toBeNull();
  expect(swipeDirection(-90, 10, [])).toBe(1);
  expect(swipeDirection(90, 10, [])).toBe(-1);
  expect(swipeDirection(-90, 80, [])).toBeNull();
});

const THEMES = [
  ["fox-default", "light"],
  ["fox-default", "dark"],
  ["fox-paper", "light"],
  ["fox-hacker", "dark"],
  ["fox-high-contrast", "light"],
  ["fox-high-contrast", "dark"],
] as const;

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Renders the view at four widths in six themes.
it("stays readable in the themes at every width", async () => {
  using _environment = environment();
  using _server = reviewServer(() => Effect.succeed(ORDER));
  const issues: Array<string> = [];
  for (const width of [390, 778, 1280, 1920]) {
    await using _app = await openReview(width);
    await expect.element(view().getByText("Condition changed: < → <=").last()).toBeVisible();
    await document.fonts.ready;
    await vi.waitFor(() => expect(document.querySelector("[data-starting-style]")).toBeNull());
    for (const [id, mode] of THEMES) {
      previewThemePalette(id, mode);
      const picture = await takePicture();
      await saveScreen(`${width}-${id}-${mode}`);
      const found = [
        ...contrastIssues(picture),
        ...selectionIssues(picture),
        ...layoutIssues(view().element()),
      ];
      issues.push(
        ...found
          .filter((issue) => !/(?:Split|Stacked) diff view/.test(issue))
          .map((issue) => `${width} ${id} ${mode}: ${issue}`),
      );
    }
  }
  expect(issues.join("\n")).toBe("");
}, 180_000);
