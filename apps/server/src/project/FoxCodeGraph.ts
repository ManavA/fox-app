import {
  CodeGraphError,
  CodeGraphInput,
  type CodeGraphMatch,
  CodeGraphResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import {
  parseFoxCodeGraph,
  parseFoxJsonCodeGraph,
  parseFoxSymbolMatches,
} from "./FoxCodeGraphOutput.ts";
import * as Foxdb from "./Foxdb.ts";
import * as ProjectService from "./ProjectService.ts";

const OUTPUT_BYTES = 64 * 1024;
const PAGE_SIZE = 40;
const PROCESS_TIMEOUT = "4 seconds";
const MAX_CLI_PAGES = 4;
const decodeGraphInput = Schema.decodeEffect(CodeGraphInput);
const decodeGraphResult = Schema.decodeEffect(CodeGraphResult);

const empty = (status: CodeGraphResult["status"]): CodeGraphResult => ({
  version: 1,
  status,
  edges: [],
  matches: [],
  stale: false,
});

export class FoxCodeGraph extends Context.Service<
  FoxCodeGraph,
  {
    readonly query: (input: CodeGraphInput) => Effect.Effect<CodeGraphResult, CodeGraphError>;
  }
>()("t3/project/FoxCodeGraph") {}

const make = Effect.gen(function* () {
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

  const resolveWorkspace = Effect.fn("FoxCodeGraph.resolveWorkspace")(function* (
    input: CodeGraphInput,
  ) {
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

  const queryWorkspace = Effect.fn("FoxCodeGraph.queryWorkspace")(function* (
    cwd: string,
    input: CodeGraphInput,
  ) {
    const executable = yield* findFoxExecutable("fox");
    if (!executable) return empty("unavailable");
    const run = (args: ReadonlyArray<string>) =>
      runner.run({
        command: executable,
        args,
        cwd,
        env,
        timeout: PROCESS_TIMEOUT,
        maxOutputBytes: OUTPUT_BYTES,
      });

    const status = yield* run(["status"]);
    if (status.code !== 0 || status.stdoutInvalidUtf8) return empty("unavailable");
    // Fox can resolve a nested directory or an unindexed worktree to its main repository.
    const indexRoot =
      /^\* .+? \[(?:repo|dir|huge)\] (.+) {2}files=\d+ sections=\d+ milestones=\d+ summary_dirs=\d+ memory=\d+ {2}indexed /mu.exec(
        status.stdout,
      )?.[1];
    if (indexRoot !== cwd) return empty("unindexed");

    const args = ["code", input.symbol, "--rel", input.relation, "--json", "--budget", "4000"];
    let output = "";
    const jsonPages: CodeGraphResult[] = [];
    let cliCursor = 0;
    let truncated = false;
    for (let page = 0; page < MAX_CLI_PAGES; page++) {
      const code = yield* run(cliCursor === 0 ? args : [...args, "--cursor", String(cliCursor)]);
      if (code.stdoutInvalidUtf8) return empty("unavailable");
      if (code.code !== 0) {
        return empty(
          /no store yet|project not indexed/u.test(code.stderr) ? "unindexed" : "unavailable",
        );
      }
      if (code.stdout.trimStart().startsWith("{")) {
        if (output) return empty("unavailable");
        const pageResult = parseFoxJsonCodeGraph(input.relation, code.stdout);
        if (!pageResult) return empty("unavailable");
        jsonPages.push(pageResult);
        const next = pageResult.nextCursor;
        truncated = next !== undefined;
        if (next === undefined || next <= cliCursor) break;
        cliCursor = next;
        continue;
      }
      if (jsonPages.length > 0) return empty("unavailable");
      const cut = /^\+\d+ more \(answer cut\) · cursor=(\d+)\s*$/mu.exec(code.stdout);
      output += cut ? code.stdout.slice(0, cut.index) : code.stdout;
      const next = Number(cut?.[1]);
      truncated = Number.isSafeInteger(next) && next > cliCursor;
      if (!truncated) break;
      cliCursor = next;
    }

    const [firstPage] = jsonPages;
    const graph = firstPage
      ? {
          ...firstPage,
          edges: jsonPages.flatMap((page) => page.edges),
          stale: jsonPages.some((page) => page.stale),
          incomplete: jsonPages.some((page) => page.incomplete),
        }
      : parseFoxCodeGraph(input.relation, output);
    if (!graph) return empty("unavailable");

    const localize = <T extends { readonly path: string }>(row: T) =>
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

    let matches: ReadonlyArray<CodeGraphMatch> = graph.matches;
    if (graph.status === "not-found" || (!firstPage && graph.status === "ambiguous")) {
      const found = yield* run([
        "find",
        input.symbol,
        "--kind",
        "symbol",
        "--limit",
        "12",
        "--budget",
        "4000",
        "--json",
      ]).pipe(Effect.orElseSucceed(() => undefined));
      if (found?.code === 0 && !found.stdoutInvalidUtf8) {
        matches = [...matches, ...parseFoxSymbolMatches(found.stdout)];
      }
    }
    const safeMatches = yield* Effect.forEach(matches, localize, { concurrency: 8 });
    const definitions = new Map(
      safeMatches.flatMap((match) =>
        match === null ? [] : [[JSON.stringify([match.path, match.line, match.name]), match]],
      ),
    );
    const safeEdges = yield* Effect.forEach(graph.edges, localize, { concurrency: 8 });
    const edges = safeEdges.filter((edge) => edge !== null);
    const cursor = input.cursor ?? 0;
    const nextCursor = cursor + PAGE_SIZE;
    const { target, nextCursor: _cliCursor, ...result } = graph;
    const safeTarget = target ? yield* localize(target) : null;
    return yield* decodeGraphResult({
      ...result,
      ...(safeTarget ? { target: safeTarget } : {}),
      edges: edges.slice(cursor, nextCursor),
      matches: [...definitions.values()],
      ...(truncated ? { truncated } : {}),
      ...(nextCursor < edges.length ? { nextCursor } : {}),
    });
  });

  const query: FoxCodeGraph["Service"]["query"] = Effect.fn("FoxCodeGraph.query")(
    function* (input) {
      const request = yield* decodeGraphInput(input).pipe(
        Effect.mapError(
          () => new CodeGraphError({ message: "The code graph request is invalid." }),
        ),
      );
      const workspace = yield* resolveWorkspace(request).pipe(
        Effect.mapError(
          () => new CodeGraphError({ message: "The code graph workspace is unavailable." }),
        ),
      );
      if (workspace === undefined) {
        return yield* new CodeGraphError({ message: "The code graph workspace is unavailable." });
      }
      return yield* queryWorkspace(workspace, request).pipe(
        Effect.timeoutOrElse({
          duration: "8 seconds",
          orElse: () => Effect.succeed(empty("unavailable")),
        }),
        Effect.orElseSucceed(() => empty("unavailable")),
      );
    },
  );
  return FoxCodeGraph.of({ query });
});

export const layer = Layer.effect(FoxCodeGraph, make);
