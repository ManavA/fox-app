import { OrchestratorMcpThreadListResult } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as PairedComputers from "../pairing/PairedComputers.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

export const list = Effect.fn("PairedAttention.list")(function* () {
  const pairing = yield* PairedComputers.PairedComputers;
  const client = yield* PeerMcpClient.PeerMcpClient;
  const snapshot = yield* Stream.runHead(pairing.changes);
  const computers = Option.isSome(snapshot) ? snapshot.value.computers : [];
  const sources = yield* Effect.forEach(
    computers,
    Effect.fnUntraced(function* (computer) {
      const source = { environmentId: computer.environmentId, label: computer.label };
      const threads = new Map<
        string,
        { readonly threadId: string; readonly title: string; readonly failed: boolean }
      >();
      if (computer.theirAccess !== "full-access") {
        return { ...source, status: "limited" as const, threads: [] };
      }
      let cursor = 0;
      for (let page = 0; page < 20; page++) {
        const result = yield* client
          .call({
            environmentId: computer.environmentId,
            tool: "t3_thread_list",
            arguments: {
              allProjects: true,
              statuses: ["waiting", "failed", "running", "queued", "starting", "preparing"],
              snoozed: false,
              cursor,
              limit: 100,
            },
            limits: { runtimeMode: "approval-required", interactionMode: "default" },
            success: OrchestratorMcpThreadListResult,
          })
          .pipe(Effect.timeoutOption(6_000), Effect.orElseSucceed(Option.none));
        if (Option.isNone(result)) {
          return { ...source, status: "unavailable" as const, threads: [...threads.values()] };
        }
        for (const thread of result.value.threads) {
          if (thread.status === "waiting" || thread.status === "failed" || thread.waitingForInput) {
            threads.set(thread.threadId, {
              threadId: thread.threadId,
              title: thread.title,
              failed: thread.status === "failed",
            });
          }
        }
        const next = result.value.nextCursor;
        if (next === null) {
          return { ...source, status: "ready" as const, threads: [...threads.values()] };
        }
        if (next <= cursor) break;
        cursor = next;
      }
      return { ...source, status: "partial" as const, threads: [...threads.values()] };
    }),
    { concurrency: 4 },
  );
  return { sources };
});
