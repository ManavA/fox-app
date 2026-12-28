import * as NodeUtil from "node:util";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  AGENT_TERMINAL_ID,
  type TerminalError,
  type TerminalSessionSnapshot,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import { projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { TERMINAL_KEYS, TerminalToolkit } from "./tools.ts";

const OUTPUT_MAX_CHARS = 16_000;
const DEFAULT_WAIT_SECONDS = 30;
/** The manager looks for running commands once a second, so a new one shows up a little later. */
const COMMAND_START_GRACE = Duration.seconds(3);

const terminalFailure = (error: TerminalError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

/** The conversation itself runs in `AGENT_TERMINAL_ID`: an agent there would type to itself. */
const assertShell = (terminalId: string) =>
  terminalId === AGENT_TERMINAL_ID
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "This terminal holds the conversation itself. Open another with t3_terminal_open.",
        }),
      )
    : Effect.void;

const row = (terminal: TerminalSummary) => ({
  terminalId: terminal.terminalId,
  label: terminal.label,
  cwd: terminal.cwd,
  status: terminal.status,
  running: terminal.hasRunningSubprocess,
  exitCode: terminal.exitCode,
});

const listShells = Effect.fn("TerminalToolkit.listShells")(function* (threadId: ThreadId) {
  const terminals = yield* TerminalManager.TerminalManager;
  return (yield* terminals.listMetadata).filter(
    (terminal) => terminal.threadId === threadId && terminal.terminalId !== AGENT_TERMINAL_ID,
  );
});

export const plainText = (output: string) =>
  NodeUtil.stripVTControlCharacters(output)
    .replace(/\r+\n/g, "\n")
    // A lone carriage return redraws its line, so only what it left last is on the screen.
    .replace(/[^\n]*\r(?=[^\n])/g, "");

const cursorOf = (snapshot: TerminalSessionSnapshot) =>
  `${snapshot.sessionGeneration ?? ""}:${snapshot.sequence ?? 0}`;

const cursorInput = (after: string | undefined) => {
  const [, sessionGeneration, sequence] = /^(.+):(\d+)$/.exec(after ?? "") ?? [];
  return sessionGeneration === undefined
    ? {}
    : { sessionGeneration, afterSequence: Number(sequence) };
};

export const readSnapshot = Effect.fn("TerminalToolkit.readSnapshot")(function* (
  threadId: ThreadId,
  terminalId: string,
  after: string | undefined,
) {
  yield* assertShell(terminalId);
  const terminals = yield* TerminalManager.TerminalManager;
  const first = yield* Deferred.make<TerminalSessionSnapshot>();
  const stop = yield* terminals
    .observeStream({ threadId, terminalId, ...cursorInput(after) }, (event) =>
      event.type === "snapshot" ? Deferred.succeed(first, event.snapshot) : Effect.void,
    )
    .pipe(Effect.mapError(terminalFailure));
  stop();
  return yield* Deferred.await(first);
});

const toOutput = (snapshot: TerminalSessionSnapshot, after: string | undefined) => {
  const text = plainText(snapshot.history);
  return {
    output: text.slice(-OUTPUT_MAX_CHARS),
    cursor: cursorOf(snapshot),
    // Without `incremental`, the terminal no longer had the output right after the cursor.
    truncated:
      text.length > OUTPUT_MAX_CHARS || (after !== undefined && snapshot.incremental !== true),
  };
};

