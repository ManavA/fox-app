import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { createFolderTakenAtom } from "./folderTaken.ts";

it("counts only an agent that works in the project folder itself", () => {
  const shells = Atom.make<ReadonlyArray<never>>([]);
  const registry = AtomRegistry.make();
  const taken = createFolderTakenAtom(() => shells)(EnvironmentId.make("local"))(
    ProjectId.make("project"),
  );
  const shell = (status: string, worktreePath: string | null) =>
    ({ worktreePath, runtime: { status, activeRunId: "run" } }) as never;
  registry.mount(taken);
  expect(registry.get(taken)).toBe(false);
  registry.set(shells, [shell("running", "/copy"), shell("idle", null)]);
  expect(registry.get(taken)).toBe(false);
  registry.set(shells, [shell("running", null)]);
  expect(registry.get(taken)).toBe(true);
});
