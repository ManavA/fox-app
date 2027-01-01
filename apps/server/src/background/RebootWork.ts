import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import { RebootWorkItem, type RebootWorkResolved } from "@t3tools/contracts/background";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { readNativeTerminalId } from "@t3tools/contracts/terminal";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../config.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import {
  restartContinuationRun,
  restartStopRequested,
} from "../orchestration-v2/RestartContinuation.ts";
import { ProcessRunner } from "../processRunner.ts";
import { TerminalManager } from "../terminal/Manager.ts";

const RebootRecord = Schema.fromJsonString(
  Schema.Struct({
    bootId: Schema.String,
    saved: Schema.Array(RebootWorkItem),
    pending: Schema.Array(RebootWorkItem),
  }),
);
type RebootRecord = typeof RebootRecord.Type;
const decodeRecord = Schema.decodeUnknownEffect(RebootRecord);
const encodeRecord = Schema.encodeSync(RebootRecord);

const workKey = (item: RebootWorkResolved) =>
  item.kind === "chat" ? `chat:${item.threadId}` : `terminal:${item.threadId}:${item.terminalId}`;

export function beginBoot(bootId: string, previous: RebootRecord | null): RebootRecord {
  const pending = new Map(previous?.pending.map((item) => [workKey(item), item]));
  if (previous !== null && previous.bootId !== bootId) {
    for (const item of previous.saved) pending.set(workKey(item), item);
  }
  return { bootId, saved: [], pending: [...pending.values()] };
}

export class RebootWork extends Context.Service<
  RebootWork,
  {
    readonly capture: Effect.Effect<void>;
    /** Chats that the reboot cut and that nobody has decided about. */
    readonly cutChats: Effect.Effect<ReadonlyArray<ThreadId>>;
    /** These go on by themselves. The person only hears of it. */
    readonly noteContinues: (chats: ReadonlyArray<ThreadId>) => Effect.Effect<void>;
    readonly pending: Effect.Effect<ReadonlyArray<RebootWorkItem>>;
    readonly resolve: (item: RebootWorkResolved) => Effect.Effect<boolean>;
  }
