import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Foxdb from "./Foxdb.ts";
import * as ProjectService from "./ProjectService.ts";

const OUTPUT_BYTES = 64 * 1024;
const PROCESS_TIMEOUT = "4 seconds";

export const parseIndexRoot = (stdout: string) =>
  /^\* .+? \[(?:repo|dir|huge)\] (.+) {2}files=\d+ sections=\d+ milestones=\d+ summary_dirs=\d+ memory=\d+ {2}indexed /mu.exec(
    stdout,
  )?.[1];

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const runner = yield* ProcessRunner.ProcessRunner;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const hostEnvironment = yield* HostProcess.Environment;
  const hostCwd = yield* HostProcess.WorkingDirectory;
  const home = yield* HostProcess.HomeDirectory;
  const findFoxExecutable = yield* Foxdb.makeExecutableFinder;
  const env = {
    FOXDB_HOME: path.resolve(hostCwd, hostEnvironment.FOXDB_HOME ?? path.join(home, ".foxdb")),
    FOXDB_NO_DAEMON: "1",
    FOXDB_SESSION: "",
  };

  const resolveWorkspace = Effect.fn("FoxWorkspace.resolve")(function* (input: {
    readonly projectId: ProjectId;
    readonly threadId?: ThreadId;
  }) {
    const project = Option.getOrUndefined(yield* projects.getById(input.projectId));
    if (!project) return undefined;
    const thread =
      input.threadId === undefined ? null : yield* threads.getThreadShell(input.threadId);
    if (input.threadId !== undefined && (!thread || thread.projectId !== project.id)) {
      return undefined;
    }
    const workspace = yield* workspacePaths.normalizeWorkspaceRoot(
      thread?.worktreePath ?? project.workspaceRoot,
    );
    return yield* fs.realPath(workspace);
  });

  const run = (executable: string, cwd: string, args: ReadonlyArray<string>) =>
    runner.run({
      command: executable,
      args,
      cwd,
      env,
      timeout: PROCESS_TIMEOUT,
      maxOutputBytes: OUTPUT_BYTES,
    });

  const localize = <T extends { readonly path: string }>(cwd: string, row: T) =>
    workspacePaths
      .resolveRelativePathWithinRoot({ workspaceRoot: cwd, relativePath: row.path })
      .pipe(
        Effect.flatMap(({ absolutePath, relativePath }) =>
          fs.realPath(absolutePath).pipe(
            Effect.flatMap((resolved) =>
              workspacePaths.resolveRelativePathWithinRoot({
                workspaceRoot: cwd,
                relativePath: path.relative(cwd, resolved),
              }),
            ),
            Effect.as({ ...row, path: relativePath }),
          ),
        ),
        Effect.orElseSucceed(() => null),
      );

  return { resolveWorkspace, findFoxExecutable, run, localize };
});
