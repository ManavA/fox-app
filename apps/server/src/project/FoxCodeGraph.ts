import {
  CodeGraphError,
  CodeGraphInput,
  type CodeGraphMatch,
  CodeGraphResult,
} from "@t3tools/contracts/project";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  parseFoxCodeGraph,
  parseFoxJsonCodeGraph,
  parseFoxSymbolMatches,
} from "./FoxCodeGraphOutput.ts";
import * as FoxWorkspace from "./FoxWorkspace.ts";

const PAGE_SIZE = 40;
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
  const { resolveWorkspace, findFoxExecutable, run, localize } = yield* FoxWorkspace.make;

  const queryWorkspace = Effect.fn("FoxCodeGraph.queryWorkspace")(function* (
    cwd: string,
    input: CodeGraphInput,
  ) {
    const executable = yield* findFoxExecutable("fox");
    if (!executable) return empty("unavailable");
    const status = yield* run(executable, cwd, ["status"]);
    if (status.code !== 0 || status.stdoutInvalidUtf8) return empty("unavailable");
    // Fox can resolve a nested directory or an unindexed worktree to its main repository.
    const indexRoot = FoxWorkspace.parseIndexRoot(status.stdout);
    if (indexRoot !== cwd) return empty("unindexed");

    const args = ["code", input.symbol, "--rel", input.relation, "--json", "--budget", "4000"];
    let output = "";
    const jsonPages: CodeGraphResult[] = [];
    let cliCursor = 0;
    let truncated = false;
    for (let page = 0; page < MAX_CLI_PAGES; page++) {
      const code = yield* run(
        executable,
        cwd,
        cliCursor === 0 ? args : [...args, "--cursor", String(cliCursor)],
      );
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

    let matches: ReadonlyArray<CodeGraphMatch> = graph.matches;
    if (graph.status === "not-found" || (!firstPage && graph.status === "ambiguous")) {
      const found = yield* run(executable, cwd, [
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
    const safeMatches = yield* Effect.forEach(matches, (row) => localize(cwd, row), {
      concurrency: 8,
    });
    const definitions = new Map(
      safeMatches.flatMap((match) =>
        match === null ? [] : [[JSON.stringify([match.path, match.line, match.name]), match]],
      ),
    );
    const safeEdges = yield* Effect.forEach(graph.edges, (row) => localize(cwd, row), {
      concurrency: 8,
    });
    const edges = safeEdges.filter((edge) => edge !== null);
    const cursor = input.cursor ?? 0;
    const nextCursor = cursor + PAGE_SIZE;
    const { target, nextCursor: _cliCursor, ...result } = graph;
    const safeTarget = target ? yield* localize(cwd, target) : null;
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
        Effect.tapError((error) => Effect.logWarning("Invalid code graph request", error)),
        Effect.mapError(
          () => new CodeGraphError({ message: "The code graph request is invalid." }),
        ),
      );
      const workspace = yield* resolveWorkspace(request).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Could not resolve the code graph workspace", error),
        ),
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
