import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import {
  State,
  Row,
  WaitReason,
  TerminalCliResult,
  isWaitCondition,
} from "../../../terminal/CliProtocol.ts";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  AGENT_TERMINAL_ID,
  TERMINAL_WRITE_MAX_LENGTH,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import { projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { assertFullAccess, readCaller, unavailable } from "../../threadAccess.ts";
import { terminalPaste, terminalScreen } from "../../../terminal/terminalScreen.ts";
import { plainText, readSnapshot } from "./handlers.ts";
import { TERMINAL_KEYS } from "./tools.ts";

const Id = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128));
const Parameters = Schema.Struct({
  action: Schema.Literals(["list", "open", "send", "read", "wait", "rename", "focus", "close"]),
  threadId: Schema.optionalKey(ThreadId),
  callerThreadId: Schema.optionalKey(ThreadId),
  terminalId: Schema.optionalKey(Id),
  all: Schema.optionalKey(Schema.Boolean),
  split: Schema.optionalKey(Schema.Literals(["right", "down"])),
  from: Schema.optionalKey(Id),
  projectRoot: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
  name: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64))),
  cwd: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
  command: Schema.optionalKey(Schema.Array(Schema.String)),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(TERMINAL_WRITE_MAX_LENGTH - 13))),
  key: Schema.optionalKey(
    Schema.Literals(["enter", "escape", "tab", "ctrl-c", "ctrl-d", "up", "down", "left", "right"]),
  ),
  enter: Schema.optionalKey(Schema.Boolean),
  lines: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50_000 }))),
  conditions: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(Schema.isMaxLength(16)),
  ),
  timeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  force: Schema.optionalKey(Schema.Boolean),
});
type Input = typeof Parameters.Type;
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const terminalError = (error: { readonly message: string }) => invalid(error.message);
const localTerminalClient = ({ client }: McpInvocationContext.McpInvocationScope) =>
  client?.localTerminal === true && client.linked !== true;
const TerminalCliTool = Tool.make("t3_terminal_cli", {
  description: "Control local terminals from the Fox CLI.",
  parameters: Parameters,
  success: TerminalCliResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    ProjectService.ProjectService,
    TerminalManager.TerminalManager,
    SecureRandom.SecureRandom,
    Path.Path,
    FileSystem.FileSystem,
  ],
}).annotate(McpSchema.EnabledWhen, () => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope !== undefined && localTerminalClient(scope);
});
export const TerminalCliToolkit = Toolkit.make(TerminalCliTool);

const reportedState = {
  idle: "idle",
  working: "working",
  blocked: "needs-you",
  done: "done",
  error: "failed",
} as const;

const stateOf = (terminal: TerminalSummary): typeof State.Type => {
  if (terminal.status === "running" && terminal.programStatus !== undefined) {
    return reportedState[terminal.programStatus.state];
  }
  if (terminal.status === "error") return "failed";
  if (terminal.status === "exited") return terminal.exitCode === 0 ? "done" : "failed";
  return terminal.status === "starting" || terminal.hasRunningSubprocess ? "working" : "idle";
};

const row = (terminal: TerminalSummary): typeof Row.Type => ({
  threadId: ThreadId.make(terminal.threadId),
  terminalId: terminal.terminalId,
  name: terminal.label,
  program: terminal.programName ?? null,
  cwd: terminal.cwd,
  state: stateOf(terminal),
  message: terminal.programStatus?.message ?? null,
  exitCode: terminal.exitCode,
});

