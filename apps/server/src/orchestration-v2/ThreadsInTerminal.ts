import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";

/**
 * Threads whose agent runs in a terminal. ThreadTerminalService adds and removes them, and
 * ProviderSessionManager opens no session for them: two processes on one native session each miss
 * what the other writes.
 */
export class ThreadsInTerminal extends Context.Reference<Set<ThreadId>>(
  "t3/orchestration-v2/ThreadsInTerminal",
  { defaultValue: () => new Set() },
) {}
