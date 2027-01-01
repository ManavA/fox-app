import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { folderShareAtom, supportsResultHomeAtom } from "./resultHome";
import { useCopyStart } from "./useCopyStart";

const environmentId = EnvironmentId.make("copy-start");
const projectId = ProjectId.make("project");

function Start({ secondChatOwnCopy }: { readonly secondChatOwnCopy: boolean }) {
  const { ownCopy } = useCopyStart({
    draft: { environmentId, projectId, envMode: "local", worktreePath: null, branch: null },
    enabled: true,
    secondChatOwnCopy,
    currentBranch: "main",
    cwd: "/project",
  });
  return <p>{ownCopy ? "own copy" : "project folder"}</p>;
}

it.each([
  [true, "own copy"],
  [false, "project folder"],
])("starts a second chat by the lasting switch: %s", async (secondChatOwnCopy, place) => {
  const registry = AtomRegistry.make({
    initialValues: [
      [supportsResultHomeAtom(environmentId), true],
      [
        folderShareAtom(JSON.stringify([environmentId, projectId, "/project"])),
        AsyncResult.success({ repository: true, workingChats: 1, changedFiles: 0 }),
      ],
    ],
  });
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext value={registry}>
      <Start secondChatOwnCopy={secondChatOwnCopy} />
    </RegistryContext>,
  );
  await expect.element(screen.getByText(place)).toBeVisible();
});