const wait = Effect.fn("TerminalCli.wait")(function* (
  target: { threadId: ThreadId; terminalId: string },
  input: Input,
) {
  const conditions = input.conditions ?? [];
  if (conditions.length === 0 || !conditions.every(isWaitCondition)) {
    return yield* invalid("Pass --for with a state, exit, or text:PATTERN.");
  }
  const terminals = yield* TerminalManager.TerminalManager;
  const done = yield* Deferred.make<Exclude<typeof WaitReason.Type, "timeout">>();
  const patterns = conditions
    .filter((value) => value.startsWith("text:"))
    .map((value) => value.slice(5));
  const ended = () => Deferred.succeed(done, conditions.includes("exit") ? "exit" : "ended");
  const isTarget = (value: { threadId: string; terminalId: string }) =>
    value.threadId === target.threadId && value.terminalId === target.terminalId;
  return yield* Effect.gen(function* () {
    const initialText = yield* Deferred.make<void>();
    const terminalEnd = yield* Deferred.make<void>();
    const matchStatus = (terminal: TerminalSummary) => {
      const state = stateOf(terminal);
      if (state !== "working" && conditions.includes(state)) return Deferred.succeed(done, state);
      return terminal.status === "exited" || terminal.status === "error"
        ? Deferred.succeed(terminalEnd, undefined)
        : Effect.void;
    };
    yield* Effect.acquireRelease(
      terminals.listenProgramStatus(target, (status) => {
        if (status === undefined) return;
        const state = reportedState[status.state];
        if (state !== "working" && conditions.includes(state)) {
          Deferred.doneUnsafe(done, Effect.succeed(state));
        }
      }),
      (stop) => Effect.sync(stop),
    );
    yield* Effect.acquireRelease(
      terminals.subscribeMetadata((event) => {
        if (event.type === "snapshot") {
          const found = event.terminals.find(isTarget);
          return found === undefined
            ? Deferred.succeed(terminalEnd, undefined)
            : matchStatus(found);
        }
        if (event.type === "upsert")
          return isTarget(event.terminal) ? matchStatus(event.terminal) : Effect.void;
        return isTarget(event) ? Deferred.succeed(terminalEnd, undefined) : Effect.void;
      }),
      (stop) => Effect.sync(stop),
    );
    if (patterns.length > 0) {
      const tailLength = Math.max(4096, ...patterns.map((pattern) => pattern.length + 4096));
      let tail = "";
      const look = (data: string) => {
        const combined = tail + data;
        tail = combined.slice(-tailLength);
        const output = plainText(combined);
        return patterns.some((pattern) => output.includes(pattern))
          ? Deferred.succeed(done, "text")
          : Effect.void;
      };
      const stop = yield* Effect.acquireRelease(
        terminals
          .observeStream(target, (event) => {
            if (event.type === "snapshot") {
              return look(event.snapshot.history).pipe(
                Effect.andThen(Deferred.succeed(initialText, undefined)),
              );
            }
            if (event.type === "output") return look(event.data);
            if (event.type === "cleared" || event.type === "restarted") tail = "";
            return Effect.void;
          })
          .pipe(
            Effect.catchTags({ TerminalSessionLookupError: () => Effect.undefined }),
            Effect.mapError(terminalError),
          ),
        (stop) => Effect.sync(() => stop?.()),
      );
      if (stop === undefined) yield* Deferred.succeed(terminalEnd, undefined);
      else yield* Deferred.await(initialText);
    }
    yield* Deferred.await(terminalEnd).pipe(Effect.andThen(ended()), Effect.forkScoped);
    return yield* Deferred.await(done);
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(input.timeoutMs ?? 30_000),
    Effect.map(Option.getOrElse(() => "timeout" as const)),
  );
});

const run = Effect.fn("TerminalCli.run")(function* (
  input: Input,
): Effect.fn.Return<
  typeof TerminalCliResult.Type,
  OrchestratorMcpFailure,
  | McpInvocationContext.McpInvocationContext
  | TerminalManager.TerminalManager
  | ProjectService.ProjectService
  | SecureRandom.SecureRandom
  | Path.Path
  | import("effect/FileSystem").FileSystem
  | import("../../../orchestration-v2/ThreadManagementService.ts").ThreadManagementService
> {
  const current = yield* readCaller();
  if (current.scope.thread !== undefined || !localTerminalClient(current.scope)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Use the local Fox terminal CLI.",
    });
  }
  const fullAccess = (caller: typeof current) =>
    assertNotLinked(caller, "use terminals").pipe(
      Effect.andThen(assertFullAccess(caller, "Terminals need a Full access thread.")),
    );
  yield* fullAccess(current);

  const terminals = yield* TerminalManager.TerminalManager;
  const allowed = (terminal: TerminalSummary) => terminal.terminalId !== AGENT_TERMINAL_ID;
  const targetThread = Effect.fn("TerminalCli.targetThread")(function* (threadId: ThreadId) {
    const caller = yield* current.threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(unavailable));
    if (caller === null) {
      // A terminal tab is a draft until its first message, so only its terminals are known here.
      const draft = (yield* terminals.listMetadata).find(
        (terminal) => terminal.threadId === threadId && allowed(terminal),
      );
      if (draft !== undefined) return draft;
    }
    if (caller === null || caller.deletedAt !== null) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: "Thread not found.",
      });
    }
    yield* fullAccess({
      ...current,
      caller,
      limits: { runtimeMode: caller.runtimeMode, interactionMode: caller.interactionMode },
    });
    return caller;
  });
  if (input.callerThreadId !== undefined && input.callerThreadId !== input.threadId) {
    yield* targetThread(input.callerThreadId);
  }
  if (input.action === "list" && input.all && input.threadId === undefined) {
    const groups = Map.groupBy(
      (yield* terminals.listMetadata).filter(allowed),
      (terminal) => terminal.threadId,
    );
    const visible = yield* Effect.forEach(groups, ([id, rows]) =>
      targetThread(ThreadId.make(id)).pipe(
        Effect.as(rows.map(row)),
        Effect.orElseSucceed(() => []),
      ),
    );
    return { terminals: visible.flat() };
  }
  const threadId = input.threadId;
  if (threadId === undefined) return yield* invalid("Pass --thread or run this in a Fox terminal.");
  const caller = yield* targetThread(threadId);
  const sessions = (yield* terminals.listMetadata).filter(
    (terminal) => terminal.threadId === threadId && allowed(terminal),
  );
  if (input.action === "list") return { terminals: sessions.map(row) };

  const random = yield* SecureRandom.SecureRandom;
  if (input.action === "open") {
    let projectRoot: string;
    if ("projectId" in caller) {
      const projects = yield* ProjectService.ProjectService;
      const project = yield* projects.getById(caller.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(project)) return yield* unavailable();
      projectRoot = project.value.workspaceRoot;
    } else {
      projectRoot = input.projectRoot ?? caller.cwd;
    }
    const path = yield* Path.Path;
    const defaultCwd = caller.worktreePath ?? projectRoot;
    const from = sessions.find(({ terminalId }) => terminalId === input.from);
    if (input.split && from === undefined)
      return yield* invalid("Run --split inside the terminal you want to split.");
    const terminalId = `cli-${yield* random.uuidV4()}`;
    if (input.name !== undefined && input.name.trim() === "") return yield* invalid("Pass a name.");
    const [program, ...args] = input.command ?? [];
    if (program === "") return yield* invalid("Pass a program after --.");
    const opened = yield* terminals
      .open(
        {
          threadId,
          terminalId,
          cwd: input.cwd === undefined ? defaultCwd : path.resolve(defaultCwd, input.cwd),
          ...(from === undefined || input.cwd !== undefined ? {} : { startIn: from.terminalId }),
          worktreePath: caller.worktreePath,
          env: projectScriptRuntimeEnv({
            project: { cwd: projectRoot },
            worktreePath: caller.worktreePath,
          }),
        },
        {
          closeOnInterrupt: true,
          ...(program === undefined
            ? {}
            : {
                command: {
                  command: program,
                  args,
                  label: path.basename(program),
                  unsetEnv: [],
                  onExit: () => {},
                },
              }),
        },
      )
      .pipe(Effect.mapError(terminalError));
    if (opened.status === "error")
      return yield* invalid(opened.error ?? "Could not start terminal.");
    if (input.name !== undefined) {
      yield* terminals
        .rename({ threadId, terminalId, name: input.name.trim() })
        .pipe(Effect.mapError(terminalError));
    }
    yield* terminals
      .present(
        { threadId, terminalId },
        {
          id: `${yield* Clock.currentTimeMillis}-${yield* random.uuidV4()}`,
          ...(input.split && from ? { split: input.split, from: from.terminalId } : {}),
        },
      )
      .pipe(Effect.mapError(terminalError));
    return { terminalId };
  }

  const terminal = sessions.find(({ terminalId }) => terminalId === input.terminalId);
  if (terminal === undefined) {
    if (input.action === "wait" && input.terminalId !== AGENT_TERMINAL_ID)
      return { reason: input.conditions?.includes("exit") ? "exit" : "ended" };
    return yield* invalid("Terminal not found in this thread.");
  }
  const target = { threadId, terminalId: terminal.terminalId };
  switch (input.action) {
    case "send": {
      if (input.key !== undefined && (input.text !== undefined || input.enter)) {
        return yield* invalid("Pass text with optional --enter, or pass --key.");
      }
      if (terminal.pid === null || terminal.status !== "running") {
        return yield* invalid("Terminal has ended.");
      }
      let data = input.key === undefined ? "" : TERMINAL_KEYS[input.key];
      if (input.text) {
        const snapshot = yield* readSnapshot(threadId, target.terminalId, undefined);
        data = yield* terminalPaste(snapshot, input.text).pipe(
          Effect.mapError(() => invalid("Could not prepare terminal input.")),
        );
      }
      if (input.enter) data += "\r";
      if (data === "") return yield* invalid("Pass text or --key.");
      yield* terminals
        .write({ ...target, data, expectedPid: terminal.pid })
        .pipe(Effect.mapError(terminalError));
      break;
    }
    case "read": {
      const snapshot = yield* readSnapshot(threadId, target.terminalId, undefined);
      const output = yield* terminalScreen(snapshot, input.lines).pipe(
        Effect.mapError(() => invalid("Could not read the terminal screen.")),
      );
      return { output };
    }
    case "wait":
      return { reason: yield* wait(target, input) };
    case "rename":
      if (input.name === undefined || input.name.trim() === "")
        return yield* invalid("Pass a name.");
      yield* terminals
        .rename({ ...target, name: input.name.trim() })
        .pipe(Effect.mapError(terminalError));
      break;
    case "focus": {
      const presentation = terminal.presentation;
      yield* terminals
        .present(target, {
          ...presentation,
          id: `${yield* Clock.currentTimeMillis}-${yield* random.uuidV4()}`,
        })
        .pipe(Effect.mapError(terminalError));
      break;
    }
    case "close":
      yield* terminals
        .close({ ...target, deleteHistory: true, refuseRunning: !input.force })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "TerminalProgramBusyError"
              ? invalid("A program is running. Pass --force to close the terminal.")
              : terminalError(error),
          ),
        );
      break;
  }
  return { terminalId: terminal.terminalId };
});

export const layer = McpToolAccess.toLayer(TerminalCliToolkit, {
  t3_terminal_cli: McpToolAccess.reads(run),
});
