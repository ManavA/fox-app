import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as FoxWorkspace from "./FoxWorkspace.ts";
import * as ProjectService from "./ProjectService.ts";

export const projectId = ProjectId.make("project");
const time = "2026-01-01T00:00:00.000Z";

/** FoxWorkspace over one project at `workspaceRoot`; `run` stands in for the fox and git processes. */
export const layerFoxWorkspace = (
  workspaceRoot: string,
  run: ProcessRunner.ProcessRunner["Service"]["run"],
  resolveExecutable: typeof SpawnExecutableResolution.Service = (name) =>
    name === "fox" ? "/usr/bin/fox" : undefined,
  environment: NodeJS.ProcessEnv = { FOXDB_HOME: workspaceRoot },
  thread: OrchestrationV2ThreadShell | null = null,
) => {
  const host = Layer.mergeAll(
    Layer.succeed(SpawnExecutableResolution, resolveExecutable),
    Layer.succeed(HostProcess.Environment, environment),
  );
  return FoxWorkspace.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        WorkspacePaths.layer,
        Layer.succeed(ProcessRunner.ProcessRunner, { run }),
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            Effect.succeed(
              id === projectId
                ? Option.some({
                    id,
                    title: "Project",
                    workspaceRoot,
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: time,
                    updatedAt: time,
                    deletedAt: null,
                  })
                : Option.none(),
            ),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: (_threadId: ThreadId) => Effect.succeed(thread),
        }),
      ),
    ),
    Layer.provideMerge(host),
    Layer.provide(NodeServices.layer),
  );
};

export const exited = (stdout: string, code = 0, stderr = ""): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr,
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

export const statusJson = (root: string | null, version = "0.4.0") =>
  JSON.stringify({
    version: 1,
    fox_version: version,
    store: { path: "fox.db", schema: 45, migration_needed: false },
    workspace: root,
    indexed: root !== null,
    root,
    last_indexed: 1,
    stale_files: 0,
    daemon: { running: false },
  });
