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

import { FoxGraphPage, parseFoxSymbolMatches, readFoxGraphPage } from "./FoxCodeGraphOutput.ts";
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
  const { resolve, inspect, answer, run, isMainCheckout, localize } =
    yield* FoxWorkspace.FoxWorkspace;

  const queryWorkspace = Effect.fn("FoxCodeGraph.queryWorkspace")(function* (
    cwd: string,
    input: CodeGraphInput,
  ) {
    const { executable, root } = yield* inspect(cwd);
    // Fox answers for a nested directory or an unindexed worktree from the main repository's index.
    if (root === undefined) {
      if (!(yield* isMainCheckout(cwd))) return empty("unavailable");
    } else if (root !== cwd) return empty("unindexed");

    const pages: CodeGraphResult[] = [];
    let cliCursor = 0;
    let truncated = false;
    for (let page = 0; page < MAX_CLI_PAGES; page++) {
      const result = readFoxGraphPage(
        yield* answer(
          executable,
          cwd,
          [
            "code",
            input.symbol,
            "--rel",
            input.relation,
            "--json",
            "--budget",
            "4000",
            ...(cliCursor === 0 ? [] : ["--cursor", String(cliCursor)]),
          ],
          FoxGraphPage,
        ),
      );
      pages.push(result);
      const next = result.nextCursor;
      truncated = next !== undefined;
      if (next === undefined || next <= cliCursor) break;
      cliCursor = next;
    }

    const [firstPage] = pages;
    if (!firstPage) return empty("unavailable");
    const graph = {
      ...firstPage,
      edges: pages.flatMap((page) => page.edges),
      stale: pages.some((page) => page.stale),
      incomplete: pages.some((page) => page.incomplete),
    };

    let matches: ReadonlyArray<CodeGraphMatch> = graph.matches;
    if (graph.status === "not-found") {
      const found = yield* run(executable, cwd, [
        "find",
        input.symbol,
        "--kind",
        "symbol",
        "--limit",
        "12",
        "--budget",
        "4000",
      ]).pipe(Effect.orElseSucceed(() => undefined));
      if (found?.code === 0 && !found.stdoutInvalidUtf8) {
        matches = parseFoxSymbolMatches(found.stdout);
      }
    }
    const top = { cwd, prefix: "" };
    const safeMatches = yield* Effect.forEach(matches, (row) => localize(top, row), {
      concurrency: 8,
    });
    const definitions = new Map(
      safeMatches.flatMap((match) =>
        match === null ? [] : [[JSON.stringify([match.path, match.line, match.name]), match]],
      ),
    );
    const safeEdges = yield* Effect.forEach(graph.edges, (row) => localize(top, row), {
      concurrency: 8,
    });
    const edges = safeEdges.filter((edge) => edge !== null);
    const cursor = input.cursor ?? 0;
    const nextCursor = cursor + PAGE_SIZE;
    const { target, nextCursor: _cliCursor, ...result } = graph;
    const safeTarget = target ? yield* localize(top, target) : null;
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
      const workspace = yield* resolve(request).pipe(
        Effect.tapError(({ reason }) =>
          Effect.logDebug("No workspace for the code graph", { reason }),
        ),
        Effect.mapError(
          () => new CodeGraphError({ message: "The code graph workspace is unavailable." }),
        ),
      );
      return yield* queryWorkspace(workspace, request).pipe(
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () => Effect.succeed(empty("unavailable")),
        }),
        Effect.catchTags({
          FoxError: ({ reason }) =>
            Effect.succeed(
              empty(
                reason === "missing" || reason === "too-old" || reason === "unindexed"
                  ? reason
                  : "unavailable",
              ),
            ),
        }),
        Effect.orElseSucceed(() => empty("unavailable")),
      );
    },
  );
  return FoxCodeGraph.of({ query });
});

export const layer = Layer.effect(FoxCodeGraph, make);
