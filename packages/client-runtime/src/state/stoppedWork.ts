import {
  MessageId,
  type EnvironmentId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { msg, mSource, type Msg } from "gt-i18n";

import type {
  InterruptThreadTurnInput,
  ResumeThreadQueueInput,
  StartThreadTurnInput,
} from "../operations/index.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { AtomCommandResult } from "./runtime.ts";
import { isThreadRunWorking } from "./threadInbox.ts";

const NAMED = 8;
const LIVE: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

type Command<Input, E> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<unknown, E>>;

export interface StoppedRun {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

/** A run that waits for an answer still holds its agent. */
export const canStopThread = (thread: EnvironmentThreadShell): boolean =>
  isThreadRunWorking(thread) || LIVE.has(thread.latestRun?.status ?? "");

/** The chats whose stopped run is still their last one, so nothing the person did since is undone. */
export const continuableThreads = (
  stopped: ReadonlyArray<StoppedRun>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> => {
  const runs = new Set(stopped.map((run) => `${run.environmentId}:${run.threadId}:${run.runId}`));
  return threads.filter(
    ({ environmentId, id, latestRun }) =>
      latestRun?.status === "interrupted" && runs.has(`${environmentId}:${id}:${latestRun.runId}`),
  );
};

/** Names the chats, as many as a question can hold, under a line with the count. */
export function bulkQuestion(
  kind: "stop" | "continue",
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "title">>,
  resolve: (message: string | Msg) => string = mSource,
): { readonly title: string; readonly names: ReadonlyArray<string> } {
  const only = threads.length === 1 ? threads[0]!.title : null;
  const count = threads.length;
  const title =
    kind === "stop"
      ? only === null
        ? resolve(msg`Stop ${{ count }} chats?`)
        : resolve(msg`Stop "${{ title: only }}"?`)
      : only === null
        ? resolve(msg`Continue ${{ count }} chats?`)
        : resolve(msg`Continue "${{ title: only }}"?`);
  return {
    title,
    names:
      only === null
        ? [
            ...threads.slice(0, NAMED).map((thread) => thread.title),
            ...(count > NAMED ? [resolve(msg`and ${{ count: count - NAMED }} more`)] : []),
          ]
        : [],
  };
}

const lastRunIds = (threads: ReadonlyArray<EnvironmentThreadShell>, of: EnvironmentThreadShell) => {
  const now = threads.find(
    ({ environmentId, id }) => environmentId === of.environmentId && id === of.id,
  );
  return [now?.runtime?.activeRunId, now?.latestRun?.runId].filter((runId) => runId != null);
};

/**
 * Stops all of them at once. Returns what stopped, and the chats that did not. A chat can begin
 * its next message before the stop reaches it, so `read` gives the chats as they are before and
 * after.
 */
export async function stopThreads<E>(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  interrupt: Command<InterruptThreadTurnInput, E>,
  read: () => ReadonlyArray<EnvironmentThreadShell>,
) {
  const before = read();
  const results = await Promise.all(
    threads.map(({ environmentId, id }) => interrupt({ environmentId, input: { threadId: id } })),
  );
  const after = read();
  return {
    failed: threads.filter((_, at) => results[at]!._tag === "Failure"),
    stopped: threads.flatMap((thread, at): ReadonlyArray<StoppedRun> =>
      results[at]!._tag === "Failure"
        ? []
        : [...new Set([...lastRunIds(before, thread), ...lastRunIds(after, thread)])].map(
            (runId) => ({ environmentId: thread.environmentId, threadId: thread.id, runId }),
          ),
    ),
  };
}

/** Continues each stopped run in its own chat, then lets that chat's waiting messages go on. */
export async function continueThreads<E>(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  commands: {
    readonly newId: () => string;
    readonly startTurn: Command<StartThreadTurnInput, E>;
    readonly resumeQueue: Command<ResumeThreadQueueInput, E>;
  },
) {
  const results = await Promise.all(
    threads.map(async ({ environmentId, id, latestRun, runtimeMode, interactionMode }) => {
      const continued = await commands.startTurn({
        environmentId,
        input: {
          threadId: id,
          ...(latestRun === null ? {} : { manualContinuationOfRunId: latestRun.runId }),
          message: {
            messageId: MessageId.make(commands.newId()),
            role: "user",
            text: "",
            attachments: [],
          },
          runtimeMode,
          interactionMode,
          dispatchMode: "start",
        },
      });
      return continued._tag === "Failure"
        ? continued
        : commands.resumeQueue({ environmentId, input: { threadId: id } });
    }),
  );
  return { failed: threads.filter((_, at) => results[at]!._tag === "Failure") };
}