export const layer = McpToolAccess.toLayer(TerminalToolkit, {
  t3_terminal_list: McpToolAccess.usesTerminals((_, caller) =>
    Effect.map(listShells(caller.id), (terminals) => ({ terminals: terminals.map(row) })),
  ),
  t3_terminal_open: McpToolAccess.usesTerminals(
    Effect.fn("TerminalToolkit.open")(function* (_, caller) {
      const terminals = yield* TerminalManager.TerminalManager;
      const projects = yield* ProjectService.ProjectService;
      const project = yield* projects
        .getById(caller.projectId)
        .pipe(Effect.mapError(unavailable), Effect.map(Option.getOrUndefined));
      if (project === undefined) return yield* unavailable();
      const taken = new Set((yield* listShells(caller.id)).map(({ terminalId }) => terminalId));
      let index = 1;
      while (taken.has(`agent-${index}`)) index += 1;
      const terminalId = `agent-${index}`;
      const { worktreePath } = caller;
      const opened = yield* terminals
        .open({
          threadId: caller.id,
          terminalId,
          cwd: worktreePath ?? project.workspaceRoot,
          worktreePath,
          env: projectScriptRuntimeEnv({ project: { cwd: project.workspaceRoot }, worktreePath }),
        })
        .pipe(Effect.mapError(terminalFailure));
      return {
        terminalId,
        label: opened.label,
        cwd: opened.cwd,
        status: opened.status,
        running: false,
        exitCode: opened.exitCode,
      };
    }),
  ),
  t3_terminal_read: McpToolAccess.usesTerminals(({ terminalId, after }, caller) =>
    Effect.map(readSnapshot(caller.id, terminalId, after), (snapshot) => toOutput(snapshot, after)),
  ),
  t3_terminal_type: McpToolAccess.usesTerminals(
    Effect.fn("TerminalToolkit.type")(function* ({ terminalId, text, key }, caller) {
      const data = `${text ?? ""}${key === undefined ? "" : TERMINAL_KEYS[key]}`;
      if (data === "") {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass `text`, `key` or both.",
        });
      }
      const before = yield* readSnapshot(caller.id, terminalId, undefined);
      const terminals = yield* TerminalManager.TerminalManager;
      yield* terminals
        .write({ threadId: caller.id, terminalId, data })
        .pipe(Effect.mapError(terminalFailure));
      return { cursor: cursorOf(before) };
    }),
  ),
  t3_terminal_wait: McpToolAccess.usesTerminals(
    Effect.fn("TerminalToolkit.wait")(function* (
      { terminalId, after, text, timeoutSeconds },
      caller,
    ) {
      yield* assertShell(terminalId);
      const terminals = yield* TerminalManager.TerminalManager;
      const done = yield* Deferred.make<"text" | "idle" | "exited">();
      let seen = "";
      const look = (output: string) => {
        if (text === undefined) return Effect.void;
        seen += output;
        return plainText(seen).includes(text) ? Deferred.succeed(done, "text") : Effect.void;
      };
      const wait = Effect.gen(function* () {
        yield* Effect.acquireRelease(
          terminals
            .observeStream({ threadId: caller.id, terminalId, ...cursorInput(after) }, (event) => {
              switch (event.type) {
                case "snapshot":
                  return look(event.snapshot.history).pipe(
                    Effect.andThen(
                      event.snapshot.status === "exited" || event.snapshot.status === "error"
                        ? Deferred.succeed(done, "exited")
                        : Effect.void,
                    ),
                  );
                case "output":
                  return look(event.data);
                case "exited":
                case "closed":
                case "error":
                  return Deferred.succeed(done, "exited");
                default:
                  return Effect.void;
              }
            })
            .pipe(Effect.mapError(terminalFailure)),
          (stop) => Effect.sync(stop),
        );
        if (text === undefined) {
          yield* waitForIdle(caller.id, terminalId).pipe(
            Effect.andThen(Deferred.succeed(done, "idle")),
            Effect.forkScoped,
          );
        }
        return yield* Deferred.await(done);
      }).pipe(
        Effect.scoped,
        Effect.timeoutOption(Duration.seconds(timeoutSeconds ?? DEFAULT_WAIT_SECONDS)),
      );
      const reason = Option.getOrElse(yield* wait, () => "timeout" as const);
      const snapshot = yield* readSnapshot(caller.id, terminalId, after);
      return { ...toOutput(snapshot, after), reason };
    }),
  ),
});

const waitForIdle = Effect.fn("TerminalToolkit.waitForIdle")(function* (
  threadId: ThreadId,
  terminalId: string,
) {
  const terminals = yield* TerminalManager.TerminalManager;
  const started = yield* Deferred.make<void>();
  const ended = yield* Deferred.make<void>();
  let ran = false;
  const see = (terminal: TerminalSummary) => {
    if (terminal.threadId !== threadId || terminal.terminalId !== terminalId) return Effect.void;
    if (terminal.hasRunningSubprocess) {
      ran = true;
      return Deferred.succeed(started, undefined);
    }
    return ran ? Deferred.succeed(ended, undefined) : Effect.void;
  };
  yield* Effect.acquireRelease(
    terminals.subscribeMetadata((event) =>
      event.type === "snapshot"
        ? Effect.forEach(event.terminals, see, { discard: true })
        : event.type === "upsert"
          ? see(event.terminal)
          : Effect.void,
    ),
    (stop) => Effect.sync(stop),
  );
  const start = yield* Deferred.await(started).pipe(Effect.timeoutOption(COMMAND_START_GRACE));
  if (Option.isSome(start)) yield* Deferred.await(ended);
}, Effect.scoped);
