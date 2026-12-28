import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ProofRow } from "./ProofRow";

it("shows a collapsed Proof row and expands to show the recorded command and exit", async () => {
  const run = vi.fn();
  await using screen = await render(
    <ProofRow
      proof={{
        result: "failed",
        checks: [{ id: "check", kind: "types", command: "npm run typecheck", exitCode: 2 }],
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
