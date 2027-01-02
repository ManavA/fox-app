import {
  isOrchestrationV2WorkActive,
  OrchestrationV2CommandOutputError,
  type OrchestrationV2ActivityLine,
  type OrchestrationV2ActivityLinesFrame,
  type OrchestrationV2ActivityStep,
  type OrchestrationV2CommandOutputFrame,
  type OrchestrationV2SubscribeCommandOutputInput,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  normalizeTerminalOutput,
  TERMINAL_OUTPUT_TAIL_CHARS,
  TerminalOutputBuffer,
} from "@t3tools/shared/terminalOutput";
import { activityStepKey, activityStepOf, WEB_SEARCH_LINE } from "@t3tools/shared/activityStep";
import {
  nextComputerStep,
  type ComputerStep,
  type StepContext,
} from "@t3tools/shared/computerSteps";
import { calledTool } from "@t3tools/shared/toolScript";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as HistoryReads from "../diagnostics/HistoryReads.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/** Output bypasses orchestration events; expanded rows receive tails, coalesced appends, then persisted output. */

/** Fastest a subscriber receives frames while output flows. */
const COMMAND_OUTPUT_FRAME_INTERVAL_MS = 100;
/** After a subscriber falls behind and is sent the whole tail, it waits this long. */
const COMMAND_OUTPUT_REPLACE_INTERVAL_MS = 500;
/** Raw text a subscriber may accumulate before it is sent the tail instead. */
const COMMAND_OUTPUT_MAX_APPEND_CHARS = 16 * 1024;
/** Evict the least recently written command beyond this limit. */
const MAX_LIVE_COMMANDS = 64;
/** Retain finished tails for settlements that omit output. */
const MAX_FINISHED_COMMANDS = 16;
/** Lists need the newest line, not every line. */
const ACTIVITY_LINES_INTERVAL_MS = 1_000;
const ACTIVITY_LINE_MAX_CHARS = 200;
const MAX_ACTIVITY_THREADS = 512;
const MAX_FINAL_SOURCE_CHARS = TERMINAL_OUTPUT_TAIL_CHARS * 4;

interface Subscriber {
  pendingAppend: string;
  needsReplace: boolean;
  /** `needsReplace` was caused by the subscriber falling behind. */
  overflowed: boolean;
  readonly wake: Queue.Queue<void>;
}

type ActivityText = Pick<OrchestrationV2ActivityLine, "kind" | "text" | "output" | "step">;

interface LineSubscriber {
  /** Each thread's newest step since the last frame. Null reads the command's live output. */
  readonly changed: Map<
    ThreadId,
    { readonly itemId: TurnItemId; readonly line: ActivityText | null }
  >;
  readonly wake: Queue.Queue<void>;
}

export type CommandOutputTarget = OrchestrationV2SubscribeCommandOutputInput;

export interface CommandOutputHubShape {
  readonly append: (
    input: CommandOutputTarget & {
      readonly chunk: string;
      readonly replace?: boolean | undefined;
      readonly snapshot?: (() => string) | undefined;
    },
  ) => Effect.Effect<void>;
  /** Retains the tail briefly for settlements without output; otherwise rows use persisted output. */
  readonly finish: (input: CommandOutputTarget) => Effect.Effect<void>;
  /** Running command rows store output at most once, so reads of a row take the live tail. */
  readonly withLiveOutput: (
    item: OrchestrationV2TurnItem,
  ) => Effect.Effect<OrchestrationV2TurnItem>;
  readonly subscribe: (
    input: CommandOutputTarget,
  ) => Stream.Stream<OrchestrationV2CommandOutputFrame, OrchestrationV2CommandOutputError>;
  /** The newest line of each thread at work, for lists that show many threads at once. */
  readonly activityLines: Stream.Stream<OrchestrationV2ActivityLinesFrame>;
}

export class CommandOutputHub extends Context.Service<CommandOutputHub, CommandOutputHubShape>()(
  "t3/orchestration-v2/CommandOutputHub",
) {}

const isCommandOutputError = Schema.is(OrchestrationV2CommandOutputError);

