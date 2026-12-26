import { FoxError, type FoxReadInput, FoxReadResult } from "@t3tools/contracts/fox";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FoxWorkspace from "../project/FoxWorkspace.ts";

export class FoxRead extends Context.Service<
  FoxRead,
  {
    readonly read: (input: FoxReadInput) => Effect.Effect<FoxReadResult, FoxError>;
  }
>()("t3/fox/FoxRead") {}

const MAX_CLI_PAGES = 4;
const boardKinds = new Set([
  "packet",
  "handoff",
  "request",
  "report",
  "claim",
  "decision",
  "question",
]);

const make = Effect.gen(function* () {
  const { resolve, inspect, answer } = yield* FoxWorkspace.FoxWorkspace;

  const read = Effect.fn("FoxRead.read")(function* (input: FoxReadInput) {
    const cwd = yield* resolve({ projectId: input.projectId });
    const { executable } = yield* inspect(cwd);
    const query = input.query?.replaceAll("%", "").trim();
    const page = (cursor: number) =>
      answer(
        executable,
        cwd,
        [
          "mem",
          "read",
          "--json",
          "--cursor",
          String(cursor),
          "--budget",
          input.reference === undefined ? "1000" : "4000",
          ...(input.kind === undefined ? [] : ["--kind", input.kind]),
          // Fox drops the %: with it, a query can be neither a flag nor a handle, and a handle
          // reads any project's entry.
          ...(query ? [`%${query}`] : []),
        ],
        FoxReadResult,
      );

    let cursor = input.cursor ?? 0;
    for (let count = 0; count < MAX_CLI_PAGES; count++) {
      const { entries, nextCursor } = yield* page(cursor);
      if (nextCursor !== null && nextCursor <= cursor) {
        return yield* new FoxError({ reason: "failed" });
      }
      const matching = entries.filter(
        (entry) =>
          (input.view !== "board" || boardKinds.has(entry.kind)) &&
          (input.reference === undefined || entry.handle === input.reference),
      );
      if (input.reference !== undefined && matching.length > 0) {
        // The project's own list names it, so reading it by handle stays in the project.
        const { entries: whole } = yield* answer(
          executable,
          cwd,
          ["mem", "read", input.reference, "--json"],
          FoxReadResult,
        );
        return { entries: whole, nextCursor: null };
      }
      if (matching.length > 0 || nextCursor === null) return { entries: matching, nextCursor };
      cursor = nextCursor;
    }
    return { entries: [], nextCursor: cursor };
  });

  return FoxRead.of({ read });
});

export const layer = Layer.effect(FoxRead, make);
