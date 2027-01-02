import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowRunFeed } from "./WorkflowRunFeed";

const answers = vi.hoisted(() => [] as unknown[]);
const allowed = Atom.make(true);
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Stands in for the server connection.
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowRun: (() => null) as never,
      answerWorkflowQuestion: {
        ...actual.serverEnvironment.answerWorkflowQuestion,
        permissionAtom: () => allowed,
      },
    },
  };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Stands in for the server connection.
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => (value: { readonly input: unknown }) => {
    answers.push(value.input);
    return Promise.resolve(AsyncResult.success(undefined));
  }) as never,
}));

const at = "2026-11-01T00:00:00.000Z";
const feed = (
  <WorkflowRunFeed
    environmentId={EnvironmentId.make("laptop")}
    node={{
      run: {
        runId: "run",
        workflow: "issue-triage",
        version: 1,
        title: "Triage",
        status: "waiting",
        detail: null,
        result: null,
        pauses: 0,
        retired: false,
        resumesAt: null,
        parentRunId: null,
        parentStep: null,
        startedAt: at,
        updatedAt: at,
        endedAt: null,
      },
      children: [],
      questions: [
        {
          runId: "run",
          name: "triage",
          request: { title: "Bug or intended?", choices: ["Bug", "Intended"] },
          askedAt: at,
          thread: null,
        },
      ],
    }}
    parent={null}
    shownTab={null}
    onSelect={() => {}}
    onOpenThread={() => {}}
    onOpenReference={() => {}}
  />
);

it("keeps a reason when the page is left, until the answer is sent", async () => {
  const reason = page.getByRole("textbox");
  {
    await using _screen = await render(feed);
    await page.getByRole("button", { name: "Add a reason" }).click();
    await reason.fill("It broke in the last release");
  }
  {
    await using _screen = await render(feed);
    await expect.element(reason).toHaveValue("It broke in the last release");
    await page.getByRole("button", { name: "Bug", exact: true }).click();
    await vi.waitFor(() =>
      expect(answers).toEqual([
        { runId: "run", name: "triage", choice: "Bug", reason: "It broke in the last release" },
      ]),
    );
  }
  await using _screen = await render(feed);
  await expect.element(page.getByRole("button", { name: "Add a reason" })).toBeVisible();
});