function commandKey(target: CommandOutputTarget): string {
  return `${target.threadId}\u0000${target.itemId}`;
}

function newestLine(text: string): string {
  // Long output is common here, so look only at its end.
  const lines = text.slice(-4_096).split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!.replace(/\u001B\[[\d;]*m/gu, "").trim();
    if (line !== "") return line.slice(0, ACTIVITY_LINE_MAX_CHARS);
  }
  return "";
}

/** Thoughts are Markdown. The line under a chat shows their newest words without the marks. */
function newestWords(text: string): string {
  const lines = text.slice(-4_096).split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!.trim();
    if (/^(?:```|\||[{[](?!.*\]\()|"[^"]*"\s*:)/u.test(line)) continue;
    const words = line
      .replace(/^(?:(?:>|#{1,6}|[-*+]|\d+[.)])\s+)+/u, "")
      .replace(/^\[[ x]\]\s+/iu, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
      .replace(/(\*\*|__)(\S|\S.*?\S)\1/gu, "$2")
      .replace(/`([^`]+)`/gu, "$1")
      .replace(/(^|\s)\*(\S|\S.*?\S)\*(?=\s|$)/gu, "$1$2")
      .trim();
    if (/\p{L}/u.test(words)) return words;
  }
  return "";
}

const withStep = (line: ActivityText | null, step: OrchestrationV2ActivityStep | undefined) =>
  line === null || step === undefined ? line : { ...line, step };

function itemActivityLine(
  item: OrchestrationV2TurnItem,
  computerStep?: ComputerStep,
): ActivityText | null {
  const line = (kind: OrchestrationV2ActivityLine["kind"], text: string | null | undefined) => {
    const newest = newestLine(text ?? "");
    return newest === "" ? null : { kind, text: newest };
  };
  switch (item.type) {
    case "command_execution": {
      const command = line("command", item.input.split("\n", 1)[0]);
      const output = newestLine(item.output ?? "");
      return command === null
        ? line("output", output)
        : { ...command, ...(output ? { output } : {}) };
    }
    case "reasoning":
      return line("thinking", newestWords(item.text));
    case "file_change":
      return line("edit", item.changes?.[0]?.path ?? item.fileName);
    case "web_search":
      return withStep(line("tool", WEB_SEARCH_LINE), activityStepOf(item));
    case "dynamic_tool":
      return withStep(
        line("tool", calledTool(item).call.toolName ?? item.title),
        activityStepOf(item, computerStep),
      );
    case "file_search":
      return line("tool", item.pattern);
    default:
      return null;
  }
}

function persistedCommandOutput(output: string | undefined): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (output === undefined) return { text: "", truncated: false };
  let source = output;
  if (output.length > MAX_FINAL_SOURCE_CHARS) {
    // Cut at a newline to avoid splitting escape sequences.
    source = output.slice(output.length - MAX_FINAL_SOURCE_CHARS);
    const newline = source.indexOf("\n");
    if (newline !== -1 && source.length - (newline + 1) >= TERMINAL_OUTPUT_TAIL_CHARS) {
      source = source.slice(newline + 1);
    }
  }
  const normalized = normalizeTerminalOutput(source);
  return {
    text: normalized.text,
    truncated: normalized.truncated || source.length !== output.length,
  };
}

function setBounded<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  max: number,
  onEvict?: (key: string) => void,
): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= max) return;
  const oldest = map.keys().next().value!;
  map.delete(oldest);
  onEvict?.(oldest);
}

