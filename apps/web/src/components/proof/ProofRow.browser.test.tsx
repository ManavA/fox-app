import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ProofRow } from "./ProofRow";

it("shows a collapsed Proof row and expands to show the recorded command and exit", async () => {
  const run = vi.fn();
  await using screen = await render(
    <ProofRow
      proof={{
        result: "failed",
        checks: [
          {
            id: "check",
            kind: "types",
            result: "failed",
            command: "npm run typecheck",
            exitCode: 2,
          },
        ],
        totals: { files: 1, additions: 4, deletions: 2 },
        files: [{ path: "src/view.tsx", additions: 4, deletions: 2 }],
        visual: true,
        assistantMessageId: null,
      }}
      onRunChecks={run}
    />,
  );
  const summary = screen.getByText("Type check failed", { exact: true });
  await expect.element(summary).toBeVisible();
  expect(run).not.toHaveBeenCalled();
  await expect
    .element(screen.getByText("npm run typecheck", { exact: true }))
    .not.toBeInTheDocument();
  await summary.click();
  await expect.element(screen.getByText(/Exit code 2/)).toBeVisible();
  await expect.element(screen.getByText("src/view.tsx", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Run checks" }).click();
  expect(run).toHaveBeenCalledOnce();
  await summary.click();
  await expect.element(screen.getByText("src/view.tsx", { exact: true })).not.toBeInTheDocument();
});

it("shows the raw exit for an unrecognized script without calling it a test", async () => {
  await using screen = await render(
    <ProofRow
      proof={{
        result: "incomplete",
        checks: [
          { id: "script", kind: null, result: "incomplete", command: "node test.ts", exitCode: 0 },
        ],
        totals: { files: 1, additions: 1, deletions: 0 },
        files: [{ path: "test.ts", additions: 1, deletions: 0 }],
        visual: false,
        assistantMessageId: null,
      }}
    />,
  );
  await screen.getByText("Result not known", { exact: true }).click();
  await expect.element(screen.getByText("node test.ts: exit 0", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Tests passed", { exact: true })).not.toBeInTheDocument();
});

it.each(["click", "Enter", "Space"] as const)(
  "opens the Proof disclosure with %s",
  async (action) => {
    await using screen = await render(
      <ProofRow
        proof={{
          result: "passed",
          checks: [],
          totals: { files: 1, additions: 1, deletions: 0 },
          files: [{ path: "slug.js", additions: 1, deletions: 0 }],
          visual: false,
          assistantMessageId: null,
        }}
      />,
    );
    const summary = screen.container.querySelector("summary")!;
    if (action === "click") summary.click();
    else {
      summary.focus();
      await userEvent.keyboard(action === "Space" ? " " : "{Enter}");
    }
    await expect.element(screen.getByText("slug.js")).toBeVisible();
  },
);

it("omits Proof for a notes-only turn with changes from another tab", async () => {
  const { EnvironmentId, MessageId, RunId, ThreadId } =
    await import("@t3tools/contracts/baseSchemas");
  const { deriveRecordedTurnProofs } = await import("@t3tools/client-runtime/state/turn-proof");
  const { AssistantTurnProof, ThreadProofContext } = await import("./ThreadProofs");
  const runId = RunId.make("notes");
  const messageId = MessageId.make("saved");
  const proof = deriveRecordedTurnProofs(
    [
      {
        runId,
        assistantMessageId: messageId,
        status: "ready",
        checkout: "/project",
        completedAt: "2026-01-01T00:01:00Z",
        files: [{ path: "berths.js", kind: "modified", additions: 27, deletions: 3 }],
      },
    ],
    [],
  ).get(runId);
  await using screen = await render(
    <ThreadProofContext
      value={{
        byMessage: proof ? new Map([[messageId, { runId, proof }]]) : new Map(),
        threadRef: {
          threadId: ThreadId.make("thread"),
          environmentId: EnvironmentId.make("local"),
        },
        currentRunId: runId,
        workspace: null,
        lastChangedRunId: runId,
      }}
    >
      <p>Notes saved.</p>
      <AssistantTurnProof messageId={messageId} />
    </ThreadProofContext>,
  );
  await expect.element(screen.getByText("Notes saved.")).toBeVisible();
  await expect.element(screen.getByText("No checks ran")).not.toBeInTheDocument();
});
