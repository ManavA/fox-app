import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "../hooks/useTheme";
import { render } from "../../test/render";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { makeThreadFixture } from "../test-fixtures";
import { ThreadRowLeadingStatus } from "./ThreadStatusIndicators";

const environmentId = EnvironmentId.make("environment-test");

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProject: () => null,
  useServerConfigEnvironmentIds: () => new Set([environmentId]),
}));

it("updates palette PR status from linked snapshots without a legacy link or branch PR", async () => {
  const link: ThreadPullRequestLink = {
    host: "github.com",
    repository: "example/repo",
    number: 7,
    url: "https://github.com/example/repo/pull/7",
    source: "manual",
    linkedAt: "2026-01-01T00:00:00Z",
    stack: null,
    snapshot: {
      state: "merged",
      title: "Linked change",
      headBranch: "deleted-branch",
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-01-03T00:00:00Z",
    },
  };
  const row = (pullRequest: ThreadPullRequestLink) => (
    <AppAtomRegistryProvider>
      <ThreadRowLeadingStatus
        thread={makeThreadFixture({
          environmentId,
          linkedPullRequest: null,
          branchPullRequest: null,
          pullRequests: [pullRequest],
        })}
      />
    </AppAtomRegistryProvider>
  );
  await using screen = await render(row(link));
  await expect.element(screen.getByLabelText("PR #7 - Merged: Linked change")).toBeVisible();
  await expect.element(screen.getByLabelText("PR #7, status pending")).not.toBeInTheDocument();

  await screen.rerender(row({ ...link, snapshot: null }));
  await expect.element(screen.getByLabelText("PR #7, status pending")).toBeVisible();
  await expect
    .element(screen.getByLabelText("PR #7 - Merged: Linked change"))
    .not.toBeInTheDocument();

  await screen.rerender(
    row({ ...link, snapshot: { ...link.snapshot!, state: "open", isDraft: true } }),
  );
  await expect.element(screen.getByLabelText("PR #7 - Draft: Linked change")).toBeVisible();
  await expect.element(screen.getByLabelText("PR #7, status pending")).not.toBeInTheDocument();
});

it.each(["fox-red-green-safe", "fox-blue-yellow-safe"])(
  "shows different marks for approval, completion, and failure in %s",
  async (theme) => {
    const previous = getThemeSnapshot();
    setAppearanceMode("dark");
    setTheme(theme);
    const latestRun = {
      runId: "run" as never,
      assistantMessageId: null,
      requestedAt: "2026-01-01T00:00:00.000Z",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:01.000Z",
    };
    try {
      await using screen = await render(
        <AppAtomRegistryProvider>
          <ThreadRowLeadingStatus
            thread={makeThreadFixture({ environmentId, hasPendingApprovals: true })}
          />
          <ThreadRowLeadingStatus
            thread={makeThreadFixture({
              environmentId,
              lastVisitedAt: latestRun.startedAt,
              runtime: null,
              latestRun: { ...latestRun, status: "completed" },
            })}
          />
          <ThreadRowLeadingStatus
            thread={makeThreadFixture({
              environmentId,
              runtime: { ...makeThreadFixture().runtime!, status: "failed" },
              latestRun: { ...latestRun, status: "failed" },
            })}
          />
        </AppAtomRegistryProvider>,
      );
      const marks = ["Pending Approval", "New result", "Failed"].map(
        (name) => screen.getByRole("img", { name }).element().querySelector("svg")?.innerHTML,
      );
      expect(marks.every(Boolean)).toBe(true);
      expect(new Set(marks).size).toBe(3);
    } finally {
      setTheme(previous.theme);
      setAppearanceMode(previous.appearanceMode);
    }
  },
);