export const make = Effect.gen(function* () {
  const observeRead = yield* HistoryReads.HistoryReads;
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const tails = new Map<string, TerminalOutputBuffer>();
  const finished = new Map<string, TerminalOutputBuffer>();
  const activityCommands = new Map<string, string>();
  const subscribers = new Map<string, Set<Subscriber>>();

  const lineSubscribers = new Set<LineSubscriber>();

  const wakeAll = (key: string, chunk: string, replace = false) =>
    Effect.forEach(
      subscribers.get(key) ?? [],
      (subscriber) => {
        if (replace) {
          subscriber.needsReplace = true;
          subscriber.overflowed = false;
          subscriber.pendingAppend = "";
        } else if (!subscriber.needsReplace) {
          subscriber.pendingAppend += chunk;
          if (subscriber.pendingAppend.length > COMMAND_OUTPUT_MAX_APPEND_CHARS) {
            subscriber.needsReplace = true;
            subscriber.overflowed = true;
            subscriber.pendingAppend = "";
          }
        }
        return Queue.offer(subscriber.wake, undefined);
      },
      { discard: true },
    );

  const append: CommandOutputHubShape["append"] = (input) =>
    Effect.suspend(() => {
      if (input.chunk.length === 0 && !input.replace) return Effect.void;
      const key = commandKey(input);
      const previous = tails.get(key);
      const recover = !input.replace && previous === undefined ? input.snapshot : undefined;
      const replace = input.replace === true || recover !== undefined;
      const chunk = recover === undefined ? input.chunk : recover();
      const tail = replace || previous === undefined ? new TerminalOutputBuffer() : previous;
      tail.append(chunk);
      setBounded(tails, key, tail, MAX_LIVE_COMMANDS, (oldest) => {
        // Eviction invalidates viewers' state; resync on their next frame.
        for (const subscriber of subscribers.get(oldest) ?? []) {
          subscriber.needsReplace = true;
          subscriber.pendingAppend = "";
        }
      });
      for (const { changed } of lineSubscribers)
        changed.set(input.threadId, { itemId: input.itemId, line: null });
      return Effect.forEach(lineSubscribers, ({ wake }) => Queue.offer(wake, undefined), {
        discard: true,
      }).pipe(Effect.andThen(wakeAll(key, chunk, replace)));
    });

  const finish: CommandOutputHubShape["finish"] = (target) =>
    Effect.sync(() => {
      const key = commandKey(target);
      const tail = tails.get(key);
      if (tail === undefined) return;
      tails.delete(key);
      setBounded(finished, key, tail, MAX_FINISHED_COMMANDS);
    });

  const subscribe: CommandOutputHubShape["subscribe"] = (target) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const key = commandKey(target);
        const wake = yield* Queue.sliding<void>(1);
        const subscriber: Subscriber = {
          pendingAppend: "",
          needsReplace: true,
          overflowed: false,
          wake,
        };
        // Subscribe before reading to avoid losing intervening chunks.
        const keySubscribers = subscribers.get(key) ?? new Set<Subscriber>();
        keySubscribers.add(subscriber);
        subscribers.set(key, keySubscribers);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            keySubscribers.delete(subscriber);
            if (keySubscribers.size === 0 && subscribers.get(key) === keySubscribers) {
              subscribers.delete(key);
            }
          }),
        );

        // Persisted items provide settlement and final output; snapshot-only providers (ACP, Pi) also stream here.
        let snapshotOutput: string | undefined;
        let lost: Cause.Cause<unknown> | undefined;
        let settled: Extract<OrchestrationV2TurnItem, { type: "command_execution" }> | undefined;
        let streamObserved = false;
        const observe = (item: OrchestrationV2TurnItem | undefined, fromStream = false) =>
          Effect.suspend(() => {
            if (item === undefined || item.type !== "command_execution") return Effect.void;
            if (!isOrchestrationV2WorkActive(item.status)) {
              settled = item;
              if (fromStream) streamObserved = true;
            } else if (item.output !== undefined && item.output !== snapshotOutput) {
              snapshotOutput = item.output;
              if (fromStream) streamObserved = true;
            } else {
              return Effect.void;
            }
            subscriber.needsReplace = true;
            return Queue.offer(wake, undefined);
          });
        const fromSequence = yield* eventSink.latestSequence({ threadId: target.threadId });
        yield* eventSink
          .stream({
            threadId: target.threadId,
            afterSequence: fromSequence,
            eventType: "turn-item.updated",
          })
          .pipe(
            Stream.runForEach((stored) =>
              stored.event.type === "turn-item.updated" && stored.event.payload.id === target.itemId
                ? observe(stored.event.payload, true)
                : Effect.void,
            ),
            // A lost event stream cannot settle the row; end with an error.
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                lost = cause;
              }).pipe(Effect.andThen(Queue.offer(wake, undefined))),
            ),
            Effect.forkScoped,
          );
        const item = yield* projections.getTurnItem(target);
        // Non-command rows would hold output subscriptions open forever.
        if (item === null || item.type !== "command_execution") {
          return yield* new OrchestrationV2CommandOutputError({
            threadId: target.threadId,
            message: "No such command.",
          });
        }
        const settledAtSubscribe = !streamObserved && !isOrchestrationV2WorkActive(item.status);
        if (!streamObserved) yield* observe(item);
        yield* Queue.offer(wake, undefined);

        let lastFrameAt: number | undefined;
        let throttle = COMMAND_OUTPUT_FRAME_INTERVAL_MS;
        const nextFrame = Effect.gen(function* (): Effect.fn.Return<
          OrchestrationV2CommandOutputFrame,
          OrchestrationV2CommandOutputError
        > {
          yield* Queue.take(wake);
          if (lost !== undefined) {
            return yield* new OrchestrationV2CommandOutputError({
              threadId: target.threadId,
              message: "Lost the chat's event stream.",
              cause: Cause.squash(lost),
            });
          }
          const now = yield* Clock.currentTimeMillis;
          if (lastFrameAt !== undefined && now - lastFrameAt < throttle) {
            yield* Effect.sleep(throttle - (now - lastFrameAt));
          }
          lastFrameAt = yield* Clock.currentTimeMillis;
          throttle = COMMAND_OUTPUT_FRAME_INTERVAL_MS;
          const tail = tails.get(key) ?? finished.get(key);
          if (settled !== undefined) {
            const output =
              settled.output === undefined && tail !== undefined
                ? { text: tail.read().text, truncated: tail.truncated }
                : persistedCommandOutput(commandItemOutput(settled));
            if (settledAtSubscribe) {
              observeRead?.("command", [{ ...settled, output: output.text }]);
            }
            return {
              kind: "replace",
              ...output,
              ...(settled.savedOutputPath !== undefined
                ? { savedOutputPath: settled.savedOutputPath }
                : {}),
              running: false,
            };
          }
          if (subscriber.needsReplace || tail === undefined) {
            if (subscriber.overflowed) throttle = COMMAND_OUTPUT_REPLACE_INTERVAL_MS;
            subscriber.needsReplace = false;
            subscriber.overflowed = false;
            subscriber.pendingAppend = "";
            if (tail === undefined) {
              return { kind: "replace", ...persistedCommandOutput(snapshotOutput), running: true };
            }
            const { text, pending, truncated } = tail.read();
            // The next append may finish a pending escape.
            return {
              kind: "replace",
              text: text + pending,
              truncated,
              running: true,
            };
          }
          const text = subscriber.pendingAppend;
          subscriber.pendingAppend = "";
          return { kind: "append", text, truncated: tail.truncated, running: true };
        });
        return Stream.fromEffectRepeat(nextFrame).pipe(
          Stream.filter((frame) => frame.kind !== "append" || frame.text.length > 0),
          Stream.takeUntil((frame) => !frame.running),
        );
      }).pipe(
        Effect.mapError((cause) =>
          isCommandOutputError(cause)
            ? cause
            : new OrchestrationV2CommandOutputError({
                threadId: target.threadId,
                message: "Failed to read command output.",
                cause,
              }),
        ),
      ),
    );

  const activityLines: CommandOutputHubShape["activityLines"] = Stream.unwrap(
    Effect.gen(function* () {
      const wake = yield* Queue.sliding<void>(1);
      const subscriber: LineSubscriber = { changed: new Map(), wake };
      lineSubscribers.add(subscriber);
      yield* Effect.addFinalizer(() => Effect.sync(() => lineSubscribers.delete(subscriber)));
      for (const key of tails.keys()) {
        const [threadId, itemId] = key.split("\u0000");
        subscriber.changed.set(ThreadId.make(threadId!), {
          itemId: TurnItemId.make(itemId!),
          line: null,
        });
      }
      if (subscriber.changed.size > 0) yield* Queue.offer(wake, undefined);
      const computerContexts = new Map<ThreadId, StepContext>();
      yield* eventSink
        .stream({
          afterSequence: yield* eventSink.latestSequence(),
          eventType: "turn-item.updated",
        })
        .pipe(
          Stream.runForEach(({ event }) => {
            if (
              event.type !== "turn-item.updated" ||
              !isOrchestrationV2WorkActive(event.payload.status)
            ) {
              return Effect.void;
            }
            const item = event.payload;
            const steps =
              item.type === "dynamic_tool"
                ? nextComputerStep(item, computerContexts.get(item.threadId))
                : undefined;
            if (steps?.step !== undefined) {
              setBounded(computerContexts, item.threadId, steps.after, MAX_ACTIVITY_THREADS);
            }
            const line = itemActivityLine(item, steps?.step);
            if (line === null) return Effect.void;
            subscriber.changed.set(event.payload.threadId, { itemId: event.payload.id, line });
            return Queue.offer(wake, undefined);
          }),
          Effect.forkScoped,
        );
      const sent = new Map<ThreadId, string>();
      let nextFrameAt = 0;
      const nextFrame = Effect.gen(function* () {
        yield* Queue.take(wake);
        // What changes during the wait goes out as one line per thread.
        const wait = nextFrameAt - (yield* Clock.currentTimeMillis);
        if (wait > 0) yield* Effect.sleep(wait);
        const now = yield* Clock.currentTimeMillis;
        nextFrameAt = now + ACTIVITY_LINES_INTERVAL_MS;
        const at = DateTime.formatIso(DateTime.makeUnsafe(now));
        const frame: OrchestrationV2ActivityLine[] = [];
        const pending = [...subscriber.changed];
        subscriber.changed.clear();
        for (const [threadId, { itemId, line }] of pending) {
          const key = commandKey({ threadId, itemId });
          let activity = line;
          if (activity?.kind === "command") {
            setBounded(activityCommands, key, activity.text, MAX_ACTIVITY_THREADS);
          }
          if (activity === null) {
            let command = activityCommands.get(key);
            if (command === undefined) {
              const item = yield* projections
                .getTurnItem({ threadId, itemId })
                .pipe(Effect.orElseSucceed(() => null));
              if (item?.type === "command_execution") {
                command = newestLine(item.input.split("\n", 1)[0] ?? "");
                setBounded(activityCommands, key, command, MAX_ACTIVITY_THREADS);
              }
            }
            const output = newestLine((tails.get(key) ?? finished.get(key))?.read().text ?? "");
            activity = command
              ? { kind: "command", text: command, ...(output ? { output } : {}) }
              : { kind: "output", text: output };
          }
          const { kind, text, output } = activity;
          const step = `${itemId}\u0000${kind}\u0000${text}\u0000${output ?? ""}\u0000${activityStepKey(activity.step)}`;
          if (text === "" || sent.get(threadId) === step) continue;
          setBounded(sent, threadId, step, MAX_ACTIVITY_THREADS);
          frame.push({ threadId, ...activity, at });
        }
        return frame;
      });
      return Stream.fromEffectRepeat(nextFrame).pipe(Stream.filter((frame) => frame.length > 0));
    }).pipe(Effect.orDie),
  );

  const withLiveOutput: CommandOutputHubShape["withLiveOutput"] = (item) =>
    Effect.sync(() => {
      if (item.type !== "command_execution" || !isOrchestrationV2WorkActive(item.status)) {
        return item;
      }
      const key = commandKey({ threadId: item.threadId, itemId: item.id });
      const tail = tails.get(key) ?? finished.get(key);
      return tail === undefined ? item : { ...item, output: tail.read().text };
    });

  return CommandOutputHub.of({ append, finish, subscribe, activityLines, withLiveOutput });
});

export const layer: Layer.Layer<
  CommandOutputHub,
  never,
  EventSink.EventSinkV2 | ProjectionStore.ProjectionStoreV2
> = Layer.effect(CommandOutputHub, make);
