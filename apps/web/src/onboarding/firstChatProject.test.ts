import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { expect, it } from "vite-plus/test";

import { resolveFirstChatProject } from "./firstChatProject";

const project = (id: string, environmentId = "local") =>
  ({
    id,
    environmentId,
    workspaceRoot: `/${id}`,
    archivedAt: null,
  }) as unknown as EnvironmentProject;

it.each([
  [[project("sample")], null],
  [[project("sample"), project("own")], "own"],
  [[project("own", "elsewhere")], null],
])("starts the first real chat outside the sample project", (projects, expected) => {
  const resolved = resolveFirstChatProject({
    projects,
    projectOrder: [],
    lastUsedProjectKey: "local:sample",
    environmentId: "local" as EnvironmentProject["environmentId"],
    sampleProjectId: "sample" as EnvironmentProject["id"],
  });
  expect(resolved?.projectId ?? null).toBe(expected);
});
