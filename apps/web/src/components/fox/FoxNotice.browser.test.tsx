import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FoxError } from "@t3tools/contracts/fox";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FoxQueryProblem } from "./FoxNotice";

it.each(["timed-out", "failed"] as const)("offers another try when it %s", async (reason) => {
  const retry = vi.fn();
  await using screen = await render(
    <FoxQueryProblem
      environmentId={EnvironmentId.make("one")}
      projectId={ProjectId.make("project")}
      worktreePath={null}
      failure={new FoxError({ reason })}
      error="failed"
      onRetry={retry}
    />,
  );
  await screen.getByRole("button", { name: "Try again" }).click();
  expect(retry).toHaveBeenCalledOnce();
});
