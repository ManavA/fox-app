import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { reviewEnvironment } from "../../state/review";
import { vcsEnvironment } from "../../state/vcs";
import { useChangesFileCount } from "./useChangesFileCount";

const environmentId = EnvironmentId.make("environment");
const thread = { environmentId, threadId: ThreadId.make("thread") };
const cwd = "/checkout";

function Count({ revision }: { revision: string }) {
  return <output>{useChangesFileCount({ thread, cwd, workspaceRevision: revision })}</output>;
}

it("keeps the number while it counts again, then uses the current Changes preview", async () => {
  const result = (files: string[]) =>
    AsyncResult.success({
      cwd,
      sources: [{ kind: "branch-range", files: files.map((path) => ({ path })) }],
    } as never);
  const status = Atom.make(
    AsyncResult.success({
      isRepo: true,
      refName: "main",
      workingTree: { files: [] },
    } as never),
  );
  const current = Atom.make<AsyncResult.AsyncResult<never>>(result(["first.ts", "second.ts"]));
  const preview = Atom.make((get) => get(current));
  const statusQuery = vi.spyOn(vcsEnvironment, "status").mockReturnValue(status as never);
  const previewQuery = vi.spyOn(reviewEnvironment, "diffPreview").mockReturnValue(preview as never);
  const registry = AtomRegistry.make();
  using _cleanup = {
    [Symbol.dispose]: () => {
      statusQuery.mockRestore();
      previewQuery.mockRestore();
      registry.dispose();
    },
  };
  const view = (revision: string) => (
    <RegistryContext value={registry}>
      <Count revision={revision} />
    </RegistryContext>
  );
  await using screen = await render(view("before"));
  await expect.element(screen.getByRole("status")).toHaveTextContent("2");
  expect(previewQuery).toHaveBeenCalledWith({
    environmentId,
    input: { cwd, ignoreWhitespace: true, metadataOnly: true, sourceKind: "branch-range" },
  });
  await act(() => registry.set(current, AsyncResult.initial(true)));
  await screen.rerender(view("after"));
  await expect.element(screen.getByRole("status")).toHaveTextContent("2");
  await act(() => registry.set(current, result([])));
  await expect.element(screen.getByRole("status")).toHaveTextContent("0");
});