>()("t3/background/RebootWork") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const runner = yield* ProcessRunner;
  const { stateDir } = yield* ServerConfig;
  const projections = yield* ProjectionStoreV2;
  const terminals = yield* TerminalManager;
  const filePath = path.join(stateDir, "reboot-work.json");
  const empty = RebootWork.of({
    capture: Effect.void,
    cutChats: Effect.succeed([]),
    noteContinues: Effect.fn("RebootWork.noteContinues")(() => Effect.void),
    pending: Effect.succeed([]),
    resolve: Effect.fn("RebootWork.resolveUnsupported")(() => Effect.succeed(false)),
  });
  const readBoot = Effect.gen(function* () {
    if (platform === "darwin") {
      const { code, stdout } = yield* runner.run({
        command: "/usr/sbin/sysctl",
        args: ["-n", "kern.bootsessionuuid"],
        timeout: "2 seconds",
      });
      return code === 0 ? stdout.trim() : "";
    }
    if (platform === "linux") {
      return (yield* fs.readFileString("/proc/sys/kernel/random/boot_id")).trim();
    }
    return "";
  });
  const bootId = yield* readBoot.pipe(Effect.orElseSucceed(() => ""));
  if (!/^[0-9a-f-]{36}$/i.test(bootId)) return empty;

  const previous = yield* fs.readFileString(filePath).pipe(
    Effect.flatMap(decodeRecord),
    Effect.orElseSucceed(() => null),
  );
  let record = beginBoot(bootId, previous);
  const lock = yield* Semaphore.make(1);
  const save = (next: RebootRecord) =>
    writeFileStringAtomically({ filePath, contents: encodeRecord(next) }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.tap(() =>
        Effect.sync(() => {
          record = next;
        }),
      ),
      Effect.as(true),
      Effect.tapError(() => Effect.logWarning("Could not save work to continue after reboot")),
      Effect.orElseSucceed(() => false),
    );

  const readChats = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const ids = yield* projections.getRecoveryThreadIds("runtime");
    return yield* Effect.forEach(ids, (threadId) =>
      Effect.gen(function* () {
        const projection = yield* projections.getRuntimeRecoveryProjection(threadId);
        const run = restartContinuationRun(projection, now);
        if (
          run === undefined ||
          run.status === "completed" ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          (yield* restartStopRequested(projections.getThreadRecords, projection.thread, run))
        )
          return null;
        return {
          kind: "chat",
          threadId,
          runId: run.id,
          title: projection.thread.title,
          runtimeMode: projection.thread.runtimeMode,
          interactionMode: projection.thread.interactionMode,
        } satisfies RebootWorkItem;
      }),
    ).pipe(Effect.map((items) => items.filter((item) => item !== null)));
  }).pipe(
    Effect.tapError(() => Effect.logWarning("Could not read chats to continue after reboot")),
    Effect.orElseSucceed(() => []),
  );

  if (previous !== null && previous.bootId !== bootId) {
    const interrupted = yield* readChats;
    const pending = new Map(record.pending.map((item) => [workKey(item), item]));
    for (const item of interrupted) pending.set(workKey(item), item);
    record = { ...record, pending: [...pending.values()] };
  }
  yield* save(record);

  const capture = Effect.gen(function* () {
    const chats = yield* readChats;
    const openShells = (yield* terminals.listMetadata).filter(
      (terminal) =>
        (terminal.status === "running" || terminal.status === "starting") &&
        readNativeTerminalId(terminal.terminalId) === null,
    );
    const shells = yield* Effect.forEach(openShells, (terminal) =>
      Effect.gen(function* () {
        const command = yield* terminals.rebootCommand?.(terminal) ?? Effect.succeed(null);
        return {
          kind: "terminal",
          threadId: ThreadId.make(terminal.threadId),
          terminalId: terminal.terminalId,
          title: terminal.label,
          cwd: terminal.cwd,
          worktreePath: terminal.worktreePath,
          ...(command === null ? {} : { command }),
        } satisfies RebootWorkItem;
      }),
    );
    yield* lock.withPermits(1)(
      Effect.suspend(() => save({ ...record, saved: [...chats, ...shells] })),
    );
  }).pipe(Effect.withSpan("RebootWork.capture"));
  const resolve = Effect.fn("RebootWork.resolve")(function* (item: RebootWorkResolved) {
    const pending = record.pending.filter(
      (candidate) =>
        !(candidate.kind === "chat" && item.kind === "chat"
          ? candidate.threadId === item.threadId && candidate.runId === item.runId
          : workKey(candidate) === workKey(item)),
    );
    return pending.length === record.pending.length || (yield* save({ ...record, pending }));
  }, lock.withPermits(1));
  const pending = Effect.gen(function* () {
    const available = yield* Effect.forEach(
      record.pending,
      (item) =>
        Effect.gen(function* () {
          if (item.kind === "terminal") return item;
          const projection = yield* projections.getRuntimeRecoveryProjection(item.threadId);
          const { thread } = projection;
          const latest = latestExecutedRun(projection.runs);
          if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
          if (item.continues === true) return item;
          if (
            latest?.id !== item.runId ||
            latest.cutByRestart !== true ||
            latest.providerInstanceId !== thread.providerInstanceId
          )
            return null;
          return {
            ...item,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
          };
        }).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: 2 },
    );
    return available.filter((item) => item !== null);
  }).pipe(Effect.withSpan("RebootWork.pending"));

  const cutChats = Effect.gen(function* () {
    const held = yield* Effect.forEach(
      record.pending.flatMap((item) =>
        item.kind === "chat" && item.continues !== true ? [item] : [],
      ),
      (item) =>
        projections.getRuntimeRecoveryProjection(item.threadId).pipe(
          Effect.map(({ runs }) =>
            latestExecutedRun(runs)?.id === item.runId ? item.threadId : null,
          ),
          Effect.orElseSucceed(() => null),
        ),
      { concurrency: 2 },
    );
    return held.filter((threadId) => threadId !== null);
  });

  const noteContinues = Effect.fn("RebootWork.noteContinues")(function* (
    chats: ReadonlyArray<ThreadId>,
  ) {
    if (chats.length === 0) return;
    yield* save({
      ...record,
      pending: record.pending.map((item) =>
        item.kind === "chat" && chats.includes(item.threadId) ? { ...item, continues: true } : item,
      ),
    });
  }, lock.withPermits(1));

  return RebootWork.of({
    capture,
    cutChats,
    noteContinues,
    pending,
    resolve,
  });
});

export const layer = Layer.effect(RebootWork, make);
